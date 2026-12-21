import { report } from './accounting.ts'
import { asOf, displayRate } from './market.ts'
import { convert, D, div, type Money, minus, plus, str, times, zero } from './math.ts'
import { type Base, type Data, settlementCurrency, type Trade } from './types.ts'

export const benchmarks = ['IBOV', 'CDI', 'IPCA', 'IFIX', 'IDIV', 'S&P 500'] as const
export type Benchmark = (typeof benchmarks)[number]
export type HistoricalPrice = {
  assetId: string
  date: string
  price: string
  currency: Base
  source: string
}
export type DistributionEvent = {
  assetId: string
  exDate: string
  perUnit: string
  currency: Base
  source: string
}
export type MarketHistory = {
  prices: HistoricalPrice[]
  distributions: DistributionEvent[]
  fx: Record<string, { date: string; rate: string; side: 'buy' | 'sell' }>
  indices: Partial<Record<Benchmark, Record<string, string>>>
  warnings: string[]
}
export type IncomeEntry = {
  eventId: string
  accountId: string
  assetId: string
  date: string
  type: 'DIVIDEND' | 'INTEREST'
  original: string | null
  currency: Base
  amount: string | null
  fx: string | null
}
export type EstimatedIncome = DistributionEvent & { accountId: string; quantity: string; gross: string }
export type MonthClose = {
  assetId: string
  quantity: string
  value: string | null
  price: string | null
  source: string
  date: string | null
}
export type EvolutionMonth = {
  month: string
  value: string | null
  monthly: string | null
  accumulated: string | null
  purchases: string | null
  sales: string | null
  realized: string | null
  income: string | null
  result: string | null
  basis: string | null
  entries: IncomeEntry[]
  holdings: MonthClose[]
  comparisons: Record<Benchmark, string | null>
  issues: string[]
}
export type Evolution = {
  from: string
  to: string
  asOf: string
  base: Base
  rows: EvolutionMonth[]
  estimates: EstimatedIncome[]
  warnings: string[]
  income: string | null
  realized: string | null
}
const brDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' })
const day = (at: string) => brDate.format(new Date(at))
export function shiftMonth(month: string, offset: number) {
  const d = new Date(`${month}-01T00:00:00Z`)
  d.setUTCMonth(d.getUTCMonth() + offset)
  return d.toISOString().slice(0, 7)
}
const dec = (v: string | null | undefined): Money => (v == null ? null : new D(v))
const one = new D('1')
const empty = (): MarketHistory => ({ prices: [], distributions: [], fx: {}, indices: {}, warnings: [] })
const compound = (prior: Money, rate: Money) => times(prior, plus(one, rate))

function indexReturn(name: Benchmark, market: MarketHistory, month: string, base: Base) {
  const prior = shiftMonth(month, -1)
  const series = market.indices[name]
  const current = dec(series?.[month])
  const factor =
    name === 'CDI' || name === 'IPCA'
      ? plus(one, div(current, new D('100')))
      : div(current, dec(series?.[prior]))
  const currency = name === 'S&P 500' ? 'USD' : 'BRL'
  if (currency === base) return minus(factor, one)
  const start = dec(market.fx[prior]?.rate),
    end = dec(market.fx[month]?.rate)
  return minus(times(factor, base === 'BRL' ? div(end, start) : div(start, end)), one)
}

type Quote = { date: string; price: Money; source: string; manual: boolean }
function closePrices(data: Data, base: Base, history: MarketHistory, asAt: string) {
  const prices = new Map<string, Quote>()
  function save(id: string, date: string, price: Money, source: string, manual = false) {
    if (date > day(asAt) || price === null) return
    const key = `${date.slice(0, 7)}:${id}`
    const old = prices.get(key)
    if (!old || old.date < date || (old.date === date && (manual || !old.manual)))
      prices.set(key, { date, price, source, manual })
  }
  for (const p of history.prices) {
    const ref = history.fx[p.date.slice(0, 7)]
    const suffix = base === p.currency ? '' : ` · PTAX ${ref?.date} (${ref?.rate})`
    save(p.assetId, p.date, convert(new D(p.price), p.currency, base, ref?.rate), p.source + suffix)
  }
  for (const p of [...data.prices].sort((a, b) => a.at.localeCompare(b.at))) {
    if (p.kind === 'NAV') continue
    const fx = displayRate(p, base, data.displayFx)
    save(
      p.assetId,
      day(p.at),
      convert(new D(p.price), p.currency, base, fx),
      p.source +
        (p.quality === 'ESTIMATED' ? ' · estimativa' : '') +
        (!p.fx && fx ? ` · PTAX de referência (${fx})` : ''),
      true,
    )
  }
  // Uma cotação da tela atual nunca é usada para preencher meses passados.
  for (const q of data.marketQuotes ?? []) {
    if (day(q.at).slice(0, 7) === day(asAt).slice(0, 7))
      save(
        q.assetId,
        day(q.at),
        dec(base === 'BRL' ? q.brl : q.usd),
        q.source + (q.stale ? ' · defasada' : ''),
      )
  }
  return prices
}

