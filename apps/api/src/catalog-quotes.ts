import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { CatalogSourceError, coinGeckoJson } from './catalog-download.ts'
import type { Database, Query } from './db.ts'
import { refreshEquityQuotes } from './equity-quotes.ts'
import { normalizePrice, storeQuotes } from './market-cache.ts'

const source = 'CoinGecko · preço agregado'
const endpoint = 'https://api.coingecko.com/api/v3/simple/price'
const interval = 30 * 60_000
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
    id?: string
  } = {},
) {
  const clock = options.now ?? (() => new Date())
  const now = clock()
  const instruments = await query<{ id: string; providerId: string }>(sql`
    SELECT id,identifiers->>'coingecko' AS "providerId" FROM catalog_instruments
    WHERE (status='ACTIVE' OR directory IS NOT NULL)
      AND ${options.id ? sql`id=${options.id}` : sql`(status='ACTIVE' OR track_quotes)`}
      AND kind IN ('Criptomoeda','Stablecoin') AND id LIKE 'coingecko:%'
    ORDER BY id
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
  let updated = 0
  for (let i = 0; i < eligible.length; i += batchSize) {
    if (signal?.aborted) break
    const batch = eligible.slice(i, i + batchSize)
    const url = new URL(endpoint)
    url.search = new URLSearchParams({
      ids: batch.map(({ providerId }) => providerId).join(','),
      vs_currencies: 'usd,brl',
      include_last_updated_at: 'true',
      precision: 'full',
    }).toString()
    const values = z.record(z.string(), z.unknown()).parse(await coinGeckoJson(ctx, url, !options.id))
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
    updated += await storeQuotes(query, rows, collectedAt, source)
  }
  return updated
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
  const run = () => {
    poll('CoinGecko', () =>
      refreshCatalogQuotes(db.query, { coinGeckoKey: options.coinGeckoKey, signal }),
    )
    for (const region of ['US', 'B3'] as const) {
      poll(`Yahoo Finance · ${region}`, () =>
        refreshEquityQuotes(
          db.query,
          {
            now: new Date(),
            signal,
            fetch: (url, init) => fetch(url, { ...init, redirect: 'error' }),
          },
          region,
        ),
      )
    }
  }
  run()
  const timer = setInterval(run, interval).unref()
  return async () => {
    clearInterval(timer)
    controller.abort()
    await Promise.all(pending.values())
  }
}
