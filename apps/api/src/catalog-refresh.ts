import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { CatalogKind } from './catalog.ts'
import {
  cashAnchors,
  cryptoAnchors,
  cryptoCatalog,
  fiatAnchors,
  fiatCatalog,
} from './catalog-currencies.ts'
import { CatalogSourceError, type SourceContext } from './catalog-download.ts'
import { b3Catalog, usAnchors, usCatalog } from './catalog-equities.ts'
import { creditCatalog, treasuryCatalog } from './catalog-fixed-income.ts'
import { type Candidate, type CatalogBatch, instrumentSchema, rankCatalog } from './catalog-model.ts'
import type { Database, Query } from './db.ts'

const refreshLock = 7981727
const hour = 60 * 60 * 1000
const defaultHours = 24

type CatalogProvider = {
  name: string
  kinds: CatalogKind[]
  load: (context: SourceContext) => Promise<CatalogBatch[]>
}
const defaultProviders: CatalogProvider[] = [
  { name: 'B3', kinds: ['Ação brasileira', 'BDR', 'FII', 'Opção'], load: b3Catalog },
  { name: 'FINRA/Nasdaq', kinds: ['Ação internacional', 'ETF', 'ADR'], load: usCatalog },
  { name: 'CoinGecko', kinds: ['Criptomoeda', 'Stablecoin'], load: cryptoCatalog },
  { name: 'SIX', kinds: ['Moeda fiduciária', 'Caixa', 'Outro'], load: fiatCatalog },
  { name: 'Tesouros BR/EUA', kinds: ['Título público'], load: treasuryCatalog },
  { name: 'CVM', kinds: ['Renda fixa'], load: creditCatalog },
]

const inputRows = (rows: (Candidate & { rank: number | null })[]) => sql`
  jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS incoming(
    id text, ticker text, name text, kind text, currency text, market text, identifiers jsonb,
    source text, rank int, score text, "referenceDate" date
  )
`

export async function seedCatalog(db: Database, collectedAt = new Date().toISOString()) {
  const rows = [...fiatAnchors, ...cashAnchors, ...cryptoAnchors, ...usAnchors].map((item) => ({
    ...item,
    rank: null,
  }))
  await db.query(sql`
    INSERT INTO catalog_instruments(id,ticker,name,kind,currency,market,identifiers,status,source,rank,
      ranking_value,reference_date,collected_at)
    SELECT id,ticker,name,kind,currency,market,identifiers,'ACTIVE',source,rank,score,
      "referenceDate",${collectedAt}::timestamptz FROM ${inputRows(rows)}
    ON CONFLICT(id) DO UPDATE SET status='ACTIVE',rank=NULL,ranking_value=NULL
    WHERE catalog_instruments.status='OUT_OF_RANKING'
  `)
}

async function publishBatch(
  query: Query,
  batch: CatalogBatch,
  ranking: ReturnType<typeof rankCatalog>,
  collectedAt: string,
) {
  const { kind, referenceDate, source, market, metric, window, tieBreak } = batch
  const { rows, eligible, status, reason } = ranking
  const ids = rows.map((row) => ({ id: row.id }))
  await query(sql`
    UPDATE catalog_instruments SET status='OUT_OF_RANKING'
    WHERE kind=${kind} AND status='ACTIVE'
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_to_recordset(${JSON.stringify(ids)}::jsonb) AS keep(id text)
        WHERE keep.id=catalog_instruments.id
      )
  `)
  await query(sql`
    INSERT INTO catalog_instruments(id,ticker,name,kind,currency,market,identifiers,status,source,rank,
      ranking_value,reference_date,collected_at)
    SELECT id,ticker,name,kind,currency,market,identifiers,'ACTIVE',source,rank,score,
      "referenceDate",${collectedAt}::timestamptz FROM ${inputRows(rows)}
    ON CONFLICT(id) DO UPDATE SET
      ticker=excluded.ticker,name=excluded.name,kind=excluded.kind,currency=excluded.currency,
      market=excluded.market,identifiers=excluded.identifiers,status='ACTIVE',source=excluded.source,
      rank=excluded.rank,ranking_value=excluded.ranking_value,reference_date=excluded.reference_date,
      collected_at=excluded.collected_at
  `)
  await query(sql`
    INSERT INTO catalog_observations(instrument_id,reference_date,kind,rank,ranking_value,source)
    SELECT id,${referenceDate}::date,kind,rank,score,source FROM ${inputRows(rows)}
    ON CONFLICT(instrument_id,reference_date,kind) DO UPDATE SET
      rank=excluded.rank, ranking_value=excluded.ranking_value, source=excluded.source
  `)
  await query(sql`
    INSERT INTO catalog_coverage(kind,source,market,metric,"window",tie_break,status,reason,eligible,count,
      reference_date,collected_at)
    VALUES (${kind},${source},${market},${metric},${window},${tieBreak},${status},${reason},
      ${eligible},${rows.length},${referenceDate},${collectedAt})
    ON CONFLICT(kind) DO UPDATE SET source=excluded.source,market=excluded.market,metric=excluded.metric,
      "window"=excluded."window",tie_break=excluded.tie_break,status=excluded.status,reason=excluded.reason,
      eligible=excluded.eligible,count=excluded.count,reference_date=excluded.reference_date,
      collected_at=excluded.collected_at
  `)
}

