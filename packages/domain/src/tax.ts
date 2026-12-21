import { D, type Money, minus, plus, str, zero } from './math.ts'
import type {
  TaxAssessment,
  TaxBill,
  TaxField,
  TaxObligation,
  TaxReport,
  TaxRow,
  TaxSettings,
} from './tax-contract.ts'
import { decimal, type Ledger, type Replay, replayTax, unique } from './tax-replay.ts'

const sale = (r: TaxRow) => ['DAY_TRADE', 'SELL', 'SWAP', 'FEE_SALE'].includes(r.type)
const income = (r: TaxRow) => ['DIVIDEND', 'INTEREST', 'INCOME_EXEMPT', 'INCOME_TAXED'].includes(r.type)
const sum = (rows: TaxRow[], field: 'gross' | 'result') =>
  rows.reduce<Money>((v, r) => plus(v, decimal(r[field])), zero)
const positive = (v: Money) => (v === null ? null : D.max(zero, v))
const minimum = (a: Money, b: Money) => (a && b ? D.min(a, b) : null)
const cents = (v: Money) => v?.toDecimalPlaces(2, D.ROUND_HALF_UP) ?? null
const nextDue = (year: number, month: number) => {
  const date = new Date(Date.UTC(year, month + 1, 0))
  const iso = () => date.toISOString().slice(0, 10)
  // Exceções de fim de mês para o intervalo coberto: Paixão de Cristo e
  // encerramento do ano bancário. Não extrapolar para competências futuras.
  while ([0, 6].includes(date.getUTCDay()) || iso() === '2024-03-29' || iso().endsWith('-12-31'))
    date.setUTCDate(date.getUTCDate() - 1)
  return iso()
}
const cryptoCode = (year: number, month: number) => (year === 2026 && month >= 5 ? '1897' : '4600')
type Market = 'common' | 'dayTrade' | 'fii' | 'foreign'
type Carry = { loss: Money; ir: Money }

// O quadro “Aplicação Financeira” da DAA é preenchido por bem. Consolidar
// primeiro os eventos da aplicação evita deslocar seu crédito para outro ativo.
function foreignApplications(replay: Replay, rows: TaxRow[]) {
  const applications = new Map<string, TaxRow[]>()
  for (const row of rows) {
    const key = JSON.stringify([row.assetId, row.accountId])
    const items = applications.get(key) ?? []
    items.push(row)
    applications.set(key, items)
  }
  return [...applications.values()].map((items) => {
    const result = sum(items, 'result')
    const issues = items.flatMap((r) => r.issues)
    let withheld: Money = zero,
      eligible: Money = zero
    for (const r of items) {
      const extra = replay.events.get(r.eventIds[0])
      if (r.type === 'FEE_SALE' && extra?.foreignTax && decimal(extra.foreignTax)?.gt(0)) {
        issues.push('Individualize o imposto da taxa paga em ativo antes de aplicar o crédito.')
        eligible = null
        continue
      }
      if (!decimal(r.result)?.gt(0) && extra?.foreignTax === undefined) continue
      const amount = decimal(extra?.foreignTax)
      withheld = plus(withheld, amount)
      if (!amount || (amount.gt(0) && extra?.creditAllowed === undefined)) {
        issues.push(
          'Informe o imposto pago no exterior em BRL, inclusive zero, e confirme a elegibilidade do crédito.',
        )
        eligible = null
      }
      if (extra?.creditAllowed) eligible = plus(eligible, amount)
    }
    const limit = cents(positive(result)?.mul('0.15') ?? null)
    return {
      first: items[0],
      result,
      withheld,
      eligible,
      credit: minimum(limit, eligible),
      issues: unique(issues),
    }
  })
}

