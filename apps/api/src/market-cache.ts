import { Decimal } from 'decimal.js'
import { sql } from 'drizzle-orm'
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
