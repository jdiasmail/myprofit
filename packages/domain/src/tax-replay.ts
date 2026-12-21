import { withCashUnits } from './exchange-values.ts'
import { D, type Money, minus, plus, str, times, zero } from './math.ts'
import type { TaxGroup, TaxKind, TaxPosition, TaxRow, TaxSettings } from './tax-contract.ts'
import type { Asset, Data, Event, PtaxReference } from './types.ts'

export type Ledger = Pick<Data, 'assets' | 'accounts' | 'events'>
type Amount = InstanceType<typeof D>
type Supplement = TaxSettings['events'][number]
const dateBR = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' })
const dateOf = (event: Event) => dateBR.format(new Date(event.at))
export const decimal = (s?: string | null): Money => (s == null ? null : new D(s))
export const unique = (issues: string[]) => [...new Set(issues)]

function catalogKind(asset: Asset): TaxKind {
  if (['Criptomoeda', 'Stablecoin', 'CRYPTO'].includes(asset.kind)) return 'CRYPTO'
  if (asset.catalogId?.startsWith('b3:')) {
    if (asset.kind === 'Ação brasileira') return 'STOCK'
    if (asset.kind === 'BDR' || asset.kind === 'FII') return asset.kind
  }
  if (asset.catalogId?.startsWith('us:') && ['ETF', 'ADR', 'Ação internacional'].includes(asset.kind))
    return 'FOREIGN'
  return 'OTHER'
}

// A taxa gerencial pode ser de outro dia, ser manual ou usar o lado de compra.
function reference(e: Event, date: string, extra?: Supplement) {
  if (e.currency === 'BRL') return { rate: new D(1), source: e.source }
  if (extra?.fx) return { rate: new D(extra.fx), source: `Fechamento venda informado · ${date}` }
  if (e.metadata?.fxReference) {
    try {
      const ref: PtaxReference = JSON.parse(e.metadata.fxReference)
      if (
        ref.source === 'BCB/PTAX' &&
        ref.quality === 'CONFIRMED' &&
        ref.bulletin === 'Fechamento' &&
        ref.effectiveDate === date &&
        /^\d{1,8}(\.\d{1,16})?$/.test(ref.sell) &&
        new D(ref.sell).gt(0)
      )
        return { rate: new D(ref.sell), source: `BCB/PTAX venda · ${date}` }
    } catch {
      /* Metadado não validado não é evidência cambial. */
    }
  }
  return { rate: null, source: 'Câmbio fiscal pendente' }
}

type Entry = ReturnType<typeof entry>
function entry(e: Event, extra?: Supplement) {
  const date = dateOf(e),
    q = new D(e.quantity)
  const { rate, source } = reference(e, date, extra)
  const original = e.gross
    ? new D(e.gross)
    : e.price
      ? q.abs().mul(e.price)
      : ['DIVIDEND', 'INTEREST', 'FEE', 'TAX'].includes(e.type)
        ? q
        : null
  const gross = extra?.brl ? new D(extra.brl) : times(original, rate)
  const fee = new D(e.fee ?? '0')
  const feeOriginal = fee.isZero() ? zero : e.feeAssetId ? times(fee, decimal(e.feePrice)) : fee
  const fees = fee.isZero() ? zero : times(feeOriginal, rate)
  return {
    e,
    date,
    q,
    original,
    gross,
    fees,
    feeOriginal,
    fx: e.currency === 'USD' ? str(rate) : null,
    source: extra?.brl ? 'Valor em BRL informado' : source,
    extra,
    remaining: q,
  }
}

