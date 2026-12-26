import type { Asset, MarketHistory } from '@carteira/domain'
import { sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { authenticated } from './auth.ts'
import { CatalogSourceError } from './catalog-download.ts'
import { dailySeries, listing, regionOf, type Series } from './daily-series.ts'
import type { Database, Query } from './db.ts'
import { RequestError } from './security.ts'
import { dayMs, isoDate, isSession, lastSession } from './sessions.ts'

export const closeQuery = z.strictObject({
  assetId: z.uuid().optional(),
  pending: z.enum(['true', 'false']).optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
})
export const syncRequest = z.strictObject({})

type Target = Pick<Asset, 'ticker' | 'market' | 'currency' | 'identifiers' | 'kind'> & {
  catalogId: string
  assetId: string | null
  first: string | null
  dates: string[]
  conflicts: string[]
  quoteAttempt: string | null
  attemptedAt: string | null
  failed: boolean | null
  recovered: string[]
}

// Só a agregação do agendador é global. Nos endpoints, até o início da
// cobertura é calculado exclusivamente pelas operações efetivas do dono.
export async function coverage(query: Query, now: Date, userId?: string) {
  const rows = await query<Target>(sql`
    WITH scope AS (
      SELECT a.catalog_id, ${userId ? sql`a.id` : sql`NULL::uuid`} AS asset_id,
        min(((t.payload->>'at')::timestamptz AT TIME ZONE 'America/Sao_Paulo')::date) AS first
      FROM assets a LEFT JOIN active_transactions t ON t.user_id=a.user_id
        AND a.id IN (t.asset_id,t.to_asset_id,t.fee_asset_id)
        AND (t.payload->>'at')::timestamptz<=${now.toISOString()}::timestamptz
      WHERE a.catalog_id IS NOT NULL ${userId ? sql`AND a.user_id=${userId}` : sql``}
      GROUP BY 1,2
    )
    SELECT i.id AS "catalogId",i.ticker,i.market,i.currency,i.kind,i.identifiers,
      a.asset_id AS "assetId",a.first::text,i.quote_attempted_at AS "quoteAttempt",s.attempted_at AS "attemptedAt",s.failed,
      d.dates,d.recovered,d.conflicts
    FROM scope a JOIN catalog_instruments i ON i.id=a.catalog_id
    LEFT JOIN catalog_close_sync s ON s.catalog_id=i.id
    CROSS JOIN LATERAL (
      SELECT coalesce(json_agg(c.session_date::text ORDER BY c.session_date),'[]') dates,
        coalesce(json_agg(c.session_date::text) FILTER(WHERE f.session_date IS NOT NULL),'[]') conflicts,
        coalesce(json_agg(c.session_date::text) FILTER(WHERE c.collected_at=s.attempted_at),'[]') recovered
      FROM catalog_daily_closes c LEFT JOIN catalog_close_conflicts f USING(catalog_id,session_date)
      WHERE c.catalog_id=i.id AND (a.first IS NULL OR c.session_date>=a.first)
    ) d ORDER BY i.ticker,i.id`)
  return rows.flatMap((row) => {
    const instrument = listing(row)
    if (!instrument) return []
    const region = regionOf(instrument)
    const through = lastSession(now, region)
    const first = row.first && row.first < '1995-01-01' ? '1995-01-01' : (row.first ?? through)
    const saved = new Set(row.dates.filter((d) => d >= first && d <= through))
    const missing: string[] = []
    const sessions: string[] = []
    const end = Date.parse(through)
    for (let ms = Date.parse(first); ms <= end; ms += dayMs) {
      const date = isoDate(ms)
      if (!isSession(date, region)) continue
      sessions.push(date)
      if (!saved.has(date)) missing.push(date)
    }
    const conflicts = row.conflicts.filter((d) => saved.has(d))
    const recovered = row.recovered.filter((d) => saved.has(d)).length
    return [
      { ...row, first, through, instrument, region, missing, sessions, saved, conflicts, recovered },
    ]
  })
}
type Coverage = Awaited<ReturnType<typeof coverage>>[number]

async function record(query: Query, id: string, at: string, failed: boolean) {
  await query(sql`INSERT INTO catalog_close_sync AS s(catalog_id,attempted_at,failed)
    VALUES(${id},${at},${failed}) ON CONFLICT(catalog_id) DO UPDATE SET
    attempted_at=excluded.attempted_at,failed=excluded.failed
    WHERE s.attempted_at<=excluded.attempted_at`)
}
async function saveSeries(db: Database, target: Coverage, series: Series, at: string) {
  const id = target.catalogId
  const rows = Object.values(series.prices).filter(
    (p) => p.date >= target.first && p.date <= target.through,
  )
  await db.transaction(async (query) => {
    const payload = JSON.stringify(rows)
    const source = sql`jsonb_to_recordset(${payload}::jsonb) AS p(date date,price numeric)`
    await query(sql`
      INSERT INTO catalog_daily_closes(catalog_id,session_date,price,currency,source,collected_at,origin)
      SELECT ${id},p.date,p.price,${series.currency},${series.source},${at}::timestamptz,
        CASE WHEN p.date=${target.through}::date THEN 'DAILY' ELSE 'BACKFILL' END
      FROM ${source} ON CONFLICT DO NOTHING`)
    await query(sql`INSERT INTO catalog_close_conflicts(catalog_id,session_date,observed_at,observed_price,observed_currency)
      SELECT c.catalog_id,c.session_date,${at}::timestamptz,p.price,${series.currency} FROM ${source}
      JOIN catalog_daily_closes c ON c.catalog_id=${id} AND c.session_date=p.date
      WHERE c.price<>p.price OR c.currency<>${series.currency} ON CONFLICT DO NOTHING`)
    await record(query, id, at, false)
  })
}

type Options = {
  historyFetch?: typeof fetch
  historyNow?: () => Date
  coinGeckoKey?: string
  autoSync?: boolean
}
export function createCloseSync(db: Database, options: Options) {
  const clock = options.historyNow ?? (() => new Date())
  const controller = new AbortController()
  const pending = new Set<string>()
  type Job = { target: Coverage; retry: boolean }
  const queue: Job[] = []
  let resume: ReturnType<typeof setTimeout> | undefined
  const active = new Set<Promise<void>>()
  const pausedUntil = new Map<string, number>()
  const providerOf = (target: Coverage) => (target.instrument.kind === 'COIN' ? 'CoinGecko' : 'Yahoo')
  const resumeAt = (target: Coverage) => pausedUntil.get(providerOf(target)) ?? 0
  async function collect(job: Job) {
    const { target } = job
    const now = clock()
    const fetcher = options.historyFetch
    if (!fetcher) return
    try {
      const series = await dailySeries(
        {
          now,
          coinGeckoKey: options.coinGeckoKey,
          fetch: (u, o) => fetcher(u, { ...o, redirect: 'error' }),
          signal: controller.signal,
        },
        target.instrument,
        target.missing[0],
      )
      if (!controller.signal.aborted) await saveSeries(db, target, series, clock().toISOString())
    } catch (error) {
      if (error instanceof CatalogSourceError && error.code === 'HTTP_429') {
        const retry = error.retryAfter
        const time = clock().getTime()
        const until =
          retry && /^\d{1,7}$/.test(retry) ? time + parseInt(retry, 10) * 1000 : Date.parse(retry ?? '')
        const next = Number.isFinite(until) ? Math.max(time + 60_000, until + 1000) : time + 120_000
        pausedUntil.set(providerOf(target), Math.max(resumeAt(target), next))
        if (!job.retry && !controller.signal.aborted) queue.push({ target, retry: true })
      }
      if (!controller.signal.aborted)
        await record(db.query, target.catalogId, clock().toISOString(), true)
    }
  }
  function pump() {
    clearTimeout(resume)
    while (active.size < 2 && queue.length && !controller.signal.aborted) {
      // A pausa é por fonte; a outra pode avançar sem ocupar um worker com espera.
      const now = clock().getTime()
      const index = queue.findIndex((job) => resumeAt(job.target) <= now)
      if (index < 0) {
        const next = queue.reduce((min, job) => Math.min(min, resumeAt(job.target)), Infinity)
        resume = setTimeout(pump, Math.min(next - now, 2_147_483_647)).unref()
        return
      }
      const [job] = queue.splice(index, 1)
      const task = collect(job)
        .catch(() => undefined)
        .finally(() => {
          if (!queue.some((other) => other.target === job.target)) pending.delete(job.target.catalogId)
          active.delete(task)
          pump()
        })
      active.add(task)
    }
  }
  function enqueue(targets: Coverage[], manual = false) {
    if (!options.historyFetch || controller.signal.aborted) return 0
    let queued = 0
    for (const t of targets) {
      if (!t.missing.length || pending.has(t.catalogId)) continue
      const cooldown = manual
        ? 60_000
        : t.failed || t.missing.includes(t.through)
          ? 25 * 60_000
          : 12 * 3600_000
      if (t.attemptedAt && clock().getTime() - new Date(t.attemptedAt).getTime() < cooldown) continue
      pending.add(t.catalogId)
      queue.push({ target: t, retry: false })
      queued++
    }
    pump()
    return queued
  }
  let scan: Promise<void> | undefined
  const run = () => {
    scan ??= coverage(db.query, clock())
      .then((targets) => {
        enqueue(targets)
      })
      .finally(() => {
        scan = undefined
      })
    return scan
  }
  async function drain() {
    await scan
    while (active.size) await Promise.all(active)
  }
  return {
    clock,
    enqueue,
    run,
    drain,
    isPending: (id: string) => pending.has(id),
    retryAt: (target: Coverage) =>
      pending.has(target.catalogId) && resumeAt(target) > clock().getTime()
        ? new Date(resumeAt(target)).toISOString()
        : null,
    async stop() {
      clearTimeout(resume)
      controller.abort()
      queue.length = 0
      await drain()
      pending.clear()
    },
  }
}

export async function storedPrices(query: Query, userId: string, from: string, end: string) {
  return query<MarketHistory['prices'][number]>(sql`
    SELECT DISTINCT ON(a.id,substr(c.session_date::text,1,7)) a.id AS "assetId",
      c.session_date::text AS date,c.price::text,c.currency,c.source
    FROM assets a JOIN catalog_daily_closes c ON c.catalog_id=a.catalog_id
    WHERE a.user_id=${userId} AND c.session_date>=${from}::date AND c.session_date<${end}::date
    ORDER BY a.id,substr(c.session_date::text,1,7),c.session_date DESC`)
}

export function registerCloseSync(api: FastifyInstance, db: Database, options: Options) {
  const service = createCloseSync(db, options)
  let timer: ReturnType<typeof setInterval> | undefined
  let rescan: ReturnType<typeof setTimeout> | undefined
  if (options.autoSync) {
    const run = () =>
      void service.run().catch(() => api.log.warn('Falha na verificação dos fechamentos.'))
    api.addHook('onReady', async () => {
      run()
      timer = setInterval(run, 30 * 60_000).unref()
    })
    const changes = new Set([
      '/api/events',
      '/api/events/correct',
      '/api/imports/confirm',
      '/api/exchanges/confirm',
    ])
    api.addHook('onResponse', async (req, reply) => {
      if (reply.statusCode !== 200 || !changes.has(req.routeOptions.url ?? '')) return
      clearTimeout(rescan)
      rescan = setTimeout(run, 2000).unref()
    })
  }
  api.addHook('preClose', async () => {
    clearTimeout(rescan)
    clearInterval(timer)
    await service.stop()
  })
  api.post(
    '/api/closes/sync',
    { config: { rateLimit: { max: 6, timeWindow: '1 minute' } } },
    async (req) => {
      syncRequest.parse(req.body)
      const targets = await authenticated(db, req, (query, user) =>
        coverage(query, service.clock(), user.id),
      )
      if (!options.historyFetch) throw new RequestError(503, 'Coleta histórica indisponível.')
      return { queued: service.enqueue(targets, true) }
    },
  )
  api.get('/api/closes', (req) =>
    authenticated(db, req, async (query, user) => {
      const { assetId, page, pending } = closeQuery.parse(req.query)
      const targets = await coverage(query, service.clock(), user.id)
      const items = targets.map((t) => ({
        assetId: t.assetId,
        through: t.through,
        first: t.first,
        stored: t.saved.size,
        missing: t.missing.length,
        quoteAttempt: t.quoteAttempt,
        attemptedAt: t.attemptedAt,
        failed: t.failed,
        recovered: t.recovered,
        conflicts: t.conflicts.length,
        running: service.isPending(t.catalogId),
        retryAt: service.retryAt(t),
        approximate: t.region !== 'CRYPTO' && (t.first < '2025-01-01' || t.through > '2027-12-31'),
      }))
      if (!assetId) return { items }
      const t = targets.find((t) => t.assetId === assetId)
      if (!t) throw new RequestError(404, 'Ativo sem acompanhamento.')
      const list =
        pending === 'true'
          ? t.sessions.filter((d) => !t.saved.has(d) || t.conflicts.includes(d))
          : t.sessions
      const dates = list.reverse().slice((page - 1) * 30, page * 30)
      const rows = dates.length
        ? await query<{
            date: string
          }>(sql`SELECT session_date::text AS date,price::text,currency,source,
      collected_at AS "collectedAt",origin,observed_price::text AS "observedPrice",observed_currency AS "observedCurrency"
      FROM catalog_daily_closes LEFT JOIN catalog_close_conflicts USING(catalog_id,session_date)
      WHERE catalog_id=${t.catalogId} AND session_date IN (${sql.join(
        dates.map((d) => sql`${d}::date`),
        sql`, `,
      )})`)
        : []
      return {
        items,
        total: list.length,
        days: dates.map((date) => ({
          date,
          ...rows.find((r) => r.date === date),
          conflict: t.conflicts.includes(date),
        })),
      }
    }),
  )
}