export function monthlyEvolution(
  input: Data,
  base: Base,
  from: string,
  to: string,
  asAt: string,
  history: MarketHistory = empty(),
): Evolution {
  const today = day(asAt)
  if (
    ![from, to].every((m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(m)) ||
    from > to ||
    to > today.slice(0, 7) ||
    shiftMonth(from, 35) < to
  )
    throw new RangeError('Período mensal inválido.')
  const data = asOf(input, asAt)
  const assets = new Map(data.assets.map((a) => [a.id, a]))
  const events = new Map(data.events.map((e) => [e.id, e]))
  // Um replay apenas. Marcas de fechamento são exclusivas desta projeção.
  const { trades } = report({ ...data, prices: [], holdings: [], marketQuotes: [] }, base, '0', true)
  const prices = closePrices(data, base, history, asAt)
  const books = new Map<string, Trade>()
  const factors = new Map<string, string>()
  const rows: EvolutionMonth[] = []
  const estimates: EstimatedIncome[] = []
  const distributions = history.distributions
    .filter((d) => d.exDate.slice(0, 7) >= from && d.exDate.slice(0, 7) <= to && d.exDate <= today)
    .sort((a, b) => a.exDate.localeCompare(b.exDate))
  let dist = 0,
    cursor = 0
  const key = (t: Trade) => JSON.stringify([t.accountId, t.assetId])
  function beforeDate(date: string) {
    while (dist < distributions.length && distributions[dist].exDate <= date) {
      const d = distributions[dist++]
      for (const b of books.values()) {
        if (b.assetId !== d.assetId || !new D(b.quantity).gt(0)) continue
        estimates.push({
          ...d,
          accountId: b.accountId,
          quantity: b.quantity,
          gross: new D(b.quantity).mul(d.perUnit).toFixed(),
        })
      }
    }
  }
  let lastValue: Money = zero,
    lastUnrealized: Money = zero
  // O zero representa a abertura, antes de aplicar a primeira variação mensal.
  let portfolio: Money = one
  const indices = new Map<Benchmark, Money>(benchmarks.map((name) => [name, one]))
  for (let m = shiftMonth(from, -1); m <= to; m = shiftMonth(m, 1)) {
    const issues = new Set<string>()
    const entries: IncomeEntry[] = []
    let purchases: Money = zero,
      sales: Money = zero,
      income: Money = zero,
      realized: Money = zero,
      accrued: Money = zero,
      inputs: Money = zero
    let adjustment = false
    const end = `${shiftMonth(m, 1)}-01`
    while (cursor < trades.length && day(trades[cursor].at) < end) {
      const t = trades[cursor++]
      const date = day(t.at)
      beforeDate(date)
      const e = events.get(t.eventId)
      if (!e) continue
      const previous = books.get(key(t))
      books.set(key(t), t)
      if (['SPLIT', 'REVERSE_SPLIT', 'CORPORATE_ACTION'].includes(e.type)) factors.set(e.assetId, date)
      if (m < from) continue
      for (const field of ['bought', 'sold', 'accrued'] as const) {
        const delta = minus(dec(t[field]), previous ? dec(previous[field]) : zero)
        if (field === 'bought') purchases = plus(purchases, delta)
        if (field === 'sold') sales = plus(sales, delta)
        if (field === 'accrued') accrued = plus(accrued, delta)
      }
      if (t.eventRealized !== undefined) realized = plus(realized, dec(t.eventRealized))
      if (t.accountId !== e.accountId || t.assetId !== e.assetId) continue
      if (e.type === 'ADJUSTMENT') adjustment = true
      if (e.type === 'DEPOSIT' || e.type === 'OPENING_BALANCE') inputs = plus(inputs, dec(t.gross))
      if ((e.type === 'BUY' && !e.metadata?.cashAssetId) || e.type === 'OPTION_EXERCISE')
        inputs = plus(inputs, dec(t.net))
      if (e.type === 'DIVIDEND' || e.type === 'INTEREST') {
        income = plus(income, dec(t.gross))
        entries.push({
          eventId: e.id,
          assetId: e.assetId,
          accountId: e.accountId,
          type: e.type,
          date,
          currency: e.currency,
          original: e.currency === 'USD' ? t.usd : t.brl,
          amount: t.gross,
          fx: displayRate(e, base, data.displayFx) ?? null,
        })
      }
    }
    beforeDate(`${m}-31`)
    let value: Money = zero,
      cost: Money = zero
    const units = new Map<string, InstanceType<typeof D>>()
    for (const b of books.values()) {
      if (new D(b.quantity).isZero()) continue
      if (new D(b.quantity).lt(0)) {
        issues.add('Saldo negativo: confira a conciliação.')
        value = null
      }
      units.set(b.assetId, (units.get(b.assetId) ?? zero).plus(b.quantity))
      cost = plus(cost, dec(b.cost))
    }
    const holdings: MonthClose[] = []
    for (const [id, q] of units) {
      const asset = assets.get(id)
      const cash = settlementCurrency(asset)
      const fx = history.fx[m]
      const quote = prices.get(`${m}:${id}`)
      const mark =
        cash === base
          ? { price: one, source: 'Valor nominal', date: null }
          : cash && fx && (!quote || quote.date < fx.date)
            ? {
                price: convert(one, cash, base, fx.rate),
                source: `BCB/PTAX · ${fx.side === 'buy' ? 'compra' : 'venda'}`,
                date: fx.date,
              }
            : quote && quote.date >= (factors.get(id) ?? '')
              ? quote
              : undefined
      const price = mark?.price ?? null,
        amount = times(q, price)
      if (!price) issues.add(`Sem cotação ou câmbio no mês: ${asset?.ticker ?? id}.`)
      value = plus(value, amount)
      holdings.push({
        assetId: id,
        quantity: q.toFixed(),
        value: str(amount),
        price: str(price),
        date: mark?.date ?? null,
        source: mark?.source ?? 'Pendente',
      })
    }
    const unrealized = minus(value, cost)
    if (m >= from) {
      const active = books.size > 0
      const result = adjustment || !active ? null : plus(accrued, minus(unrealized, lastUnrealized))
      const basis = plus(lastValue, inputs)
      const rate = basis?.gt(0) ? div(result, basis) : null
      if (adjustment) issues.add('Ajuste no mês: resultado a conferir.')
      if (!income) issues.add('Falta câmbio de provento.')
      if (active && !cost) issues.add('Custo do saldo incompleto.')
      if (active && !lastValue) issues.add('Falta avaliação no encerramento anterior.')
      if (!active) issues.add('Sem histórico até este mês.')
      if (active && !basis) issues.add('Base de cálculo incompleta.')
      if (active && basis?.gt(0) && !rate && !issues.size)
        issues.add('Há operações sem valor ou câmbio histórico.')
      // Meses sem capital antes da primeira operação não contam como retorno.
      // Depois de uma lacuna real, não reiniciar o acumulado em uma base diferente.
      if (active && !(basis?.isZero() && result?.isZero())) portfolio = compound(portfolio, rate)
      const accumulated = active && rate !== null ? minus(portfolio, one) : null
      const comparisons = {} as Record<Benchmark, string | null>
      for (const name of benchmarks) {
        const level = compound(indices.get(name) ?? null, indexReturn(name, history, m, base))
        indices.set(name, level)
        comparisons[name] = str(minus(level, one))
      }
      rows.push({
        month: m,
        monthly: str(rate),
        accumulated: str(accumulated),
        value: active ? str(value) : null,
        basis: str(basis),
        result: str(result),
        purchases: str(purchases),
        sales: str(sales),
        income: str(income),
        realized: str(realized),
        entries,
        holdings,
        comparisons,
        issues: [...issues],
      })
    }
    lastValue = value
    lastUnrealized = unrealized
  }
  return {
    from,
    to,
    base,
    asOf: asAt,
    rows,
    estimates,
    warnings: history.warnings,
    income: str(rows.reduce<Money>((s, row) => plus(s, dec(row.income)), zero)),
    realized: str(rows.reduce<Money>((s, row) => plus(s, dec(row.realized)), zero)),
  }
}