function assessment(
  replay: Replay,
  year: number,
  month: number,
  group: Market,
  rows: TaxRow[],
  carry: Carry,
  ir: Money,
  blockers: string[],
): TaxAssessment {
  const foreign = group === 'foreign'
  const sales = sum(rows.filter(sale), 'gross')
  const result = sum(rows, 'result')
  const issues = [...blockers, ...rows.flatMap((r) => r.issues)]
  if (!carry.loss)
    issues.push('Informe o prejuízo anterior, inclusive zero, ou resolva a competência anterior.')
  if (!result) issues.push('Falta resultado de uma ou mais operações.')
  const offset = minimum(positive(result), carry.loss)
  const base = positive(minus(result, carry.loss))
  carry.loss = positive(minus(carry.loss, result))
  const rate = group === 'common' || foreign ? '0.15' : '0.20'
  const tax = cents(base?.mul(rate) ?? null)
  let withheld = ir,
    available = plus(carry.ir, ir)
  if (foreign) {
    const applications = foreignApplications(replay, rows)
    for (const app of applications) issues.push(...app.issues)
    withheld = applications.reduce<Money>((v, app) => plus(v, app.withheld), zero)
    available = applications.reduce<Money>((v, app) => plus(v, app.credit), zero)
  } else if (!available)
    issues.push(
      'IRRF pendente. Confira as retenções desta competência e das anteriores, inclusive zero.',
    )
  const credit = minimum(tax, available)
  if (!foreign) carry.ir = minus(available, credit)
  const rule = foreign
    ? 'Lei 14.754, arts. 2–4 e 9 · 15% anual sobre resultado líquido após perdas. Crédito por aplicação limitado ao IR brasileiro incremental e ao imposto anual, sem transporte.'
    : (group === 'fii'
        ? 'Lei 8.668, art. 18 · FII 20%'
        : group === 'common'
          ? 'Lei 11.033 · comuns 15%'
          : 'Lei 11.033 · day trade 20%') +
      ' × (resultado − perdas compensáveis); deduz o IRRF da modalidade. Prazo pressupõe liquidação no mês do pregão.'
  return {
    month,
    group,
    sales: str(sales),
    result: str(result),
    offset: str(offset),
    loss: str(carry.loss),
    base: str(base),
    tax: str(tax),
    withheld: str(withheld),
    credit: str(credit),
    due: issues.length ? null : str(minus(tax, credit)),
    code: foreign ? null : '6015',
    deadline: foreign ? null : nextDue(year, month),
    rule,
    issues: unique(issues),
  }
}

