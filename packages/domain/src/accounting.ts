import type { Decimal } from 'decimal.js'
import { conversionAmount, inKindFeeValue, withCashUnits } from './exchange-values.ts'
import { exposures } from './exposure.ts'
import { displayRate } from './market.ts'
import { convert, D, div, type Money, minus, plus, str, times, zero } from './math.ts'
import { performance } from './performance.ts'
import type {
  AutomaticQuote,
  Base,
  Data,
  Event,
  Issue,
  Point,
  Position,
  Price,
  Report,
  Trade,
} from './types.ts'
import { settlementCurrency } from './types.ts'

const amounts = [
  'releasedBasis',
  'cost',
  'bought',
  'sold',
  'realized',
  'income',
  'expenses',
  'tax',
] as const
function book(assetId: string, accountId?: string) {
  return {
    assetId,
    accountId,
    quantity: zero,
    buyQuantity: zero,
    sellQuantity: zero,
    cycle: 0,
    partialHistory: false,
    cost: zero as Money,
    releasedBasis: zero as Money,
    bought: zero as Money,
    sold: zero as Money,
    realized: zero as Money,
    income: zero as Money,
    expenses: zero as Money,
    tax: zero as Money,
  }
}
type Book = ReturnType<typeof book>
function add(dst: Book, src: Book) {
  for (const key of amounts) dst[key] = plus(dst[key], src[key])
  for (const key of ['quantity', 'buyQuantity', 'sellQuantity'] as const)
    dst[key] = dst[key].plus(src[key])
  dst.cycle = Math.max(dst.cycle, src.cycle)
  dst.partialHistory ||= src.partialHistory
}
function ratio(change: Money, basis: Money) {
  return basis?.gt(0) ? str(div(change, basis)) : null
}
function metrics(b: Book, p: Money, deficit = false): Position {
  const value = b.quantity.isZero() ? zero : times(p, b.quantity)
  const unrealized = minus(value, b.cost)
  const accrued = minus(minus(plus(b.realized, b.income), b.expenses), b.tax)
  const result = plus(accrued, unrealized)
  const historicalCost = deficit || b.quantity.lt(0) ? null : plus(b.cost, b.releasedBasis)
  return {
    assetId: b.assetId,
    accountId: b.accountId,
    cycle: b.cycle,
    partialHistory: b.partialHistory,
    quantity: b.quantity.toFixed(),
    cost: str(b.cost),
    average: b.quantity.gt(0) ? str(div(b.cost, b.quantity)) : null,
    bought: str(b.bought),
    sold: str(b.sold),
    buyQuantity: b.buyQuantity.toFixed(),
    sellQuantity: b.sellQuantity.toFixed(),
    net: str(minus(b.bought, b.sold)),
    historicalBuy: str(div(b.bought, b.buyQuantity)),
    historicalSell: str(div(b.sold, b.sellQuantity)),
    realized: str(b.realized),
    unrealized: str(unrealized),
    unrealizedRatio: !deficit && b.quantity.gt(0) ? ratio(unrealized, b.cost) : null,
    income: str(b.income),
    tax: str(b.tax),
    expenses: str(b.expenses),
    result: str(result),
    historicalCost: str(historicalCost),
    resultRatio: ratio(result, historicalCost),
    breakEven:
      !b.partialHistory && b.quantity.gt(0) ? str(div(minus(b.cost, accrued), b.quantity)) : null,
    marketValue: str(value),
    price: str(p),
  }
}
function receive(b: Book, q: Decimal, c: Money, purchase = false) {
  if (b.quantity.isZero()) b.cycle++
  b.quantity = b.quantity.plus(q)
  b.cost = plus(b.cost, c)
  if (purchase) {
    b.buyQuantity = b.buyQuantity.plus(q)
    b.bought = plus(b.bought, c)
  }
}
function release(b: Book, q: Decimal) {
  const removed = q.gt(b.quantity) ? null : q.eq(b.quantity) ? b.cost : times(b.cost, q.div(b.quantity))
  b.quantity = b.quantity.minus(q)
  b.cost = b.quantity.isZero() ? zero : minus(b.cost, removed)
  return removed
}
function issue(
  e: Event,
  code: string,
  message: string,
  suggestion: string,
  severity: Issue['severity'] = 'high',
  impact: Money = null,
): Issue {
  return {
    assetId: e.assetId,
    accountId: e.accountId,
    code,
    message,
    suggestion,
    severity,
    eventIds: [e.id],
    impact: str(impact),
  }
}
function amount(e: Event) {
  if (e.gross !== undefined) return new D(e.gross)
  if (e.price !== undefined) return new D(e.quantity).abs().mul(e.price)
  if (['DIVIDEND', 'INTEREST', 'TAX', 'FEE'].includes(e.type)) return new D(e.quantity)
  if (
    [
      'BUY',
      'SELL',
      'SWAP',
      'DEPOSIT',
      'WITHDRAWAL',
      'OPENING_BALANCE',
      'OPTION_EXERCISE',
      'STAKING_REWARD',
      'AIRDROP',
    ].includes(e.type)
  )
    return null
  return zero
}
export function report(data: Data, base: Base = 'USD', riskFree = '0', skipPerformance = false): Report {
  const books = new Map<string, Book>()
  function get(asset: string, account: string) {
    const key = JSON.stringify([asset, account])
    let b = books.get(key)
    if (!b) {
      b = book(asset, account)
      books.set(key, b)
    }
    return b
  }
  const issues: Issue[] = [],
    trades: Trade[] = [],
    history: Point[] = []
  const market = new Map<string, Money>(),
    nav = new Map<string, Money>()
  const lastMarketAt = new Map<string, number>()
  const assets = new Map(data.assets.map((a) => [a.id, a]))
  // A identidade da moeda vale em toda a série, inclusive para caixa recebido
  // por liquidação ou conversão, sem criar uma cotação ou evento fictício.
  const nativeCash = new Set(data.assets.filter((a) => settlementCurrency(a) === base).map((a) => a.id))
  const unit = new D(1)
  for (const id of nativeCash) market.set(id, unit)
  const seen = new Map<string, Event>()
  let contributions: Money = zero
  // Base do resultado simples, distinta de aportes líquidos e do TWR.
  let grossInputs: Money = zero
  let incompleteFlows = false
  function apply(e: Event) {
    const b = get(e.assetId, e.accountId)
    const q = new D(e.quantity)
    const fxConversion = e.type === 'FX_CONVERSION'
    const original = fxConversion ? q : amount(e)
    const valueIn = (target: Base) =>
      fxConversion ? conversionAmount(e, target) : convert(original, e.currency, target, e.fx)
    const gross = valueIn(base)
    const nativeFee = e.feeAssetId ? zero : new D(e.fee ?? '0')
    const fee = convert(nativeFee, e.currency, base, e.fx)
    const net = ['SELL', 'SWAP', 'FX_CONVERSION', 'WITHDRAWAL', 'DIVIDEND', 'INTEREST'].includes(e.type)
      ? minus(gross, fee)
      : plus(gross, fee)
    const before = new Map<Book, Money>([[b, b.realized]])
    const released = new Map<Book, Money>()
    const eventGains = new Map<Book, Money>()
    for (const id of [e.toAssetId, e.feeAssetId, e.metadata?.cashAssetId]) {
      if (!id) continue
      const other = get(id, e.accountId)
      before.set(other, other.realized)
    }
    if (e.toAccountId) {
      const destination = get(e.assetId, e.toAccountId)
      before.set(destination, destination.realized)
    }
    if (!assets.has(e.assetId))
      issues.push(issue(e, 'UNKNOWN_ASSET', 'Ativo não identificado', 'Revise o cadastro.'))
    const nativeCurrency = assets.get(e.assetId)?.currency
    if (nativeCurrency && nativeCurrency !== e.currency && ['BUY', 'SELL'].includes(e.type) && !e.fx)
      issues.push(
        issue(
          e,
          'CURRENCY_MISMATCH',
          'Moeda diferente do cadastro e sem câmbio',
          'Confira moeda da nota e cotação histórica.',
          'medium',
        ),
      )
    if (gross === null || fee === null)
      issues.push(
        issue(
          e,
          original === null ? 'MISSING_PRICE' : 'MISSING_FX',
          original === null ? 'Operação sem preço' : 'Câmbio histórico ausente',
          original === null
            ? 'Confira a nota e registre a cotação por reversão e novo lançamento.'
            : 'Use o complemento de PTAX confirmado para referência gerencial; para corrigir a taxa executada, confira a nota e faça o estorno.',
        ),
      )
    const key = JSON.stringify([
      e.accountId,
      e.at,
      e.type,
      e.assetId,
      e.toAssetId,
      q.toFixed(),
      str(original),
      e.currency,
      fxConversion ? e.toQuantity : null,
    ])
    const prev = seen.get(key)
    if (prev && (!e.externalId || !prev.externalId || prev.externalId === e.externalId)) {
      const warning = issue(
        e,
        ['SWAP', 'FX_CONVERSION'].includes(e.type) ? 'DUPLICATE_SWAP' : 'POSSIBLE_DUPLICATE',
        'Possível duplicidade',
        'Compare identificadores e reverta somente após conferir.',
        'medium',
        gross,
      )
      warning.eventIds.unshift(prev.id)
      issues.push(warning)
    }
    seen.set(key, e)
    const cashId = e.metadata?.cashAssetId
    if (e.type === 'DEPOSIT' || e.type === 'OPENING_BALANCE') grossInputs = plus(grossInputs, gross)
    else if ((e.type === 'BUY' && !cashId) || e.type === 'OPTION_EXERCISE')
      grossInputs = plus(grossInputs, net)
    else if (e.type === 'ADJUSTMENT') grossInputs = null
    if (
      !cashId &&
      ([
        'BUY',
        'SELL',
        'DIVIDEND',
        'INTEREST',
        'TAX',
        'FEE',
        'OPENING_BALANCE',
        'OPTION_EXERCISE',
        'ADJUSTMENT',
      ].includes(e.type) ||
        !nativeFee.isZero())
    )
      incompleteFlows = true
    function remove(from: Book, n: Decimal, purpose: 'exit' | 'move' = 'exit') {
      if (n.gt(from.quantity))
        issues.push({
          ...issue(
            e,
            e.type === 'SELL' ? 'OVERSELL' : 'INSUFFICIENT',
            'Saída superior ao estoque',
            'Concilie o saldo inicial e as entradas anteriores.',
          ),
          assetId: from.assetId,
        })
      const cost = release(from, n)
      // O custo de uma transferência ou exercício continua no livro de destino.
      if (purpose === 'exit') from.releasedBasis = plus(from.releasedBasis, cost)
      released.set(from, plus(released.has(from) ? (released.get(from) ?? null) : zero, cost))
      return cost
    }
    function realize(book: Book, gain: Money) {
      book.realized = plus(book.realized, gain)
      eventGains.set(book, plus(eventGains.has(book) ? (eventGains.get(book) ?? null) : zero, gain))
    }
    switch (e.type) {
      case 'BUY':
        receive(b, q, net, true)
        break
      case 'SELL':
      case 'FX_CONVERSION':
      case 'SWAP': {
        const removed = remove(b, q)
        if (!fxConversion) {
          b.sellQuantity = b.sellQuantity.plus(q)
          b.sold = plus(b.sold, net)
        }
        realize(b, minus(net, removed))
        if (e.toAssetId && e.toQuantity && (e.type === 'SWAP' || fxConversion))
          receive(get(e.toAssetId, e.accountId), new D(e.toQuantity), gross, !fxConversion)
        break
      }
      case 'OPTION_EXERCISE': {
        const premium = remove(b, q, 'move')
        if (e.toAssetId && e.toQuantity) {
          const target = get(e.toAssetId, e.accountId)
          receive(target, new D(e.toQuantity), plus(premium, net))
          // The premium already entered turnover when the option was purchased.
          target.bought = plus(target.bought, net)
          target.buyQuantity = target.buyQuantity.plus(e.toQuantity)
        }
        break
      }
      case 'OPTION_EXPIRATION':
        realize(b, minus(zero, remove(b, q)))
        break
      case 'TRANSFER': {
        if (!e.toAccountId || e.toAccountId === e.accountId) {
          issues.push(
            issue(
              e,
              'UNPAIRED',
              'Transferência sem contrapartida',
              'Informe uma conta de destino distinta.',
            ),
          )
          break
        }
        const destination = get(e.assetId, e.toAccountId)
        destination.partialHistory ||= b.partialHistory
        receive(destination, q, remove(b, q, 'move'))
        break
      }
      case 'DEPOSIT':
        contributions = plus(contributions, gross)
        receive(b, q, gross)
        break
      case 'WITHDRAWAL':
        contributions = minus(contributions, gross)
        remove(b, q)
        break
      case 'OPENING_BALANCE':
        b.partialHistory = true
        issues.push(
          issue(
            e,
            'PARTIAL_HISTORY',
            'Saldo inicial sem histórico anterior',
            'O custo é conhecido apenas se informado. Para apurar o equilíbrio histórico, substitua o saldo inicial pelo histórico completo mediante estorno.',
            'low',
          ),
        )
        receive(b, q, gross)
        break
      case 'SPLIT':
      case 'REVERSE_SPLIT':
      case 'CORPORATE_ACTION':
        b.quantity = b.quantity.mul(q)
        b.buyQuantity = b.buyQuantity.mul(q)
        b.sellQuantity = b.sellQuantity.mul(q)
        if (!nativeCash.has(b.assetId)) market.delete(b.assetId)
        nav.delete(b.assetId)
        lastMarketAt.set(b.assetId, Date.parse(e.at))
        break
      case 'STOCK_DIVIDEND':
        receive(b, q, zero)
        break
      case 'STAKING_REWARD':
      case 'AIRDROP':
        receive(b, q, gross)
        b.income = plus(b.income, gross)
        break
      case 'DIVIDEND':
      case 'INTEREST':
        b.income = plus(b.income, gross)
        break
      case 'TAX':
        b.tax = plus(b.tax, gross)
        break
      case 'FEE':
        b.expenses = plus(b.expenses, gross)
        break
      case 'ADJUSTMENT':
        b.releasedBasis = null
        if (q.lt(0)) release(b, q.abs())
        else if (b.quantity.lt(0) && b.quantity.plus(q).eq(0)) {
          b.quantity = zero
          b.cost = zero
        } else {
          const known = e.price !== undefined || e.gross !== undefined
          receive(b, q, known ? gross : null)
          if (!known)
            issues.push(
              issue(e, 'UNKNOWN_BASIS', 'Ajuste sem custo de aquisição', 'Informe o custo documentado.'),
            )
        }
        break
    }
    if (!['BUY', 'SELL', 'SWAP', 'FX_CONVERSION', 'OPTION_EXERCISE'].includes(e.type))
      b.expenses = plus(b.expenses, fee)
    if (cashId && original !== null) {
      const cash = get(cashId, e.accountId)
      const incoming = ['SELL', 'DIVIDEND', 'INTEREST'].includes(e.type)
      const units = (incoming ? original : original.neg()).minus(nativeFee)
      if (units.gt(0)) receive(cash, units, net)
      else if (units.lt(0)) {
        const basis = remove(cash, units.abs())
        const fair = convert(units.abs(), e.currency, base, e.fx)
        realize(cash, minus(fair, basis))
      }
    }
    if (e.feeAssetId && e.fee && new D(e.fee).gt(0)) {
      const payer = get(e.feeAssetId, e.accountId)
      const units = new D(e.fee)
      const fair = inKindFeeValue(e, assets.get(e.feeAssetId), base)
      if (fair === null)
        issues.push(
          issue(
            e,
            'FEE_PRICE',
            'Falta precificar a taxa em ativo',
            'Informe o preço do ativo utilizado na taxa.',
          ),
        )
      realize(payer, minus(fair, remove(payer, units)))
      b.expenses = plus(b.expenses, fair)
    }
    if (e.reportedQuantity !== undefined && !b.quantity.eq(e.reportedQuantity)) {
      const diff = b.quantity.minus(e.reportedQuantity).abs()
      issues.push(
        issue(
          e,
          'BALANCE_MISMATCH',
          'Saldo calculado difere do extrato',
          'Verifique o saldo após a operação e as movimentações anteriores.',
          'high',
          times(diff, e.price || e.gross ? div(gross, q.abs()) : (market.get(e.assetId) ?? null)),
        ),
      )
    }
    if (e.reportedAverage !== undefined && e.currency === base) {
      const avg = div(b.cost, b.quantity)
      const scale = e.reportedAverage.split('.')[1]?.length ?? 0
      if (!avg?.toDecimalPlaces(scale).eq(e.reportedAverage))
        issues.push(
          issue(
            e,
            'AVERAGE_MISMATCH',
            'Preço médio incompatível com o extrato',
            'Confira os custos e o método usado pela corretora.',
            'medium',
            avg ? avg.minus(e.reportedAverage).abs().mul(b.quantity.abs()) : null,
          ),
        )
    }
    for (const [entry, prior] of before) {
      const m = metrics(entry, market.get(entry.assetId) ?? null)
      const primary = entry === b
      trades.push({
        accrued: str(minus(minus(plus(entry.realized, entry.income), entry.expenses), entry.tax)),
        bought: m.bought,
        sold: m.sold,
        at: e.at,
        eventId: e.id,
        accountId: entry.accountId ?? '',
        assetId: entry.assetId,
        cycle: entry.cycle,
        realized: str(minus(entry.realized, prior)),
        ...(eventGains.has(entry) ? { eventRealized: str(eventGains.get(entry) ?? null) } : {}),
        ...(released.has(entry) ? { releasedCost: str(released.get(entry) ?? null) } : {}),
        quantity: m.quantity,
        cost: m.cost,
        average: m.average,
        breakEven: m.breakEven,
        gross: primary ? str(gross) : null,
        net: primary ? str(net) : null,
        usd: primary ? str(valueIn('USD')) : null,
        brl: primary ? str(valueIn('BRL')) : null,
      })
    }
  }
  for (const [i, e] of data.events.entries()) {
    if (i && Date.parse(e.at) < Date.parse(data.events[i - 1].at))
      issues.push(
        issue(
          e,
          'RETROACTIVE',
          'Lançamento retroativo',
          'Confira o extrato. O histórico foi recalculado pela data efetiva.',
          'low',
        ),
      )
  }
  const timeline: (Event | Price)[] = [...data.events, ...data.prices]
  timeline.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  const estimated = new Set<string>()
  for (const [i, item] of timeline.entries()) {
    const fx = displayRate(item, base, data.displayFx)
    if ('type' in item)
      apply(
        withCashUnits(
          fx && !item.fx ? { ...item, fx } : item,
          assets.get(item.assetId),
          item.feeAssetId ? assets.get(item.feeAssetId) : undefined,
        ),
      )
    else if (!nativeCash.has(item.assetId) || item.kind === 'NAV') {
      const table = item.kind === 'NAV' ? nav : market
      table.set(item.assetId, convert(new D(item.price), item.currency, base, fx))
      if (table === market) {
        lastMarketAt.set(item.assetId, Date.parse(item.at))
        if (item.quality === 'ESTIMATED') estimated.add(item.assetId)
        else estimated.delete(item.assetId)
      }
    }
    if (!books.size || Date.parse(timeline[i + 1]?.at) === Date.parse(item.at)) continue
    let value: Money = zero
    for (const b of books.values()) {
      if (!b.quantity.isZero())
        value = b.quantity.lt(0) ? null : plus(value, times(b.quantity, market.get(b.assetId) ?? null))
    }
    history.push({ at: item.at, value: str(value), contributions: str(contributions) })
  }
  // A cotação pública atual marca posições, sem reprecificar operações,
  // séries históricas ou o preço de aquisição.
  const automatic = new Map<string, AutomaticQuote>()
  for (const quote of data.marketQuotes ?? []) {
    if (nativeCash.has(quote.assetId)) continue
    const value = base === 'USD' ? quote.usd : quote.brl
    const at = Date.parse(quote.at)
    if (value === null || at <= (lastMarketAt.get(quote.assetId) ?? -Infinity)) continue
    market.set(quote.assetId, new D(value))
    lastMarketAt.set(quote.assetId, at)
    estimated.delete(quote.assetId)
    automatic.set(quote.assetId, quote)
  }
  const totalsByAsset = new Map<string, Book>()
  const deficits = new Set<string>()
  const byAccount = Array.from(books.values(), (b) => {
    const group = totalsByAsset.get(b.assetId) ?? book(b.assetId)
    add(group, b)
    totalsByAsset.set(b.assetId, group)
    if (b.quantity.lt(0)) {
      deficits.add(b.assetId)
      issues.push({
        code: 'NEGATIVE_BALANCE',
        severity: 'high',
        message: 'Saldo negativo não conciliado',
        suggestion: 'Confira o extrato da corretora antes de lançar um ajuste.',
        assetId: b.assetId,
        accountId: b.accountId,
        eventIds: data.events
          .filter(
            (e) =>
              e.accountId === b.accountId &&
              (e.assetId === b.assetId ||
                e.feeAssetId === b.assetId ||
                e.metadata?.cashAssetId === b.assetId),
          )
          .map((e) => e.id),
        impact: str(times(b.quantity.abs(), market.get(b.assetId) ?? null)),
      })
    }
    return metrics(b, market.get(b.assetId) ?? null)
  })
  const positions = Array.from(totalsByAsset.values(), (b) => {
    const p = market.get(b.assetId) ?? null
    const catalogId = assets.get(b.assetId)?.catalogId
    const hasAutomaticSource =
      catalogId?.startsWith('coingecko:') ||
      catalogId?.startsWith('us:') ||
      (catalogId?.startsWith('b3:') && !catalogId.startsWith('b3:option:'))
    if (!b.quantity.isZero() && automatic.get(b.assetId)?.stale) {
      issues.push({
        code: 'STALE_QUOTE',
        severity: 'low',
        assetId: b.assetId,
        message: 'Cotação automática desatualizada',
        suggestion:
          'O valor usa a última cotação recebida. Confira a data e a fonte em Dados de mercado.',
        eventIds: [],
        impact: null,
      })
    }
    if (!b.quantity.isZero() && (p === null || estimated.has(b.assetId))) {
      const valuation =
        p !== null
          ? {
              message: 'Cotação estimada',
              suggestion: 'Use uma cotação confirmada com fonte e data para avaliar a posição.',
            }
          : settlementCurrency(assets.get(b.assetId))
            ? {
                message: `Falta câmbio para avaliar o caixa em ${base}`,
                suggestion:
                  'Na moeda do saldo, cada unidade vale 1. Para a outra moeda, registre uma referência cambial em Dados de mercado.',
              }
            : market.has(b.assetId)
              ? {
                  message: `Cotação sem câmbio para avaliar em ${base}`,
                  suggestion:
                    'A cotação do ativo já existe. Use a moeda da cotação ou registre-a com câmbio de referência. Não é preciso alterar a negociação.',
                }
              : {
                  message: 'Posição sem cotação de mercado',
                  suggestion: hasAutomaticSource
                    ? 'Aguarde a cotação automática e confira a atualização em Dados de mercado.'
                    : 'Informe o preço de mercado do ativo, com fonte e data, para calcular o valor da posição. O preço da negociação não é alterado.',
                }
      issues.push({
        code: p === null ? 'NO_QUOTE' : 'ESTIMATED',
        severity: 'medium',
        assetId: b.assetId,
        ...valuation,
        eventIds: [],
        impact: null,
      })
    }
    return metrics(b, p, deficits.has(b.assetId))
  })
  const sum = (
    key: 'marketValue' | 'net' | 'realized' | 'unrealized' | 'result' | 'income' | 'expenses' | 'tax',
  ) => str(positions.reduce<Money>((v, p) => plus(v, p[key] === null ? null : new D(p[key])), zero))
  const result = sum('result')
  const unrealized = sum('unrealized')
  const openCost = deficits.size
    ? null
    : Array.from(totalsByAsset.values()).reduce<Money>(
        (cost, b) => (b.quantity.gt(0) ? plus(cost, b.cost) : cost),
        zero,
      )
  const totals = {
    marketValue: deficits.size ? null : sum('marketValue'),
    grossInputs: str(grossInputs),
    resultRatio: deficits.size || result === null ? null : ratio(new D(result), grossInputs),
    openCost: str(openCost),
    unrealizedRatio: unrealized === null ? null : ratio(new D(unrealized), openCost),
    contributions: str(contributions),
    net: sum('net'),
    realized: sum('realized'),
    unrealized,
    result,
    income: sum('income'),
    expenses: sum('expenses'),
    tax: sum('tax'),
  }
  return {
    base,
    version: 'WAC-1.3',
    ...(automatic.size && { appliedMarketQuotes: [...automatic.values()] }),
    positions,
    byAccount,
    issues,
    history,
    trades,
    totals,
    exposures: exposures(data.holdings, positions, byAccount, market, nav, totals.marketValue, issues),
    performance: performance(incompleteFlows || skipPerformance ? [] : history, riskFree),
  }
}
