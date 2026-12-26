import { sql } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { authenticated } from './auth.ts'
import { CatalogSourceError, coinGeckoJson, type SourceContext } from './catalog-download.ts'
import type { Database, Query } from './db.ts'
import { equityOpen, refreshEquityQuotes } from './equity-quotes.ts'
import {
  collectBatches,
  normalizePrice,
  type QuoteScope,
  quoteFilter,
  storeQuotes,
} from './market-cache.ts'
import { RequestError } from './security.ts'

const source = 'CoinGecko · preço agregado'
const endpoint = 'https://api.coingecko.com/api/v3/simple/price'
const batchSize = 200
const idSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,129}$/)
const responseSchema = z.object({
  usd: z.string().nullish(),
  brl: z.string().nullish(),
  last_updated_at: z.string().regex(/^\d{1,10}$/),
})

export async function refreshCatalogQuotes(
  query: Query,
  options: {
    fetch?: typeof fetch
    now?: () => Date
    coinGeckoKey?: string
    signal?: AbortSignal
    scope?: QuoteScope
    id?: string
  } = {},
) {
  const clock = options.now ?? (() => new Date())
  const now = clock()
  const instruments = await query<{ id: string; providerId: string }>(sql`
    SELECT id,identifiers->>'coingecko' AS "providerId" FROM catalog_instruments
    WHERE (status='ACTIVE' OR directory IS NOT NULL)
      AND ${quoteFilter(options.scope, options.id)}
      AND kind IN ('Criptomoeda','Stablecoin') AND id LIKE 'coingecko:%'
    ORDER BY track_quotes DESC,id
  `)
  const eligible = instruments.filter(
    ({ id, providerId }) => id === `coingecko:${providerId}` && idSchema.safeParse(providerId).success,
  )
  const { signal, coinGeckoKey } = options
  const fetcher = options.fetch ?? fetch
  // Query the global catalogue, never a list of assets in someone's portfolio.
  const ctx = {
    fetch: fetcher,
    now,
    signal,
    coinGeckoKey,
  }
  return collectBatches(query, eligible, batchSize, signal, async (batch) => {
    const url = new URL(endpoint)
    url.search = new URLSearchParams({
      ids: batch.map(({ providerId }) => providerId).join(','),
      vs_currencies: 'usd,brl',
      include_last_updated_at: 'true',
      precision: 'full',
    }).toString()
    const values = z
      .record(z.string(), z.unknown())
      .parse(await coinGeckoJson(ctx, url, !options.id && options.scope !== 'manual'))
    const collectedAt = clock()
    const rows = batch.flatMap(({ id, providerId }) => {
      const parsed = responseSchema.safeParse(values[providerId])
      if (!parsed.success) return []
      const { usd, brl, last_updated_at } = parsed.data
      const timestamp = Number(last_updated_at) * 1000 // provider timestamp, not a price
      if (timestamp <= 0 || timestamp > collectedAt.getTime()) return []
      const inUsd = normalizePrice(usd)
      const inBrl = normalizePrice(brl)
      if (!inUsd && !inBrl) return []
      return [{ id, at: new Date(timestamp).toISOString(), usd: inUsd, brl: inBrl }]
    })
    return storeQuotes(query, rows, collectedAt, source)
  })
}

export function createQuoteLookup(query: Query, fetcher: typeof fetch, coinGeckoKey?: string) {
  const pending = new Map<string, Promise<void>>()
  const lastAttempt = new Map<string, number>()
  const fetch: typeof globalThis.fetch = (url, init) => fetcher(url, { ...init, redirect: 'error' })
  async function load(id: string) {
    const [entry] = await query<{ fresh: boolean }>(sql`
      SELECT q.collected_at > now() - interval '30 minutes' AS fresh
      FROM catalog_instruments i LEFT JOIN catalog_market_quotes q ON q.catalog_id=i.id
      WHERE i.id=${id} AND (i.status='ACTIVE' OR i.directory IS NOT NULL)`)
    if (!entry || entry.fresh || Date.now() - (lastAttempt.get(id) ?? 0) < 60_000) return
    lastAttempt.set(id, Date.now())
    const signal = AbortSignal.timeout(6000)
    if (id.startsWith('coingecko:')) {
      await refreshCatalogQuotes(query, { fetch, id, coinGeckoKey, signal })
    } else if (id.startsWith('us:') || id.startsWith('b3:')) {
      await refreshEquityQuotes(
        query,
        { fetch, now: new Date(), signal },
        id.startsWith('us:') ? 'US' : 'B3',
        id,
      )
    }
  }
  return async (id: string) => {
    let task = pending.get(id)
    if (!task) {
      // Uma falha do provedor não impede o vínculo nem apaga o último preço.
      task = load(id)
        .catch(() => undefined)
        .finally(() => pending.delete(id))
      pending.set(id, task)
    }
    await task
  }
}