function stockExemption(
  rows: TaxRow[],
  replay: Replay,
  month: number,
  blockers: string[],
): TaxAssessment | undefined {
  const stock = rows.filter(
    (r) => r.group === 'common' && sale(r) && replay.kinds.get(r.assetId) === 'STOCK',
  )
  const sales = sum(stock, 'gross'),
    result = sum(stock, 'result')
  if (!sales || !result || sales.gt('20000') || !result.gt(0)) return
  const rule =
    'Lei 11.033, art. 3º, I · ganho líquido em ações à vista, vendas comuns de até R$ 20.000 no mês em todas as corretoras.'
  for (const r of stock) {
    r.group = 'exempt'
    r.rule += ` ${rule}`
  }
  const issues = unique([...blockers, ...stock.flatMap((r) => r.issues)])
  return {
    month,
    group: 'exempt',
    sales: str(sales),
    result: str(result),
    offset: null,
    loss: null,
    base: '0',
    tax: '0',
    withheld: null,
    credit: null,
    due: issues.length ? null : '0',
    code: null,
    deadline: null,
    rule,
    issues,
  }
}
function progressive(value: InstanceType<typeof D>) {
  const above = (limit: string) => D.max(zero, value.minus(limit))
  return value
    .mul('0.15')
    .plus(above('5000000').mul('0.025'))
    .plus(above('10000000').mul('0.025'))
    .plus(above('30000000').mul('0.025'))
}
function cryptoAssessment(
  rows: TaxRow[],
  year: number,
  month: number,
  blockers: string[],
  cumulative: Map<string, Money>,
  worldwideSales: Money,
): TaxAssessment {
  const issues = [...blockers, ...rows.flatMap((r) => r.issues)]
  const sales = sum(rows, 'gross'),
    result = sum(rows, 'result')
  const exempt = worldwideSales?.lte('35000')
  let base: Money = zero,
    tax: Money = zero
  for (const r of rows) {
    const gain = positive(decimal(r.result))
    const prior = cumulative.has(r.assetId) ? (cumulative.get(r.assetId) ?? null) : zero
    const total = plus(prior, gain)
    cumulative.set(r.assetId, total)
    if (!exempt) {
      base = plus(base, gain)
      if (!sales || !gain) tax = null
      else {
        if (!total || (total.gt('5000000') && !prior?.eq(0)))
          issues.push('Confira no GCAP a alienação fracionada e o imposto de períodos anteriores.')
        tax = plus(tax, progressive(gain))
      }
    }
  }
  if (!sales || !worldwideSales) {
    base = null
    tax = null
    issues.push('Valor mensal das alienações pendente.')
  }
  tax = cents(tax)
  const rule = exempt
    ? 'Lei 9.250, art. 22 · alienações no regime nacional até R$ 35.000 no mês, inclusive permutas: ganho isento.'
    : 'Lei 8.981, art. 21 · acima de R$ 35.000 de alienações, ganhos positivos por operação sem abater perdas; 15%, 17,5%, 20% e 22,5% nas faixas de 5, 10 e 30 milhões.'
  return {
    month,
    group: 'crypto',
    sales: str(sales),
    result: str(result),
    offset: null,
    loss: null,
    base: str(base),
    tax: str(tax),
    withheld: null,
    credit: null,
    due: issues.length ? null : str(tax),
    code: cryptoCode(year, month),
    deadline: nextDue(year, month),
    rule: `${rule} Teste do limite: R$ ${str(worldwideSales) ?? 'pendente'} no conjunto Brasil + exterior (RFB, pergunta 653). Ganhos do exterior não integram a base nacional.`,
    issues: unique(issues),
  }
}
function obligation(
  replay: Replay,
  data: Map<string, Ledger['events'][number]>,
  rows: TaxRow[],
  year: number,
  month: number,
  blockers: string[],
): TaxObligation | undefined {
  const crypto = rows.filter(
    (r) =>
      replay.kinds.get(r.assetId) === 'CRYPTO' &&
      !['OPENING_BALANCE', 'ADJUSTMENT', 'FEE', 'TAX', 'FEE_SALE'].includes(r.type),
  )
  if (!crypto.length) return
  const issues = [...blockers]
  const modern = year === 2026 && month >= 7
  const limit = modern ? '35000' : '30000'
  const personal = crypto.filter((r) => {
    const from = replay.accounts.get(r.accountId)?.custody
    const toId = data.get(r.eventIds[0])?.toAccountId
    const to = toId ? replay.accounts.get(toId)?.custody : from
    if (!from || !to) issues.push('Informe a custódia de origem e de destino.')
    return from !== 'BR' || to !== 'BR'
  })
  const volume = sum(personal, 'gross')
  if (!volume) issues.push('Informe o valor em BRL das operações, inclusive transferências próprias.')
  const required = issues.length ? null : (volume?.gt(limit) ?? null)
  if (required)
    issues.push(
      'Confira identificação fiscal, endereço e país das partes ou dados da prestadora, natureza, taxas e códigos do leiaute oficial.',
    )
  const oldDecember = month === 11 && !modern
  if (oldDecember)
    issues.push(
      'Prazo indicativo pelo último dia útil civil; confirme no e-CAC. A agenda não individualiza a IN 1.888.',
    )
  const responsible =
    personal.length === 0
      ? 'Prestadora brasileira'
      : personal.length === crypto.length
        ? 'Titular (exterior ou sem prestadora brasileira)'
        : 'Titular nas operações externas ou diretas; demais pela prestadora brasileira'
  return {
    month,
    regime: modern ? 'DeCripto · IN RFB 2.291/2025' : 'IN RFB 1.888/2019',
    limit,
    volume: str(volume),
    required,
    responsible,
    deadline: oldDecember ? `${year}-12-31` : nextDue(year, month),
    eventIds: crypto.flatMap((r) => r.eventIds),
    issues: unique(issues),
  }
}

