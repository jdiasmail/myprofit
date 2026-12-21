import {
  type Asset,
  type Benchmark,
  benchmarks,
  type Data,
  type MarketHistory,
  monthlyEvolution,
  shiftMonth,
} from '@carteira/domain'
import { Decimal } from 'decimal.js'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { authenticated } from './auth.ts'
import { asDate, brazilianDate, coinGeckoJson, json, type SourceContext } from './catalog-download.ts'
import type { Database } from './db.ts'
import { normalizePrice } from './market-cache.ts'
import type { Ptax } from './ptax.ts'
import { readData } from './repository.ts'
import { RequestError } from './security.ts'
import { currencyView } from './valuation.ts'

const D = Decimal.clone({ precision: 60 })
const month = z.string().regex(/^(?:19[9]\d|20\d{2})-(?:0[1-9]|1[0-2])$/)
export const evolutionQuery = z.strictObject({
  base: z.enum(['BRL', 'USD']).default('USD'),
  from: month,
  to: month,
})
type Series = {
  prices: Record<string, { date: string; price: string }>
  distributions: { exDate: string; perUnit: string }[]
  currency: 'BRL' | 'USD'
  source: string
}
type PublicData = Pick<MarketHistory, 'indices' | 'fx'>
const publicHeaders = {
  'user-agent': 'Vertice/1.0 (personal portfolio; public market data)',
  accept: 'application/json',
}

