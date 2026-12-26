import {
  type Account,
  type Asset,
  type AutomaticQuote,
  convertReference,
  type Data,
  type Event,
  type Holding,
  type Price,
} from '@carteira/domain'
import { sql } from 'drizzle-orm'
import type { Query } from './db.ts'
import { equityOpen, isEquityQuoteStale } from './equity-quotes.ts'
import { createPtax, type PtaxReference } from './ptax.ts'

async function readMarketQuotes(query: Query, userId: string): Promise<AutomaticQuote[]> {
  const rows = await query<AutomaticQuote & { equity: boolean; brazil: boolean; now: string }>(sql`
    SELECT a.id AS "assetId",q.quoted_at AS at,q.collected_at AS "collectedAt",
      q.usd::text AS usd,q.brl::text AS brl,q.source,q.quoted_at < now() - interval '2 hours' AS stale,
      (q.catalog_id LIKE 'us:%' OR q.catalog_id LIKE 'b3:%') AS equity,
      q.catalog_id LIKE 'b3:%' AS brazil, now() AS now
    FROM assets a JOIN catalog_market_quotes q ON q.catalog_id=a.catalog_id
    WHERE a.user_id=${userId} AND q.quoted_at <= now() ORDER BY a.ticker,a.id`)
  // Apenas o cache já publicado no instante do preço, sem rede durante o replay.
  const instants = rows.filter((row) => row.equity).map((row) => row.at)
  const references = instants.length
    ? await createPtax(query).resolveMany(instants, 'previous')
    : undefined
  return rows.map(({ equity, brazil, now, ...quote }) => {
    const at = new Date(quote.at)
    const fxReference = equity && references?.get(quote.at)
    const price = brazil ? quote.brl : quote.usd
    return {
      ...quote,
      at: at.toISOString(),
      collectedAt: new Date(quote.collectedAt).toISOString(),
      ...(equity && { marketClosed: !equityOpen(new Date(now), brazil) }),
      stale: equity ? isEquityQuoteStale(at, new Date(now), brazil) : quote.stale,
      ...(fxReference &&
        price && {
          fxReference,
          [brazil ? 'usd' : 'brl']: convertReference(
            price,
            brazil ? 'BRL' : 'USD',
            fxReference.brlPerUsd,
          ).value,
        }),
    }
  })
}

export async function readLedger(
  query: Query,
  userId: string,
): Promise<Pick<Data, 'accounts' | 'assets' | 'events'>> {
  const accounts = await query<Account>(sql`SELECT a.id,a.name,b.name AS broker FROM accounts a
      JOIN brokers b ON b.user_id=a.user_id AND b.id=a.broker_id WHERE a.user_id=${userId}
      ORDER BY b.name,a.name,a.id`)
  const assets =
    await query<Asset>(sql`SELECT id,ticker,name,kind,currency,market,identifiers,catalog_id AS "catalogId" FROM assets
      WHERE user_id=${userId} ORDER BY ticker,market,id`)
  const events = await query<{
    id: string
    source: string
    payload: Event
    reference: PtaxReference | null
  }>(sql`SELECT t.id,t.source,t.payload,r.reference FROM active_transactions t
      LEFT JOIN transaction_fx_references r ON r.user_id=t.user_id AND r.transaction_id=t.id
      WHERE t.user_id=${userId} ORDER BY COALESCE(t.replay_seq,t.seq),t.seq`)
  return {
    accounts,
    assets: assets.map(({ catalogId, ...asset }) => ({ ...asset, ...(catalogId && { catalogId }) })),
    events: events.map(({ id, source, payload, reference }) => ({
      ...payload,
      ...(reference &&
        !payload.fx && {
          fx: reference.brlPerUsd,
          metadata: { ...payload.metadata, fxReference: JSON.stringify(reference) },
        }),
      id,
      source,
    })),
  }
}

export async function readData(query: Query, userId: string): Promise<Data> {
  const ledger = await readLedger(query, userId)
  const prices = await query<{ payload: Price }>(
    sql`SELECT payload FROM market_prices WHERE user_id=${userId} ORDER BY seq`,
  )
  const holdings = await query<{ payload: Holding }>(
    sql`SELECT payload FROM fund_holdings WHERE user_id=${userId} ORDER BY seq`,
  )
  const marketQuotes = await readMarketQuotes(query, userId)
  return {
    ...ledger,
    prices: prices.map((p) => p.payload),
    holdings: holdings.map((h) => h.payload),
    ...(marketQuotes.length && { marketQuotes }),
  }
}

export async function exportHistory(query: Query, userId: string) {
  const history: Record<string, unknown> = {}
  for (const table of [
    'portfolios',
    'brokers',
    'accounts',
    'assets',
    'market_prices',
    'fund_holdings',
    'transactions',
    'ledger_entries',
    'reversals',
    'transaction_fx_references',
    'reconciliation_issues',
    'import_batches',
    'import_rows',
    'tax_revisions',
    'audit_logs',
  ]) {
    history[table] = await query(sql`SELECT * FROM ${sql.identifier(table)} WHERE user_id=${userId}`)
  }
  return history
}