function bill(
  year: number,
  month: number,
  code: string,
  items: TaxAssessment[],
  paid: string | undefined,
  carry: Map<string, Money>,
  blockers: string[],
): TaxBill {
  const issues = unique([...blockers, ...items.flatMap((a) => a.issues)])
  const previous = carry.has(code) ? (carry.get(code) ?? null) : zero
  if (!previous) issues.push('Saldo diferido anterior pendente.')
  const tax = items.reduce<Money>((v, a) => plus(v, decimal(a.due)), zero)
  const principal = plus(previous, tax)
  const outstanding = minus(principal, decimal(paid) ?? zero)
  if (outstanding?.lt(0)) issues.push('Pagamento acima do principal; revisar antes de compensar.')
  const deferred = outstanding?.gt(0) && outstanding.lt('10') && principal?.lt('10')
  carry.set(code, !outstanding ? null : deferred ? outstanding : zero)
  return {
    month,
    code,
    deadline: nextDue(year, month),
    tax: str(tax),
    carried: str(previous),
    deferred: issues.length ? null : str(deferred ? outstanding : zero),
    paid: paid ?? null,
    balance: issues.length ? null : str(deferred ? zero : positive(outstanding)),
    issues,
  }
}

function declaration(data: Ledger, replay: Replay, report: TaxReport) {
  const fields: TaxField[] = []
  const assets = new Map(data.assets.map((a) => [a.id, a]))
  const institutions = new Map(data.accounts.map((a) => [a.id, a.broker]))
  for (const p of report.positions) {
    const asset = assets.get(p.assetId),
      kind = replay.kinds.get(p.assetId)
    let code = 'Conferir'
    if (kind === 'CRYPTO') {
      code =
        asset?.catalogId === 'coingecko:bitcoin'
          ? '08/01'
          : asset?.kind === 'Stablecoin'
            ? '08/03'
            : asset?.catalogId === 'coingecko:ethereum'
              ? '08/02'
              : '08 / conferir espécie'
    } else if (kind === 'STOCK' || (kind === 'FOREIGN' && asset?.kind === 'Ação internacional'))
      code = '03/01'
    else if (kind === 'FII') code = '07/03'
    else if (report.year === 2025 && kind === 'BDR') code = '04/04'
    else if (report.year === 2025 && kind === 'ETF') code = '07/06 · conferir entidade de investimento'
    else if (report.year === 2025 && kind === 'FOREIGN' && asset?.kind === 'ETF')
      code = '07/99 · conferir estrutura do fundo'
    const issues = [...p.issues]
    if (report.year === 2026)
      issues.push('Código indicativo: confirme no programa do exercício de 2027.')
    if (kind === 'CRYPTO')
      issues.push('Confira o custo agregado por espécie e o limite de declaração no exercício.')
    if (code.toLowerCase().includes('conferir'))
      issues.push('Confirme grupo e código no programa do exercício.')
    const description = `${asset?.ticker} · ${asset?.name} · ${institutions.get(p.accountId)} · ${replay.accounts.get(p.accountId)?.country ?? 'país pendente'} · ${p.openingQuantity ?? 'abertura pendente'} → ${p.quantity} unidades. Conferir identificação fiscal e comprovantes.`
    for (const [year, value] of [
      [report.year - 1, p.openingCost],
      [report.year, p.cost],
    ] as const)
      fields.push({
        form: 'Bens e Direitos',
        code,
        field: `Situação em 31/12/${year}`,
        description,
        value,
        issues,
      })
  }
  for (const r of report.rows.filter(income)) {
    if (r.group === 'foreign') continue
    const retained = replay.events.get(r.eventIds[0])?.incomeIR
    const description = `${r.date} · ${assets.get(r.assetId)?.ticker} · ${institutions.get(r.accountId)}`
    const issues = [...r.issues]
    if (report.year === 2026 && replay.kinds.get(r.assetId) === 'STOCK')
      issues.push(
        'Confira retenção de dividendos e regras de altas rendas da Lei 15.270/2025 no ajuste anual.',
      )
    fields.push({
      form:
        r.type === 'INCOME_EXEMPT'
          ? 'Rendimentos isentos'
          : r.type === 'INCOME_TAXED'
            ? 'Tributação exclusiva/definitiva'
            : 'Rendimentos a classificar',
      code: 'Conferir informe',
      field: 'Rendimento bruto',
      description,
      value: r.gross,
      issues,
    })
    if (retained !== undefined || r.type === 'INCOME_TAXED')
      fields.push({
        form: 'Retenções sobre rendimentos',
        code: 'Conferir informe',
        field: 'IRRF sobre distribuição',
        description,
        value: retained ?? null,
        issues,
      })
  }
  const foreign = replay.rows.filter((r) => r.group === 'foreign' && (sale(r) || income(r)))
  for (const app of foreignApplications(replay, foreign)) {
    const { assetId, accountId } = app.first
    const description = `${assets.get(assetId)?.ticker} · ${institutions.get(accountId)} · ${replay.accounts.get(accountId)?.country ?? 'país pendente'} · ${report.year}. Conferir data, moeda, câmbio e país de cada operação na memória.`
    const issues = unique([...app.issues, ...report.issues])
    for (const [field, value] of [
      ['Rendimento ou Perda', app.result],
      ['Imposto pago no Exterior (elegível)', app.eligible],
    ] as const) {
      fields.push({
        form: 'Bens e Direitos',
        code: 'Aplicação Financeira',
        field,
        description,
        value: str(value),
        issues,
      })
    }
  }
  for (const a of report.assessments) {
    // O total anual já está no informe: não o repetir como outro bem na DAA.
    if (a.group === 'foreign') continue
    const title = {
      common: 'Operações comuns',
      dayTrade: 'Day trade',
      fii: 'FII e Fiagro',
      exempt: 'Ganhos isentos com ações',
      crypto: 'Ganho de capital em criptoativos',
      foreign: 'Aplicações financeiras no exterior',
      other: 'Conferir',
    }[a.group]
    if (a.group === 'crypto') {
      const gains = report.rows
        .filter(
          (r) =>
            r.group === 'crypto' && sale(r) && r.date.slice(5, 7) === String(a.month).padStart(2, '0'),
        )
        .reduce<Money>((v, r) => plus(v, positive(decimal(r.result))), zero)
      const exempt = a.base === '0' && gains?.gt(0)
      fields.push({
        form: exempt ? 'Rendimentos isentos' : 'Conferência GCAP',
        code: exempt && report.year === 2025 ? '05' : title,
        field: exempt ? 'Ganho isento de pequeno valor' : 'Ganhos positivos a conferir',
        description: `${title} · ${a.month}/${report.year} · ${a.rule}`,
        value: str(gains),
        issues: a.issues,
      })
      continue
    }
    const form = a.group === 'exempt' ? 'Rendimentos isentos' : 'Renda variável'
    const description = `${title} · ${a.month}/${report.year} · ${a.rule}`
    for (const [field, value] of [
      ['Resultado líquido', a.result],
      ['Prejuízo a compensar', a.loss],
      ['Imposto retido ou pago no exterior', a.withheld],
      ['Crédito utilizado', a.credit],
    ] as const) {
      if (field !== 'Resultado líquido' && value === null) continue
      fields.push({
        form,
        code: a.group === 'exempt' && report.year === 2025 ? '20' : title,
        field,
        description,
        value,
        issues: a.issues,
      })
    }
  }
  for (const b of report.bills)
    if (b.paid)
      fields.push({
        form: 'Pagamentos a conferir',
        code: `DARF ${b.code}`,
        field: 'Principal pago',
        description: `Competência ${b.month}/${report.year}`,
        value: b.paid,
        issues: b.issues,
      })
  return fields
}