export function startCatalogQuotes(
  db: Database,
  options: {
    coinGeckoKey?: string
    minutes?: string
    onResult: (
      result: { provider: string; updated: number } | { provider: string; unavailable: string },
    ) => void
  },
) {
  const controller = new AbortController()
  const { signal } = controller
  const pending = new Map<string, Promise<void>>()
  function poll(provider: string, collect: () => Promise<number>) {
    if (pending.has(provider)) return
    const task = collect()
      .then((updated) => options.onResult({ provider, updated }))
      .catch((error: unknown) => {
        if (!signal.aborted)
          options.onResult({
            provider,
            unavailable: error instanceof CatalogSourceError ? error.code : 'COTAÇÃO_INDISPONÍVEL',
          })
      })
      .finally(() => pending.delete(provider))
    pending.set(provider, task)
  }
  const minutes = parseInt(z.enum(['5', '10', '15', '30']).catch('5').parse(options.minutes), 10)
  let cycle = 0
  const run = () => {
    const scope = cycle++ % (30 / minutes) === 0 ? 'all' : 'tracked'
    poll('CoinGecko', () =>
      refreshCatalogQuotes(db.query, { coinGeckoKey: options.coinGeckoKey, signal, scope }),
    )
    for (const region of ['US', 'B3'] as const) {
      if (scope === 'tracked' && !equityOpen(new Date(), region === 'B3')) continue
      poll(`Yahoo Finance · ${region}`, () =>
        refreshEquityQuotes(
          db.query,
          {
            now: new Date(),
            signal,
            fetch: (url, init) => fetch(url, { ...init, redirect: 'error' }),
          },
          region,
          undefined,
          scope,
        ),
      )
    }
  }
  run()
  const timer = setInterval(run, minutes * 60_000).unref()
  return async () => {
    clearInterval(timer)
    controller.abort()
    await Promise.all(pending.values())
  }
}

// A coleta usa o catálogo público acompanhado, nunca uma cesta privada de símbolos.
// Somente os resultados dos vínculos da sessão voltam ao cliente.
export function registerQuoteRefresh(
  api: FastifyInstance,
  db: Database,
  fetcher?: typeof fetch,
  coinGeckoKey?: string,
) {
  let pending: Promise<unknown> | undefined
  async function snapshot(req: FastifyRequest) {
    return authenticated(db, req, (query, user) =>
      query<{ id: string; at: string | null; checked: string | null; attempt: string | null }>(sql`
      SELECT a.id,q.quoted_at::text AS at,q.collected_at::text AS checked,i.quote_attempted_at::text AS attempt
      FROM assets a JOIN catalog_instruments i ON a.catalog_id=i.id
      LEFT JOIN catalog_market_quotes q ON q.catalog_id=i.id
      WHERE a.user_id=${user.id} AND i.track_quotes AND i.id ~ '^(coingecko|b3|us):' AND i.kind<>'Opção'`),
    )
  }
  api.post(
    '/api/quotes/refresh',
    { config: { rateLimit: { max: 6, timeWindow: '1 minute' } } },
    async (req) => {
      z.strictObject({}).parse(req.body)
      const before = await snapshot(req)
      if (!fetcher) throw new RequestError(503, 'Atualização indisponível.')
      if (before.length) {
        const ctx: SourceContext = {
          now: new Date(),
          signal: AbortSignal.timeout(8000),
          fetch: (url, init) => fetcher(url, { ...init, redirect: 'error' }),
        }
        pending ??= Promise.allSettled([
          refreshCatalogQuotes(db.query, {
            fetch: ctx.fetch,
            signal: ctx.signal,
            coinGeckoKey,
            scope: 'manual',
          }),
          refreshEquityQuotes(db.query, ctx, 'B3', undefined, 'manual'),
          refreshEquityQuotes(db.query, ctx, 'US', undefined, 'manual'),
        ]).finally(() => {
          pending = undefined
        })
        await pending
      }
      const after = new Map((await snapshot(req)).map((r) => [r.id, r]))
      const counts = { updated: 0, unchanged: 0, failed: 0, cached: 0 }
      for (const row of before) {
        const next = after.get(row.id)
        if (!next) continue
        if (next.at !== row.at) counts.updated++
        else if (next.checked !== row.checked) counts.unchanged++
        else if (next.attempt !== row.attempt || !next.at) counts.failed++
        else counts.cached++
      }
      return counts
    },
  )
}
