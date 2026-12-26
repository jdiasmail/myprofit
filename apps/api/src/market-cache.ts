import { Decimal } from 'decimal.js'
import { sql } from 'drizzle-orm'
import { CatalogSourceError } from './catalog-download.ts'
import type { Query } from './db.ts'

export type MarketMark = { id: string; at: string; usd: string | null; brl: string | null }

export function normalizePrice(value?: string | null) {
  if (!value || !/^\d+(?:\.\d+)?(?:e[+-]?\d{1,2})?$/i.test(value)) return null
  const decimal = new Decimal(value)
  const exact = decimal.toFixed()
  return decimal.gt(0) && /^\d{1,24}(?:\.\d{1,24})?$/.test(exact) ? exact : null
}

export async function storeQuotes(query: Query, marks: MarketMark[], collectedAt: Date, source: string) {
  if (!marks.length) return 0
  const rows = marks.map(
    ({ id, at, usd, brl }) =>
      sql`(${id},${at}::timestamptz,${collectedAt.toISOString()}::timestamptz,
      ${usd}::numeric,${brl}::numeric,${source})`,
  )
  // Uma confirmação idêntica renova somente a coleta, nunca o instante da marca.
  await query(sql`UPDATE catalog_market_quotes q SET collected_at=p.collected_at
      FROM (VALUES ${sql.join(rows, sql`, `)}) AS p(id,at,collected_at,usd,brl,source)
      WHERE q.catalog_id=p.id AND q.quoted_at=p.at AND q.collected_at<p.collected_at
        AND q.usd IS NOT DISTINCT FROM p.usd AND q.brl IS NOT DISTINCT FROM p.brl AND q.source=p.source`)
  const stored = await query(sql`
    INSERT INTO catalog_market_quotes AS previous(catalog_id,quoted_at,collected_at,usd,brl,source)
    VALUES ${sql.join(rows, sql`, `)}
    ON CONFLICT (catalog_id) DO UPDATE SET quoted_at=EXCLUDED.quoted_at,
      collected_at=EXCLUDED.collected_at,usd=EXCLUDED.usd,brl=EXCLUDED.brl,source=EXCLUDED.source
    WHERE EXCLUDED.quoted_at > previous.quoted_at
    RETURNING catalog_id
  `)
  return stored.length
}

export type QuoteScope = 'all' | 'tracked' | 'manual'
export function quoteFilter(scope: QuoteScope = 'all', id?: string) {
  if (id) return sql`id=${id}`
  if (scope === 'manual')
    return sql`track_quotes AND (quote_attempted_at IS NULL OR quote_attempted_at<=now()-interval '1 minute')`
  return scope === 'tracked' ? sql`track_quotes` : sql`(status='ACTIVE' OR track_quotes)`
}

// Uma falha de rede ou de formato não deve deixar os lotes seguintes sem tentativa.
export async function collectBatches<T extends { id: string }>(
  query: Query,
  items: T[],
  size: number,
  signal: AbortSignal | undefined,
  collect: (batch: T[]) => Promise<number>,
) {
  let total = 0
  let failure: unknown
  for (let i = 0; i < items.length && !signal?.aborted; i += size) {
    const batch = items.slice(i, i + size)
    await query(sql`UPDATE catalog_instruments SET quote_attempted_at=now()
        WHERE id IN (${sql.join(
          batch.map((item) => sql`${item.id}`),
          sql`, `,
        )})`)
    try {
      total += await collect(batch)
    } catch (error) {
      failure = error
      if (error instanceof CatalogSourceError && error.code === 'HTTP_429') break
    }
  }
  if (failure) throw failure
  return total
}