export function taxReport(data: Ledger, year: number, settings: TaxSettings): TaxReport {
  const report: TaxReport = {
    year,
    version: 'IR-BR-1.0',
    issues: [],
    rows: [],
    positions: [],
    assessments: [],
    bills: [],
    obligations: [],
    declaration: [],
  }
  if (![2024, 2025, 2026].includes(year)) {
    report.issues.push('Ano sem cobertura normativa. Selecione 2024, 2025 ou 2026.')
    return report
  }
  const replay = replayTax(data, year, settings)
  report.rows = replay.rows
  report.positions = replay.positions
  const blockers = unique(replay.duplicates)
  if (!settings.resident) blockers.push('Confirme a residência fiscal no Brasil durante o ano.')
  if (!settings.complete)
    blockers.push('Prévia: confirme cobertura, custos de abertura e histórico anterior.')
  report.issues = [...blockers]
  if (replay.rows.some((r) => r.group === 'other' && r.issues.length))
    report.issues.push('Há operações a classificar; confira os totais antes de declarar.')
  const events = new Map(data.events.map((e) => [e.id, e]))
  const carries: Record<Market, Carry> = {
    common: { loss: decimal(settings.losses.common), ir: zero },
    dayTrade: { loss: decimal(settings.losses.dayTrade), ir: zero },
    fii: { loss: decimal(settings.losses.fii), ir: zero },
    foreign: { loss: year === 2024 ? zero : decimal(settings.losses.foreign), ir: zero },
  }
  const deferred = new Map<string, Money>(),
    cryptoGains = new Map<string, Money>()
  if (settings.deferred?.previous6015) deferred.set('6015', decimal(settings.deferred.previous6015))
  if (settings.deferred?.previous4600) deferred.set('4600', decimal(settings.deferred.previous4600))
  const foreignBlockers = [...blockers]
  const rvBlockers = [...blockers]
  for (let month = 1; month <= 12; month++) {
    const rows = replay.rows.filter((r) => r.date.slice(5, 7) === String(month).padStart(2, '0'))
    const record = settings.months.find((r) => r.month === month)
    const unclassified = rows.filter((r) => r.group === 'other' && (sale(r) || income(r)))
    const cryptoBlockers = [...blockers]
    for (const r of unclassified) {
      const isCrypto = replay.kinds.get(r.assetId) === 'CRYPTO'
      if (sale(r) && !isCrypto)
        rvBlockers.push('Há alienação sem classificação fiscal nesta competência ou em uma anterior.')
      if (sale(r))
        cryptoBlockers.push('Há alienação sem classificação fiscal ou custódia nesta competência.')
      foreignBlockers.push(
        isCrypto
          ? 'Informe a custódia das operações de criptoativos antes de fechar a apuração anual.'
          : 'Há rendimento ou alienação sem classificação fiscal no ano.',
      )
    }
    const exempt = stockExemption(rows, replay, month, unique(rvBlockers))
    if (exempt) report.assessments.push(exempt)
    const rv: TaxAssessment[] = []
    for (const [group, ir] of [
      ['common', record?.commonIR],
      ['dayTrade', record?.dayIR],
      ['fii', record?.fiiIR],
    ] as const) {
      const items = rows.filter((r) => r.group === group && sale(r))
      if (!items.length && !ir) continue
      rv.push(
        assessment(replay, year, month, group, items, carries[group], decimal(ir), unique(rvBlockers)),
      )
    }
    report.assessments.push(...rv)
    if (rv.length || record?.paid6015)
      report.bills.push(bill(year, month, '6015', rv, record?.paid6015, deferred, unique(rvBlockers)))
    const crypto = rows.filter((r) => r.group === 'crypto' && sale(r))
    const worldwideSales = sum(
      rows.filter((r) => sale(r) && replay.kinds.get(r.assetId) === 'CRYPTO'),
      'gross',
    )
    const cg = crypto.length
      ? [cryptoAssessment(crypto, year, month, unique(cryptoBlockers), cryptoGains, worldwideSales)]
      : []
    report.assessments.push(...cg)
    if (cg.length || record?.paidCrypto)
      report.bills.push(
        bill(
          year,
          month,
          cryptoCode(year, month),
          cg,
          record?.paidCrypto,
          deferred,
          unique(cryptoBlockers),
        ),
      )
    const info = obligation(replay, events, rows, year, month, blockers)
    if (info) report.obligations.push(info)
  }
  const foreign = replay.rows.filter((r) => r.group === 'foreign' && (sale(r) || income(r)))
  if (foreign.length)
    report.assessments.push(
      assessment(replay, year, 12, 'foreign', foreign, carries.foreign, null, unique(foreignBlockers)),
    )
  for (const [code, value] of deferred) {
    if (value?.gt(0))
      report.issues.push(
        `Principal inferior ao mínimo: R$ ${value.toFixed(2)} a transportar no código ${code}. Não misture códigos; confira no Sicalc.`,
      )
  }
  report.declaration = declaration(data, replay, report)
  return report
}
