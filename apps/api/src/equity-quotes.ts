import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { CatalogSourceError, json, type SourceContext } from './catalog-download.ts'
import { usAnchors } from './catalog-equities.ts'
import type { Query } from './db.ts'
import {
  collectBatches,
  type MarketMark,
  normalizePrice,
  type QuoteScope,
  quoteFilter,
  storeQuotes,
} from './market-cache.ts'

import { isoDate, isSession } from './sessions.ts'

const exchanges: Record<string, string> = {
  NMS: 'XNAS',
  NGM: 'XNAS',
  NCM: 'XNAS',
  NYQ: 'XNYS',
  PCX: 'ARCX',
  ASE: 'XASE',
  BTS: 'BATS',
  SAO: 'BVMF',
}
const endpoint = 'https://query1.finance.yahoo.com/v7/finance/spark'
const batchSize = 20
const responseSchema = z.object({
  spark: z.object({ result: z.array(z.unknown()), error: z.null() }),
})
const itemSchema = z.object({
  symbol: z.string(),
  response: z.tuple([
    z.object({
      meta: z.object({
        currency: z.enum(['USD', 'BRL']),
        symbol: z.string(),
        exchangeName: z.string(),
        instrumentType: z.enum(['ETF', 'EQUITY']),
        regularMarketTime: z.string().regex(/^\d{10}$/),
        regularMarketPrice: z.string(),
      }),
    }),
  ]),
})

type Instrument = { id: string; symbol: string; market: string; kind: string }

export async function refreshEquityQuotes(
  query: Query,
  ctx: SourceContext,
  region: 'US' | 'B3' = 'US',
  id?: string,
  scope?: QuoteScope,
) {
  const brazil = region === 'B3'
  const listing = brazil
    ? sql`market='BVMF' AND currency='BRL' AND kind IN ('Ação brasileira','ETF','FII','BDR')
        AND id='b3:'||(identifiers->>'isin') AND identifiers->>'b3'=ticker
        AND ticker ~ '^[A-Z0-9]{4}[0-9]{1,2}$'`
    : sql`currency='USD' AND kind IN ('ETF','Ação internacional','ADR')
        AND id='us:'||market||':'||(identifiers->>'nasdaq')
        AND identifiers->>'nasdaq' ~ '^[A-Z][A-Z0-9]{0,9}([.][A-Z])?$'`
  const instruments = await query<Instrument>(sql`
    SELECT id,CASE WHEN market='BVMF' THEN ticker||'.SA'
      ELSE replace(identifiers->>'nasdaq','.','-') END AS symbol,market,kind FROM catalog_instruments
    WHERE ${listing} AND (status='ACTIVE' OR directory IS NOT NULL)
      AND ${quoteFilter(scope, id)}
    ORDER BY track_quotes DESC,id IN (${sql.join(
      usAnchors.map(({ id }) => sql`${id}`),
      sql`, `,
    )}) DESC, id
  `)
  return collectBatches(query, instruments, batchSize, ctx.signal, async (batch) => {
    const url = new URL(endpoint)
    url.search = new URLSearchParams({
      symbols: batch.map((item) => item.symbol).join(','),
      range: '1d',
      interval: '1d',
    }).toString()
    const body = await json(ctx, url, {
      'user-agent': 'Vertice/1.0 (personal portfolio; public market data)',
      accept: 'application/json',
    })
    const response = responseSchema.safeParse(body)
    if (!response.success) throw new CatalogSourceError('YAHOO_RESPOSTA_INVALIDA')
    const marks = new Map<string, MarketMark>()
    for (const item of response.data.spark.result) {
      const result = itemSchema.safeParse(item)
      if (!result.success) continue
      const {
        symbol,
        response: [{ meta }],
      } = result.data
      const instrument = batch.find(
        (row) => row.symbol === symbol && row.market === exchanges[meta.exchangeName],
      )
      if (
        !instrument ||
        symbol !== meta.symbol ||
        meta.currency !== (brazil ? 'BRL' : 'USD') ||
        (meta.instrumentType === 'ETF' && instrument.kind !== 'ETF') ||
        (!brazil && instrument.kind === 'ETF' && meta.instrumentType !== 'ETF')
      )
        continue
      const price = normalizePrice(meta.regularMarketPrice)
      const timestamp = Number(meta.regularMarketTime) * 1000
      if (!price || timestamp > ctx.now.getTime()) continue
      marks.set(instrument.id, {
        id: instrument.id,
        at: new Date(timestamp).toISOString(),
        usd: brazil ? null : price,
        brl: brazil ? price : null,
      })
    }
    return storeQuotes(query, [...marks.values()], ctx.now, 'Yahoo Finance · pregão regular')
  })
}

const localClock = (timeZone: string) =>
  new Intl.DateTimeFormat('sv-SE', {
    timeZone,
    dateStyle: 'short',
    timeStyle: 'medium',
  })
const nyTime = localClock('America/New_York')
const spTime = localClock('America/Sao_Paulo')

const shortUs = new Set([
  '2025-07-03',
  '2025-11-28',
  '2025-12-24',
  '2026-11-27',
  '2026-12-24',
  '2027-11-26',
])
const ashes = new Set(['2025-03-05', '2026-02-18', '2027-02-10'])
function hours(date: string, brazil: boolean) {
  if (!isSession(date, brazil ? 'B3' : 'US')) return
  if (!brazil) return { open: 570, close: shortUs.has(date) ? 780 : 960 }
  const nyHour = nyTime.format(new Date(`${date}T18:00:00Z`)).slice(11, 13)
  return { open: ashes.has(date) ? 780 : 600, close: nyHour === '13' ? 1080 : 1020 }
}
export function equityOpen(now: Date, brazil = false) {
  const local = (brazil ? spTime : nyTime).format(now)
  const session = hours(local.slice(0, 10), brazil)
  const minutes = parseInt(local.slice(11, 13), 10) * 60 + parseInt(local.slice(14, 16), 10)
  return !!session && minutes >= session.open && minutes < session.close
}

// O relógio de defasagem só corre na janela local de referência da bolsa.
// Usamos datas civis locais para que o horário de verão não desloque a abertura.
export function isEquityQuoteStale(at: Date, now: Date, brazil = false) {
  const clock = brazil ? spTime : nyTime
  const localTime = (time: Date) => Date.parse(`${clock.format(time).replace(' ', 'T')}Z`)
  const start = localTime(at)
  const end = localTime(now)
  const minute = 60_000
  const day = 1440 * minute
  if (end - start > 7 * day) return true
  let elapsed = 0
  for (let date = Math.floor(start / day) * day; date <= end; date += day) {
    const session = hours(isoDate(date), brazil)
    if (!session) continue
    const open = Math.max(start, date + session.open * minute)
    const close = Math.min(end, date + session.close * minute)
    elapsed += Math.max(0, close - open)
  }
  return elapsed > 120 * minute
}