// Cache exclusivamente por identificação pública. Não guardar IDs privados ou resultados da carteira.
function cache<T>() {
  const values = new Map<string, { until: number; value: T }>()
  const active = new Map<string, Promise<T>>()
  const pause = new Map<string, number>()
  return async (key: string, load: () => Promise<T>) => {
    const known = values.get(key)
    if (known && known.until > Date.now()) return known.value
    const current = active.get(key)
    if (current) return current
    if ((pause.get(key) ?? 0) > Date.now()) throw Error('Fonte temporariamente indisponível')
    const pending = load()
      .then((value) => {
        if (values.size >= 512) values.delete(values.keys().next().value as string)
        values.set(key, { value, until: Date.now() + 3_600_000 })
        pause.delete(key)
        return value
      })
      .catch((err) => {
        if (pause.size >= 512) pause.delete(pause.keys().next().value as string)
        pause.set(key, Date.now() + 120_000)
        throw err
      })
      .finally(() => active.delete(key))
    active.set(key, pending)
    return pending
  }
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
  kind: 'INDEX' | 'CRYPTOCURRENCY' | 'EQUITY' | 'COIN'
}
function listing(a: Asset): Listing | undefined {
  const nasdaq = a.identifiers?.nasdaq
  if (
    nasdaq &&
    /^[A-Z][A-Z0-9]{0,9}([.][A-Z])?$/.test(nasdaq) &&
    a.currency === 'USD' &&
    a.catalogId === `us:${a.market}:${nasdaq}` &&
    ['ETF', 'ADR', 'Ação internacional'].includes(a.kind)
  )
    return { symbol: nasdaq.replace('.', '-'), currency: 'USD', market: a.market, kind: 'EQUITY' }
  if (
    a.market === 'BVMF' &&
    a.currency === 'BRL' &&
    a.identifiers?.isin &&
    a.catalogId === `b3:${a.identifiers.isin}` &&
    a.identifiers.b3 === a.ticker &&
    /^[A-Z0-9]{4}[0-9]{1,2}$/.test(a.ticker)
  )
    return { symbol: `${a.ticker}.SA`, currency: 'BRL', market: a.market, kind: 'EQUITY' }
  const coin = a.identifiers?.coingecko
  if (coin && /^[a-z0-9][a-z0-9_-]{0,129}$/.test(coin) && a.catalogId === `coingecko:${coin}`) {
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
function addPrice(series: Series, date: string, price: string | undefined | null) {
  const month = date.slice(0, 7)
  if (price && (!series.prices[month] || date > series.prices[month].date))
    series.prices[month] = { date, price }
}
async function chart(ctx: SourceContext, l: Listing): Promise<Series> {
  const url = new URL(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(l.symbol)}`,
  )
  url.search = new URLSearchParams({ range: '5y', interval: '1d', events: 'div,splits' }).toString()
  const [raw] = yahoo.parse(await json(ctx, url, publicHeaders)).chart.result
  const meta = raw.meta
  if (
    meta.symbol !== l.symbol ||
    meta.currency !== l.currency ||
    (l.kind === 'EQUITY'
      ? exchanges[meta.exchangeName] !== l.market || !['ETF', 'EQUITY'].includes(meta.instrumentType)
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
  for (const [i, t] of raw.timestamp.entries()) {
    const date = iso(t)
    if (parseInt(t, 10) * 1000 <= ctx.now.getTime()) addPrice(series, date, nominal(closes[i], date))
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
  for (const [t, price] of prices) {
    const stamp = parseInt(t, 10)
    if (stamp <= ctx.now.getTime())
      addPrice(series, asDate(new Date(stamp), 'America/Sao_Paulo'), normalizePrice(price))
  }
  return series
}

async function benchmark(ctx: SourceContext, name: Benchmark, year: number) {
  const values: Record<string, string> = {}
  if (name === 'S&P 500') {
    const series = await chart(ctx, { symbol: '^GSPC', market: 'SNP', kind: 'INDEX', currency: 'USD' })
    for (const [m, p] of Object.entries(series.prices)) values[m] = p.price
  } else if (name === 'IPCA' || name === 'CDI') {
    const code = name === 'IPCA' ? '433' : '4391'
    const url = new URL(
      `https://api.bcb.gov.br/dados/serie/bcdata.sgs.${code}/dados?formato=json&dataInicial=01/01/${year - 5}&dataFinal=31/12/${year}`,
    )
    const rows = z
      .array(
        z.object({
          data: z.string().regex(/^01\/\d\d\/\d{4}$/),
          valor: z.string().regex(/^-?\d+(?:\.\d+)?$/),
        }),
      )
      .parse(await json(ctx, url))
    for (const r of rows) values[brazilianDate(r.data).slice(0, 7)] = r.valor
  } else {
    const params = Buffer.from(
      JSON.stringify({
        index: name === 'IBOV' ? 'IBOVESPA' : name,
        language: 'pt-br',
        dateInitial: `${year - 5}-01-01`,
        dateFinal: `${year}-12-31`,
      }),
    ).toString('base64')
    const url = new URL(
      `https://sistemaswebb3-listados.b3.com.br/indexStatisticsProxy/IndexCall/GetMonthlyEvolution/${params}`,
    )
    const rows = z
      .array(
        z.object({
          month: z.string().regex(/^(?:[1-9]|1[0-2])$/),
          year: z.string().regex(/^\d{4}$/),
          indexClosingRate: z.string().nullable(),
        }),
      )
      .parse(await json(ctx, url))
    for (const r of rows) {
      const price = normalizePrice(r.indexClosingRate)
      if (price) values[`${r.year}-${r.month.padStart(2, '0')}`] = price
    }
  }
  if (!Object.keys(values).length) throw Error('Sem observações')
  return values
}