type Book = { assetId: string; accountId: string; quantity: Amount; pool: Pool }
type Pool = { quantity: Amount; cost: Money }
function allocated(pool: Pool, q: Amount) {
  if (q.isZero()) return zero
  if (q.lt(0) || pool.quantity.lt(q) || !pool.cost) return null
  return pool.quantity.eq(q) ? pool.cost : pool.cost.mul(q).div(pool.quantity)
}
function receive(book: Book, q: Amount, cost: Money) {
  book.quantity = book.quantity.plus(q)
  book.pool.quantity = book.pool.quantity.plus(q)
  book.pool.cost = plus(book.pool.cost, cost)
}
function release(book: Book, q: Amount) {
  const cost = book.quantity.lt(q) ? null : allocated(book.pool, q)
  book.quantity = book.quantity.minus(q)
  book.pool.quantity = book.pool.quantity.minus(q)
  book.pool.cost = book.pool.quantity.isZero() ? zero : minus(book.pool.cost, cost)
  return cost
}
const part = (v: Money, q: Amount, total: Amount) => (q.eq(total) ? v : (v?.mul(q).div(total) ?? null))

// Pareamento pela ordem das execuções, inclusive venda antes da compra. Não
// consome o estoque posicional; só o excedente vai para o custo médio.
function matchDays(entries: Entry[], kind: Map<string, TaxKind>, brokers: Map<string, string>) {
  const groups = new Map<string, { buys: Entry[]; sells: Entry[] }>()
  const matches = new Map<Entry, { buy: Entry; q: Amount }[]>()
  for (const item of entries) {
    const { e, date } = item
    if (
      (e.type !== 'BUY' && e.type !== 'SELL') ||
      !['STOCK', 'ETF', 'BDR', 'FII'].includes(kind.get(e.assetId) ?? '')
    )
      continue
    const key = JSON.stringify([
      date,
      e.assetId,
      brokers.get(e.accountId)?.trim().toLowerCase() || e.accountId,
    ])
    const group = groups.get(key) ?? { buys: [], sells: [] }
    if (e.type === 'BUY') group.buys.push(item)
    else group.sells.push(item)
    groups.set(key, group)
  }
  for (const { buys, sells } of groups.values()) {
    let i = 0
    for (const sell of sells) {
      while (i < buys.length && sell.remaining.gt(0)) {
        const buy = buys[i],
          q = D.min(sell.remaining, buy.remaining)
        buy.remaining = buy.remaining.minus(q)
        sell.remaining = sell.remaining.minus(q)
        if (buy.remaining.isZero()) i++
        const legs = matches.get(sell) ?? []
        legs.push({ buy, q })
        matches.set(sell, legs)
      }
    }
  }
  return matches
}

