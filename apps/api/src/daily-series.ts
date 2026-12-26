import type { Asset } from '@carteira/domain'
import { Decimal } from 'decimal.js'
import { z } from 'zod'
import { coinGeckoJson, json, type SourceContext } from './catalog-download.ts'
import { normalizePrice } from './market-cache.ts'
import { dayMs, isoDate, isSession, lastSession, type Region } from './sessions.ts'

const D = Decimal.clone({ precision: 60 })
export type Series = {
  prices: Record<string, { date: string; price: string }>
  distributions: { exDate: string; perUnit: string }[]
  currency: 'BRL' | 'USD'
  source: string
}
const publicHeaders = {
  'user-agent': 'Vertice/1.0 (personal portfolio; public market data)',
  accept: 'application/json',
}

const cryptoSymbols = new Map([
  ['bitcoin', 'BTC'],
  ['ethereum', 'ETH'],
  ['usd-coin', 'USDC'],
  ['tether', 'USDT'],
  ['solana', 'SOL'],
  ['binancecoin', 'BNB'],
])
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
type Listing = {
  symbol: string
  currency: 'USD' | 'BRL'
  market: string
  etf?: boolean
  kind: 'INDEX' | 'CRYPTOCURRENCY' | 'EQUITY' | 'COIN'
}
export function listing(
  a: Pick<Asset, 'catalogId' | 'ticker' | 'kind' | 'currency' | 'market' | 'identifiers'>,
): Listing | undefined {
  const nasdaq = a.identifiers?.nasdaq
  if (
    nasdaq &&
    /^[A-Z][A-Z0-9]{0,9}([.][A-Z])?$/.test(nasdaq) &&
    a.currency === 'USD' &&
    a.catalogId === `us:${a.market}:${nasdaq}` &&
    ['ETF', 'ADR', 'Ação internacional'].includes(a.kind)
  )
    return {
      symbol: nasdaq.replace('.', '-'),
      currency: 'USD',
      market: a.market,
      kind: 'EQUITY',
      etf: a.kind === 'ETF',
    }
  if (
    a.market === 'BVMF' &&
    ['Ação brasileira', 'FII', 'ETF', 'BDR'].includes(a.kind) &&
    a.currency === 'BRL' &&
    a.identifiers?.isin &&
    a.catalogId === `b3:${a.identifiers.isin}` &&
    a.identifiers.b3 === a.ticker &&
    /^[A-Z0-9]{4}[0-9]{1,2}$/.test(a.ticker)
  )
    return {
      symbol: `${a.ticker}.SA`,
      currency: 'BRL',
      market: a.market,
      kind: 'EQUITY',
      etf: a.kind === 'ETF',
    }
  const coin = a.identifiers?.coingecko
  if (
    ['Criptomoeda', 'Stablecoin'].includes(a.kind) &&
    coin &&
    /^[a-z0-9][a-z0-9_-]{0,129}$/.test(coin) &&
    a.catalogId === `coingecko:${coin}`
  ) {
    const symbol = cryptoSymbols.get(coin)
    return symbol && symbol === a.ticker.toUpperCase()
      ? { symbol: `${symbol}-USD`, currency: 'USD', market: 'CCC', kind: 'CRYPTOCURRENCY' }
      : { symbol: coin, currency: 'USD', market: 'CoinGecko', kind: 'COIN' }
  }
}
const epoch = z.string().regex(/^\d{9,10}$/)
const yahoo = z.object({
  chart: z.object({
    error: z.null(),
    result: z.tuple([
      z.object({
        meta: z.object({
          symbol: z.string(),
          exchangeName: z.string(),
          currency: z.string(),
          instrumentType: z.string(),
        }),
        timestamp: z.array(epoch),
        indicators: z.object({ quote: z.tuple([z.object({ close: z.array(z.string().nullable()) })]) }),
        events: z
          .object({
            dividends: z.record(z.string(), z.object({ amount: z.string(), date: epoch })).optional(),
            splits: z
              .record(
                z.string(),
                z.object({ date: epoch, numerator: z.string(), denominator: z.string() }),
              )
              .optional(),
          })
          .optional(),
      }),
    ]),
  }),
})
const iso = (stamp: string) => new Date(parseInt(stamp, 10) * 1000).toISOString().slice(0, 10)
export function regionOf(l: Listing): Region {
  return l.kind !== 'EQUITY' ? 'CRYPTO' : l.market === 'BVMF' ? 'B3' : 'US'
}
export function dailySeries(ctx: SourceContext, l: Listing, from?: string) {
  return l.kind === 'COIN' ? coinHistory(ctx, l) : chart(ctx, l, from)
}
export function monthlyPrices(series: Series) {
  const months: Series['prices'] = {}
  for (const p of Object.values(series.prices)) {
    const month = p.date.slice(0, 7)
    if (!months[month] || months[month].date < p.date) months[month] = p
  }
  return months
}
async function chart(ctx: SourceContext, l: Listing, from?: string): Promise<Series> {
  const url = new URL(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(l.symbol)}`,
  )
  // Janelas públicas fixas, nunca as datas exatas das operações. Incluir splits até hoje.
  const params = new URLSearchParams({ interval: '1d', events: 'div,splits' })
  const age = from ? ctx.now.getTime() - Date.parse(from) : undefined
  if (age !== undefined && age >= 1800 * dayMs) {
    params.set('period1', '788918400') // 1995-01-01 UTC
    params.set('period2', String(Math.floor(ctx.now.getTime() / 1000)))
  } else params.set('range', age !== undefined && age < 26 * dayMs ? '1mo' : '5y')
  url.search = params.toString()
  const [raw] = yahoo.parse(await json(ctx, url, publicHeaders)).chart.result
  const meta = raw.meta
  if (
    meta.symbol !== l.symbol ||
    meta.currency !== l.currency ||
    (l.kind === 'EQUITY'
      ? exchanges[meta.exchangeName] !== l.market ||
        (meta.instrumentType !== 'EQUITY' && !(meta.instrumentType === 'ETF' && l.etf)) ||
        (l.etf && l.market !== 'BVMF' && meta.instrumentType !== 'ETF')
      : meta.instrumentType !== l.kind || meta.exchangeName !== l.market)
  )
    throw Error('Instrumento divergente')
  const series: Series = {
    prices: {},
    distributions: [],
    currency: l.currency,
    source: 'Yahoo Finance · fechamento',
  }
  const splits = Object.values(raw.events?.splits ?? {}).map((s) => {
    const num = normalizePrice(s.numerator),
      den = normalizePrice(s.denominator)
    if (!num || !den) throw Error('Fator inválido')
    return { date: iso(s.date), factor: new D(num).div(den) }
  })
  // close (não adjclose) já reflete splits posteriores. Voltar à unidade da época.
  function nominal(value: string | null, date: string) {
    const price = normalizePrice(value)
    if (!price) return null
    return splits.reduce((n, s) => (s.date > date ? n.mul(s.factor) : n), new D(price)).toFixed()
  }
  const closes = raw.indicators.quote[0].close
  if (closes.length !== raw.timestamp.length) throw Error('Histórico inconsistente')
  const region = regionOf(l)
  const through = lastSession(ctx.now, region)
  for (const [i, t] of raw.timestamp.entries()) {
    const date = iso(t)
    if (date > through || !isSession(date, region)) continue
    const price = nominal(closes[i], date)
    if (price) series.prices[date] = { date, price }
  }
  if (l.kind === 'EQUITY')
    for (const d of Object.values(raw.events?.dividends ?? {})) {
      const exDate = iso(d.date),
        perUnit = nominal(d.amount, exDate)
      if (perUnit) series.distributions.push({ exDate, perUnit })
    }
  if (!Object.keys(series.prices).length) throw Error('Sem fechamentos')
  return series
}
async function coinHistory(ctx: SourceContext, l: Listing) {
  const url = new URL(
    `https://api.coingecko.com/api/v3/coins/${l.symbol}/market_chart?vs_currency=usd&days=365&interval=daily`,
  )
  const { prices } = z
    .object({ prices: z.array(z.tuple([z.string().regex(/^\d{13}$/), z.string()])) })
    .parse(await coinGeckoJson(ctx, url, false))
  const series: Series = {
    prices: {},
    distributions: [],
    currency: 'USD',
    source: 'CoinGecko · histórico diário',
  }
  const through = lastSession(ctx.now, 'CRYPTO')
  for (const [t, value] of prices) {
    const stamp = parseInt(t, 10)
    if (stamp % dayMs !== 0) continue
    const date = isoDate(stamp - dayMs)
    const price = normalizePrice(value)
    if (price && date <= through) series.prices[date] = { date, price }
  }
  if (!Object.keys(series.prices).length) throw Error('Sem fechamentos')
  return series
}