export function createHistory(ptax: Ptax, fetcher: typeof fetch, coinGeckoKey?: string) {
  const assets = cache<Series>(),
    indices = cache<Record<string, string>>()
  return async (
    data: Pick<Data, 'assets' | 'events'>,
    from: string,
    to: string,
    now: Date,
  ): Promise<MarketHistory> => {
    const today = asDate(now, 'America/Sao_Paulo')
    const year = parseInt(today.slice(0, 4), 10)
    const refs: PublicData = { indices: {}, fx: {} }
    const history: MarketHistory = { ...refs, prices: [], distributions: [], warnings: [] }
    const ctx: SourceContext = {
      now,
      coinGeckoKey,
      signal: AbortSignal.timeout(9000),
      fetch: (u, o) => fetcher(u, { ...o, redirect: 'error' }),
    }
    const fx = async () => {
      for (
        let y = parseInt(shiftMonth(from, -1).slice(0, 4), 10);
        y <= parseInt(to.slice(0, 4), 10);
        y++
      ) {
        const start = shiftMonth(from, -1)
        const first = `${start.startsWith(String(y)) ? start : `${y}-01`}-01`
        const last = to.startsWith(String(y))
          ? new Date(Date.UTC(y, parseInt(to.slice(5), 10), 0)).toISOString().slice(0, 10)
          : `${y}-12-31`
        const response = await ptax.history({ from: first, to: last })
        if (response.unavailable)
          history.warnings.push(`PTAX de ${y}: fonte indisponível, usando apenas referências em cache.`)
        for (const q of response.quotes) {
          if (q.effectiveDate > today) continue
          const m = q.effectiveDate.slice(0, 7)
          if (!refs.fx[m] || refs.fx[m].date < q.effectiveDate)
            refs.fx[m] = { date: q.effectiveDate, rate: q.brlPerUsd, side: q.side }
        }
      }
    }
    const requested = new Set(
      data.events
        .filter(
          (e) => Date.parse(e.at) <= now.getTime() && e.at < `${shiftMonth(to, 1)}-01T03:00:00.000Z`,
        )
        .flatMap((e) => [e.assetId, e.toAssetId, e.feeAssetId]),
    )
    const jobs = data.assets
      .filter((a) => requested.has(a.id))
      .flatMap((a) => {
        const l = listing(a)
        return l ? [{ id: a.id, l }] : []
      })
    let next = 0,
      failed = 0
    async function worker() {
      while (next < jobs.length && !ctx.signal?.aborted) {
        const { id, l } = jobs[next++]
        try {
          const series = await assets(JSON.stringify(l), () =>
            l.kind === 'COIN' ? coinHistory(ctx, l) : chart(ctx, l),
          )
          for (const row of Object.values(series.prices))
            history.prices.push({
              ...row,
              assetId: id,
              currency: series.currency,
              source: series.source,
            })
          for (const d of series.distributions)
            history.distributions.push({
              ...d,
              assetId: id,
              currency: series.currency,
              source: 'Yahoo Finance · data ex',
            })
        } catch {
          failed++
        }
      }
    }
    await Promise.all([
      fx().catch(() => history.warnings.push('PTAX histórica indisponível.')),
      ...benchmarks.map(async (name) => {
        try {
          refs.indices[name] = await indices(`${year}:${name}`, () => benchmark(ctx, name, year))
        } catch {
          history.warnings.push(`${name}: série indisponível.`)
        }
      }),
      ...Array.from({ length: Math.min(4, jobs.length) }, worker),
    ])
    if (failed || next < jobs.length)
      history.warnings.push(
        `Histórico público indisponível para ${failed + jobs.length - next} instrumento(s). As cotações manuais foram mantidas.`,
      )
    return history
  }
}

export function registerEvolution(
  api: FastifyInstance,
  db: Database,
  ptax: Ptax,
  options: {
    historyFetch?: typeof fetch
    coinGeckoKey?: string
    historyNow?: () => Date
    refreshFx: boolean
  },
) {
  const load = options.historyFetch
    ? createHistory(ptax, options.historyFetch, options.coinGeckoKey)
    : undefined
  api.get('/api/evolution', async (req) => {
    const { from, to, base } = evolutionQuery.parse(req.query)
    const now = options.historyNow?.() ?? new Date()
    if (
      from < '1995-01' ||
      to < from ||
      to > asDate(now, 'America/Sao_Paulo').slice(0, 7) ||
      shiftMonth(from, 35) < to
    )
      throw new RequestError(400, 'Escolha até 36 meses, sem datas futuras.')
    const data = await authenticated(db, req, (query, user) => readData(query, user.id))
    // Rede fora da transação. Não enviar lançamentos nem identificadores privados aos provedores.
    const history = await load?.(data, from, to, now)
    const { projected } = await currencyView(data, base, ptax, options.refreshFx, now.toISOString())
    return monthlyEvolution(projected, base, from, to, now.toISOString(), history)
  })
}