export function replayTax(data: Ledger, year: number, settings: TaxSettings) {
  const assets = new Map(data.assets.map((a) => [a.id, a]))
  const kinds = new Map(data.assets.map((a) => [a.id, catalogKind(a)]))
  for (const a of settings.assets) kinds.set(a.assetId, a.kind)
  const accounts = new Map(settings.accounts.map((a) => [a.accountId, a]))
  const events = new Map(settings.events.map((e) => [e.eventId, e]))
  const brokers = new Map(data.accounts.map((a) => [a.id, a.broker]))
  const groupOf = (assetId: string, accountId: string): TaxGroup => {
    const kind = kinds.get(assetId)
    if (kind === 'CRYPTO') {
      const custody = accounts.get(accountId)?.custody
      return !custody ? 'other' : custody === 'FOREIGN' ? 'foreign' : 'crypto'
    }
    if (kind === 'FII') return 'fii'
    if (kind === 'FOREIGN') return 'foreign'
    if (kind === 'STOCK' || kind === 'BDR' || kind === 'ETF') return 'common'
    return 'other'
  }
  const books = new Map<string, Book>(),
    pools = new Map<string, Pool>()
  const key = (assetId: string, accountId: string) => JSON.stringify([assetId, accountId])
  const book = (assetId: string, accountId: string) => {
    const id = key(assetId, accountId)
    let b = books.get(id)
    if (!b) {
      // A mesma espécie é consolidada no regime, sem misturar cripto sujeita à DAA e GCAP.
      const pk = key(assetId, groupOf(assetId, accountId))
      const pool = pools.get(pk) ?? { quantity: zero, cost: zero }
      pools.set(pk, pool)
      b = { assetId, accountId, quantity: zero, pool }
      books.set(id, b)
    }
    return b
  }
  const opening = new Map<string, { quantity: Amount; cost: Money }>()
  function startYear() {
    for (const [id, b] of books)
      opening.set(id, { quantity: b.quantity, cost: allocated(b.pool, b.quantity) })
    for (const o of settings.openings) {
      book(o.assetId, o.accountId)
      opening.set(key(o.assetId, o.accountId), { quantity: new D(o.quantity), cost: new D(o.cost) })
    }
    for (const p of pools.values()) {
      p.quantity = zero
      p.cost = zero
    }
    for (const [id, b] of books) {
      b.quantity = zero
      const o = opening.get(id)
      if (o) receive(b, o.quantity, o.cost)
    }
  }
  const seen = new Set<string>()
  const duplicates: string[] = []
  const entries = data.events
    .filter((e) => {
      if (seen.has(e.id)) {
        duplicates.push('Identificador de evento duplicado; reconcilie a origem.')
        return false
      }
      seen.add(e.id)
      return dateOf(e) < `${year + 1}-01-01`
    })
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .map((e) =>
      entry(
        withCashUnits(e, assets.get(e.assetId), e.feeAssetId ? assets.get(e.feeAssetId) : undefined),
        events.get(e.id),
      ),
    )
  const matches = matchDays(entries, kinds, brokers)
  const rows: TaxRow[] = []
  let started = false
  for (const item of entries) {
    const { e, date, q, remaining, fx, source, extra } = item
    if (!started && date >= `${year}-01-01`) {
      startYear()
      started = true
    }
    const { assetId, accountId, type } = e
    const b = book(assetId, accountId),
      group = groupOf(assetId, accountId)
    const currency = e.currency
    const isCash = (id: string) =>
      ['Caixa', 'Moeda fiduciária', 'CASH', 'FIAT'].includes(assets.get(id)?.kind ?? '')
    function emit(
      t: string,
      amount: Amount,
      original: Money,
      gross: Money,
      cost: Money,
      fees: Money,
      result: Money,
      rule: string,
      issues: string[] = [],
      id = assetId,
      g = group,
      eventIds = [e.id],
    ) {
      if (!started) return
      if (g === 'other' && !isCash(id))
        issues.push(
          kinds.get(id) === 'CRYPTO'
            ? 'Informe a custódia da conta.'
            : 'Revise a classificação fiscal do ativo.',
        )
      if (
        gross === null &&
        !['TRANSFER', 'SPLIT', 'REVERSE_SPLIT', 'WITHDRAWAL', 'FX_CONVERSION'].includes(t)
      )
        issues.push(
          currency === 'USD' && !fx
            ? 'Falta fechamento de venda na data ou valor fiscal em BRL.'
            : 'Falta valor bruto histórico em BRL.',
        )
      if (fees === null) issues.push('Falta valor histórico da taxa em BRL.')
      rows.push({
        eventIds,
        date,
        accountId,
        assetId: id,
        group: g,
        type: t,
        quantity: amount.toFixed(),
        currency,
        original: str(original),
        fx,
        source,
        gross: str(gross),
        cost: str(cost),
        fees: str(fees),
        result: str(result),
        rule,
        issues: unique(issues),
      })
    }
    for (const { buy, q: n } of matches.get(item) ?? []) {
      const cost = part(buy.gross, n, buy.q),
        gross = part(item.gross, n, q)
      const fees = plus(part(buy.fees, n, buy.q), part(item.fees, n, q))
      if (buy.e.accountId !== accountId) {
        const dest = book(assetId, buy.e.accountId)
        dest.quantity = dest.quantity.plus(n)
        b.quantity = b.quantity.minus(n)
      }
      emit(
        'DAY_TRADE',
        n,
        part(item.original, n, q),
        gross,
        cost,
        fees,
        minus(minus(gross, cost), fees),
        'IN 1.585, art. 65 · 1ª compra × 1ª venda, mesma intermediária e dia; venda − compra − taxas proporcionais.',
        cost === null ? ['Falta valor da compra pareada.'] : [],
        assetId,
        group === 'fii' ? 'fii' : 'dayTrade',
        [buy.e.id, e.id],
      )
    }
    const original = part(item.original, remaining, q),
      gross = part(item.gross, remaining, q),
      fees = part(item.fees, remaining, q)
    const emitMain = (
      cost: Money,
      result: Money,
      rule: string,
      issues: string[] = [],
      t: string = type,
    ) => emit(t, remaining, original, gross, cost, fees, result, rule, issues)
    const issues: string[] = []
    if (!remaining.isZero())
      switch (type) {
        case 'OPENING_BALANCE':
        case 'BUY':
        case 'DEPOSIT': {
          const contribution = type !== 'BUY'
          const cost = contribution ? gross : group === 'foreign' ? gross : plus(gross, fees)
          if (contribution && !isCash(assetId) && !extra?.brl)
            issues.push('Confirme a origem e o custo fiscal em BRL; entrada não é compra.')
          receive(b, remaining, issues.length ? null : cost)
          emitMain(
            issues.length ? null : cost,
            null,
            contribution
              ? 'Entrada patrimonial sem alienação.'
              : 'Custo médio por espécie no regime · bruto' +
                  (group === 'foreign' ? ' sem deduções.' : ' + despesas.'),
            issues,
          )
          break
        }
        case 'SELL':
        case 'SWAP': {
          const cost = release(b, remaining)
          if (cost === null)
            issues.push(
              'Saldo insuficiente ou custo de aquisição pendente. Revise a abertura e as entradas.',
            )
          if (type === 'SWAP' && e.toAssetId && e.toQuantity)
            receive(book(e.toAssetId, accountId), new D(e.toQuantity), gross)
          const foreign = group === 'foreign'
          emitMain(
            cost,
            minus(foreign ? gross : minus(gross, fees), cost),
            (type === 'SWAP' ? 'Permuta: valor justo também é o custo da entrada. ' : '') +
              (foreign
                ? 'Lei 14.754 · bruto em BRL − custo histórico, inclusive variação cambial.'
                : 'Venda − custo médio proporcional − despesas.'),
            issues,
          )
          break
        }
        case 'TRANSFER': {
          const cost = release(b, q)
          if (e.toAccountId) receive(book(assetId, e.toAccountId), q, cost)
          if (cost === null) issues.push('Revise o saldo de origem e o custo transferido.')
          emitMain(cost, null, 'Entre contas próprias: preserva o custo, sem ganho.', issues)
          break
        }
        case 'INTEREST':
        case 'DIVIDEND': {
          if (group === 'fii' && extra?.nature === 'AMORTIZATION') {
            const next = minus(b.pool.cost, gross)
            if (!next || next.lt(0) || !b.quantity.gt(0))
              issues.push('Revise a amortização e eventual excedente sobre o custo.')
            b.pool.cost = issues.length ? null : next
            emitMain(
              gross,
              null,
              'Amortização declarada: reduz a base sem reduzir cotas; conferir o informe.',
              issues,
              'AMORTIZATION',
            )
          } else if (group === 'foreign') {
            emitMain(null, gross, 'Lei 14.754 · rendimento bruto em BRL pelo regime de caixa.')
          } else {
            if (extra?.nature === 'TAXABLE' && extra.incomeIR === undefined)
              issues.push('Informe o IRRF da distribuição conforme comprovante, inclusive zero.')
            if (!extra?.nature || extra.nature === 'AMORTIZATION')
              issues.push('Confira no informe a natureza e eventual retenção do rendimento.')
            emitMain(
              null,
              gross,
              extra?.nature === 'EXEMPT'
                ? 'Isento conforme informe confirmado; verificar requisitos da Lei 11.033.'
                : extra?.nature === 'TAXABLE'
                  ? 'Tributado conforme informe; conferir IR na fonte, fora do DARF de vendas.'
                  : 'Rendimento separado das alienações.',
              issues,
              extra?.nature === 'EXEMPT'
                ? 'INCOME_EXEMPT'
                : extra?.nature === 'TAXABLE'
                  ? 'INCOME_TAXED'
                  : type,
            )
          }
          break
        }
        case 'SPLIT':
        case 'REVERSE_SPLIT': {
          const units = b.quantity.mul(q).minus(b.quantity)
          receive(b, units, zero)
          emitMain(null, null, 'Fator sobre o saldo da conta; preservado o custo total.')
          break
        }
        case 'WITHDRAWAL':
          emitMain(
            release(b, q),
            null,
            'Retirada sem presumir venda.',
            isCash(assetId) ? [] : ['Verifique destino e titularidade da retirada.'],
          )
          break
        case 'FEE':
        case 'TAX':
          emitMain(null, null, 'Conferência documental; não descontado automaticamente da apuração.', [
            'Concilie com as despesas ou os tributos informados para evitar duplicidade.',
          ])
          break
        case 'FX_CONVERSION':
          release(b, q)
          if (e.toAssetId && e.toQuantity)
            receive(book(e.toAssetId, accountId), new D(e.toQuantity), null)
          emitMain(null, null, 'Conversão de caixa não é permuta de criptoativos.', [
            'Confira se o depósito é remunerado e revise seu saldo anual.',
          ])
          break
        default:
          if (type === 'OPTION_EXPIRATION' || type === 'OPTION_EXERCISE') release(b, q)
          else if (type === 'CORPORATE_ACTION') receive(b, b.quantity.mul(q).minus(b.quantity), null)
          else receive(b, q, null)
          if (e.toAssetId && e.toQuantity)
            receive(book(e.toAssetId, accountId), new D(e.toQuantity), null)
          emitMain(null, null, 'Evento fora do cálculo automático.', [
            'Confira natureza, custo e tributação com a documentação.',
          ])
      }
    const cash = e.metadata?.cashAssetId
    if (cash) {
      const cashBook = book(cash, accountId)
      const sign = ['BUY', 'FEE', 'TAX'].includes(type) ? '-1' : '1'
      const native = minus(times(item.original, new D(sign)), e.feeAssetId ? zero : new D(e.fee ?? '0'))
      if (native?.lt(0)) release(cashBook, native.abs())
      else if (native) receive(cashBook, native, e.currency === 'BRL' ? native : null)
      else cashBook.pool.cost = null
    }
    if (e.feeAssetId && e.fee && new D(e.fee).gt(0)) {
      const n = new D(e.fee),
        payer = book(e.feeAssetId, accountId)
      const cost = release(payer, n)
      if (!isCash(e.feeAssetId)) {
        emit(
          'FEE_SALE',
          n,
          item.feeOriginal,
          item.fees,
          cost,
          zero,
          minus(item.fees, cost),
          'Pagamento em ativo: valor justo − custo da unidade entregue. Despesa computada apenas na operação principal.',
          cost === null ? ['Revise o custo da taxa em espécie.'] : [],
          e.feeAssetId,
          groupOf(e.feeAssetId, accountId),
        )
      }
    }
  }
  if (!started) startYear()
  const positions: TaxPosition[] = []
  for (const [id, b] of books) {
    const { accountId, assetId, quantity } = b
    const prior = opening.get(id) ?? { quantity: zero, cost: zero }
    if (quantity.isZero() && prior.quantity.isZero()) continue
    const cost = allocated(b.pool, quantity)
    const issues: string[] = []
    if (!settings.complete) issues.push('Confirme a cobertura do histórico e os saldos iniciais.')
    if (!accounts.has(accountId)) issues.push('Informe país e custódia da conta.')
    if (cost === null || prior.cost === null) issues.push('Saldo negativo ou custo fiscal incompleto.')
    if (groupOf(assetId, accountId) === 'other')
      issues.push('Confira manualmente o enquadramento e o saldo declaratório.')
    const unknownOpening = !settings.complete && !opening.has(id)
    positions.push({
      assetId,
      accountId,
      openingQuantity: unknownOpening ? null : prior.quantity.toFixed(),
      openingCost: unknownOpening ? null : str(prior.cost),
      quantity: quantity.toFixed(),
      cost: str(cost),
      issues,
    })
  }
  return { rows, positions, kinds, accounts, events, duplicates }
}

export type Replay = ReturnType<typeof replayTax>
