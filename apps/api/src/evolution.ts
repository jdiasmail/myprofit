import {
  type Benchmark,
  benchmarks,
  type Data,
  type MarketHistory,
  monthlyEvolution,
  shiftMonth,
} from '@carteira/domain'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { authenticated } from './auth.ts'
import { asDate, brazilianDate, json, type SourceContext } from './catalog-download.ts'
import { storedPrices } from './close-sync.ts'
import { dailySeries, listing, monthlyPrices, type Series } from './daily-series.ts'
import type { Database } from './db.ts'
import { normalizePrice } from './market-cache.ts'
import type { Ptax } from './ptax.ts'
import { readData } from './repository.ts'
import { RequestError } from './security.ts'
import { currencyView } from './valuation.ts'

const month = z.string().regex(/^(?:19[9]\d|20\d{2})-(?:0[1-9]|1[0-2])$/)
export const evolutionQuery = z.strictObject({
  base: z.enum(['BRL', 'USD']).default('USD'),
  from: month,
  to: month,
})
type PublicData = Pick<MarketHistory, 'indices' | 'fx'>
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
async function benchmark(ctx: SourceContext, name: Benchmark, year: number) {
  const values: Record<string, string> = {}
  if (name === 'S&P 500') {
    const series = await dailySeries(ctx, {
      symbol: '^GSPC',
      market: 'SNP',
      kind: 'INDEX',
      currency: 'USD',
    })
    for (const [m, p] of Object.entries(monthlyPrices(series))) values[m] = p.price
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
          const series = await assets(JSON.stringify(l), () => dailySeries(ctx, l))
          for (const row of Object.values(monthlyPrices(series)))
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
        `Histórico público indisponível para ${failed + jobs.length - next} instrumento(s). Fechamentos salvos e cotações manuais foram mantidos.`,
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
    const { data, saved } = await authenticated(db, req, async (query, user) => ({
      data: await readData(query, user.id),
      saved: await storedPrices(query, user.id, `${shiftMonth(from, -1)}-01`, `${shiftMonth(to, 1)}-01`),
    }))
    // Rede fora da transação. Não enviar lançamentos nem identificadores privados aos provedores.
    const history: MarketHistory = (await load?.(data, from, to, now)) ?? {
      prices: [],
      distributions: [],
      fx: {},
      indices: {},
      warnings: [],
    }
    // Para a mesma sessão prevalece o original persistido. O domínio ainda
    // dá prioridade à referência manual na mesma data.
    history.prices.push(...saved)
    const { projected } = await currencyView(data, base, ptax, options.refreshFx, now.toISOString())
    return monthlyEvolution(projected, base, from, to, now.toISOString(), history)
  })
}