async function publishDirectory(
  query: Query,
  { provider, items }: NonNullable<CatalogBatch['directory']>,
  collectedAt: string,
) {
  const unique = new Map(items.map((item) => [item.id, instrumentSchema.parse(item)]))
  if (!unique.size) throw new CatalogSourceError('DIRETORIO_VAZIO')
  const rows = [...unique.values()].map((item) => ({ ...item, rank: null }))
  // O ranking já publicado tem precedência sobre os metadados do diretório.
  await query(sql`
    WITH incoming AS (SELECT * FROM ${inputRows(rows)}),
    removed AS (
      UPDATE catalog_instruments i SET directory=NULL
      WHERE directory=${provider} AND NOT EXISTS (SELECT 1 FROM incoming d WHERE d.id=i.id)
    )
    INSERT INTO catalog_instruments AS i(id,ticker,name,kind,currency,market,identifiers,status,source,
      reference_date,collected_at,directory)
    SELECT id,ticker,name,kind,currency,market,identifiers,'OUT_OF_RANKING',source,
      "referenceDate",${collectedAt}::timestamptz,${provider} FROM incoming
    WHERE NOT EXISTS (SELECT 1 FROM catalog_instruments a WHERE a.id=incoming.id AND a.status='ACTIVE')
    ON CONFLICT(id) DO UPDATE SET
      ticker=excluded.ticker,name=excluded.name,kind=excluded.kind,currency=excluded.currency,
      market=excluded.market,identifiers=excluded.identifiers,source=excluded.source,
      rank=NULL,ranking_value=NULL,reference_date=excluded.reference_date,
      collected_at=excluded.collected_at,directory=excluded.directory
    WHERE i.status='OUT_OF_RANKING'
  `)
}

export async function publishCatalog(db: Database, batches: CatalogBatch[], collectedAt: string) {
  const rankings = batches.map(rankCatalog)
  return db.transaction(async (query) => {
    await query(sql`SELECT pg_advisory_xact_lock(${refreshLock})`)
    for (const { kind, referenceDate } of batches) {
      const [newer] = await query(sql`
        SELECT kind FROM catalog_coverage WHERE kind=${kind} AND
          (reference_date>${referenceDate}::date OR collected_at>${collectedAt}::timestamptz)
      `)
      if (newer) return false
    }
    for (const [index, batch] of batches.entries())
      await publishBatch(query, batch, rankings[index], collectedAt)
    for (const batch of batches) {
      if (batch.directory) await publishDirectory(query, batch.directory, collectedAt)
    }
    return true
  })
}

export type RefreshResult =
  | { provider: string; status: 'CACHED' | 'UPDATED' }
  | { provider: string; status: 'FAILED'; code: string }

export async function refreshCatalog(
  db: Database,
  options: Partial<SourceContext> & {
    force?: boolean
    ttlHours?: number
    providers?: CatalogProvider[]
  } = {},
): Promise<RefreshResult[]> {
  const context = { fetch, now: new Date(), ...options }
  const ttl = (options.ttlHours ?? defaultHours) * hour
  const found = await db.query<{ kind: string; collectedAt: Date }>(sql`
    SELECT kind,collected_at AS "collectedAt" FROM catalog_coverage
  `)
  const cached = new Map(found.map((row) => [row.kind, new Date(row.collectedAt).getTime()]))
  if (!options.providers) {
    const ready = await db.query<{ directory: string }>(sql`
      SELECT DISTINCT directory FROM catalog_instruments WHERE directory IS NOT NULL
    `)
    const present = new Set(ready.map((row) => row.directory))
    if (!present.has('US')) cached.delete('Ação internacional')
    if (!present.has('B3')) cached.delete('Ação brasileira')
    if (!present.has('CoinGecko')) cached.delete('Criptomoeda')
  }
  return Promise.all(
    (options.providers ?? defaultProviders).map(
      async ({ name, kinds, load }): Promise<RefreshResult> => {
        try {
          if (
            !options.force &&
            kinds.every((kind) => context.now.getTime() - (cached.get(kind) ?? 0) < ttl)
          )
            return { provider: name, status: 'CACHED' }
          const batches = await load(context)
          if (
            batches.length !== kinds.length ||
            !kinds.every((kind) => batches.some((batch) => batch.kind === kind))
          )
            throw new CatalogSourceError('CLASSES_INCOMPLETAS')
          const written = await publishCatalog(db, batches, context.now.toISOString())
          return { provider: name, status: written ? 'UPDATED' : 'CACHED' }
        } catch (error) {
          // Do not include upstream URLs, credentials, data or driver errors in logs.
          const code =
            error instanceof CatalogSourceError
              ? error.code
              : error instanceof z.ZodError
                ? 'CONTRATO_INVALIDO'
                : 'CARGA_INVALIDA'
          return { provider: name, status: 'FAILED', code }
        }
      },
    ),
  )
}

export function startCatalogRefresh(
  db: Database,
  options: { hours?: string; coinGeckoKey?: string; onResult?: (results: RefreshResult[]) => void } = {},
): () => Promise<void> {
  const hours = z.coerce
    .number()
    .int()
    .min(0)
    .max(168)
    .parse(options.hours ?? defaultHours)
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let task: Promise<void> | undefined
  const run = () => {
    task = refreshCatalog(db, {
      ttlHours: hours,
      signal: controller.signal,
      coinGeckoKey: options.coinGeckoKey,
    })
      .then((results) => {
        if (!controller.signal.aborted) options.onResult?.(results)
      })
      .catch(() => {
        if (!controller.signal.aborted)
          options.onResult?.([
            { provider: 'Catálogo', status: 'FAILED', code: 'PERSISTENCIA_INDISPONIVEL' },
          ])
      })
      .finally(() => {
        if (!controller.signal.aborted) timer = setTimeout(run, hour).unref()
      })
  }
  if (hours > 0) timer = setTimeout(run, 0).unref()
  return async () => {
    controller.abort()
    if (timer) clearTimeout(timer)
    await task
  }
}
