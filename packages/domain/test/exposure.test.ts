import { describe, expect, it } from 'vitest'
import { report } from '../src/index.ts'
import type { EventInput, Holding } from '../src/types.ts'
import { amount, date, exposure, ledger, operation as op, position } from './fixtures.ts'
import { ibitTrades, ibitExpected as ref } from './ibit.ts'

const holding: Holding = {
  fundId: 'ibit',
  underlyingId: 'btc',
  at: date(1),
  source: 'test',
  mode: 'UNITS',
  value: '0.00056575',
}
const coinbase = op('OPENING_BALANCE', '1.11667056', '45961.1024')
const binance = op('ADJUSTMENT', '-0.11162677', undefined, {
  accountId: 'bin',
  note: 'Divergência documentada no extrato de teste',
})
const correction = op('ADJUSTMENT', '0.11162677', undefined, {
  accountId: 'bin',
  note: 'Saldo zero confirmado no caso de teste',
})
function portfolio(...extra: EventInput[]) {
  const data = ledger([
    ...ibitTrades.map(([type, qty, price]) => op(type, qty, price, { assetId: 'ibit' })),
    ...extra,
  ])
  data.holdings.push(holding)
  return data
}

describe('Reconciliação de referência — Bitcoin e IBIT', () => {
  it('reproduz todas as grandezas da posição e a memória financeira do ETF', () => {
    const r = report(portfolio())
    const ibit = position(r, 'ibit')
    expect(ibit).toMatchObject({
      buyQuantity: ref.bought,
      sellQuantity: ref.sold,
      bought: ref.purchases,
      sold: ref.sales,
      quantity: ref.quantity,
      cost: ref.cost,
      net: ref.net,
      realized: ref.realized,
    })
    amount(ibit.historicalBuy, ref.historicBuy)
    amount(ibit.historicalSell, ref.historicSell)
    amount(ibit.average, ref.average)
    amount(ibit.breakEven, ref.breakEven)
    const btc = exposure(r)
    expect(btc).toMatchObject({ quantity: ref.btc, cost: ref.cost, realized: ref.realized })
    amount(btc.average, ref.averageBtc)
    amount(btc.breakEven, ref.breakEvenBtc)
  })

  it('mostra o saldo registrado sem neutralizar Binance com Coinbase nem validar uma posição vendida', () => {
    const r = report(portfolio(coinbase, binance))
    expect(position(r, 'btc', 'cb')).toMatchObject({
      quantity: '1.11667056',
      cost: '51323.409955225344',
    })
    expect(position(r, 'btc', 'bin')).toMatchObject({
      quantity: '-0.11162677',
      cost: null,
      breakEven: null,
    })
    expect(position(r)).toMatchObject({ quantity: ref.registeredDirect, breakEven: null })
    expect(r.issues.some((i) => i.accountId === 'bin' && i.severity === 'high')).toBe(true)
    expect(exposure(r)).toMatchObject({
      quantity: ref.registeredTotal,
      positiveQuantity: ref.reconciledTotal,
      breakEven: null,
    })
  })

  it('somente um ajuste explícito leva o saldo a zero e preserva a divergência no replay anterior', () => {
    const data = portfolio(coinbase, binance, correction)
    const r = report(data)
    expect(position(r, 'btc', 'bin').quantity).toBe('0')
    expect(position(r).quantity).toBe('1.11667056')
    const btc = exposure(r)
    expect(btc.quantity).toBe(ref.reconciledTotal)
    expect(btc.cost).toBe(ref.reconciledCost)
    expect(btc.breakEven).toBeNull()
    amount(btc.average, ref.reconciledAverage)
    expect(exposure(report({ ...data, events: data.events.slice(0, -1) })).quantity).toBe(
      ref.registeredTotal,
    )
  })

  it('venda acima do saldo invalida o resultado e conserva a quantidade negativa', () => {
    const r = report(ledger([op('BUY', '1', '30'), op('SELL', '2', '20')], { btc: '25' }))
    expect(position(r)).toMatchObject({ quantity: '-1', realized: null, cost: null, breakEven: null })
    expect(r.issues.some((i) => i.severity === 'high' && i.eventIds.includes('event-1'))).toBe(true)
    expect(r.totals.result).toBeNull()
  })
})

describe('Exposição econômica', () => {
  it('usa a relação mais recente por data, não a última linha inserida', () => {
    const data = portfolio(coinbase)
    data.holdings.unshift({ ...holding, at: date(10), value: '0.0005' })
    const r = report(data)
    expect(exposure(r).quantity).toBe('3.01667056')
    expect(position(r, 'ibit').cost).toBe(ref.cost)
    expect(exposure(report({ ...data, holdings: [holding] })).quantity).toBe(ref.reconciledTotal)
  })

  it('fundo de fundos: percorre a composição sem somar novamente o intermediário', () => {
    const data = ledger(
      [
        op('BUY', '2', '100', { assetId: 'fund' }),
        op('BUY', '3', '10', { assetId: 'ibit' }),
        op('BUY', '1', '1000'),
      ],
      { fund: '100', ibit: '10', btc: '1000' },
    )
    data.holdings = [
      { ...holding, value: '0.01' },
      { ...holding, fundId: 'fund', underlyingId: 'ibit', value: '10' },
    ]
    const r = report(data)
    expect(exposure(r)).toMatchObject({ quantity: '1.23', cost: '1230', underlyingValue: '1230' })
    expect(r.totals.marketValue).toBe('1230')
  })

  it('distingue NAV, preço negociado e valor do ativo subjacente', () => {
    const data = ledger([op('BUY', '2', '50', { assetId: 'ibit' })], { ibit: '52', btc: '100' })
    data.holdings = [{ ...holding, value: '0.5' }]
    data.prices.push({ ...data.prices[0], at: date(26), price: '51', kind: 'NAV' })
    const r = report(data)
    expect(position(r, 'ibit').marketValue).toBe('104')
    expect(exposure(r)).toMatchObject({ marketValue: '104', nav: '102', underlyingValue: '100' })
  })

  it('fundos por peso convertem valor alocado em quantidade equivalente', () => {
    const data = ledger([op('BUY', '10', '25', { assetId: 'fund' })], { fund: '30', btc: '100' })
    data.holdings = [{ ...holding, fundId: 'fund', mode: 'WEIGHT', value: '0.25' }]
    expect(exposure(report(data)).quantity).toBe('0.75')
  })
})

describe('Atribuição por peso, derivativos e qualidade das composições', () => {
  it('rateia custo, resultado e exposição conforme o peso; NAV e cotação permanecem conceitos distintos', () => {
    const data = ledger(
      [op('BUY', '10', '20', { assetId: 'fund' }), op('SELL', '2', '30', { assetId: 'fund' })],
      { fund: '30', btc: '100', sol: '25' },
    )
    data.prices.push({ ...data.prices[0], at: date(26), price: '32', kind: 'NAV' })
    data.holdings = [
      { ...holding, fundId: 'fund', mode: 'WEIGHT', value: '0.25' },
      { ...holding, fundId: 'fund', underlyingId: 'sol', mode: 'WEIGHT', value: '0.75' },
    ]
    const r = report(data)
    // ETF: custo 160, receita líquida 60, ganho 20. BTC recebe 25%; SOL, 75%.
    expect(exposure(r)).toMatchObject({
      quantity: '0.64',
      cost: '40',
      realized: '5',
      marketValue: '60',
      nav: '64',
      underlyingValue: '64',
      breakEven: '54.6875',
    })
    expect(exposure(r, 'sol')).toMatchObject({
      quantity: '7.68',
      cost: '120',
      realized: '15',
      marketValue: '180',
      nav: '192',
      underlyingValue: '192',
    })
    expect(r.totals.marketValue).toBe('240')
  })
  it('mantém exposição consolidada a partir de caminhos distintos até o mesmo subjacente', () => {
    const data = ledger([op('BUY', '10', '100', { assetId: 'fund' })], {
      fund: '100',
      ibit: '50',
      btc: '200',
    })
    data.holdings = [
      { ...holding, fundId: 'fund', mode: 'WEIGHT', value: '0.2' },
      { ...holding, fundId: 'fund', underlyingId: 'ibit', mode: 'WEIGHT', value: '0.8' },
      { ...holding, value: '0.25' },
    ]
    const r = report(data)
    expect(exposure(r)).toMatchObject({ quantity: '5', cost: '1000', weight: '1' })
    expect(exposure(r).components).toHaveLength(1)
    expect(r.totals.marketValue).toBe('1000')
  })
  it('preserva memória de instrumento encerrado quando existe exposição direta restante', () => {
    const data = ledger(
      [
        op('BUY', '1', '100'),
        op('BUY', '1', '10', { assetId: 'ibit' }),
        op('SELL', '1', '15', { assetId: 'ibit' }),
      ],
      { btc: '110' },
    )
    data.holdings = [holding]
    expect(exposure(report(data))).toMatchObject({
      quantity: '1',
      cost: '100',
      realized: '5',
      average: '100',
      breakEven: '95',
    })
  })
  it('combina delta assinado e exposição direta sem mudar o estoque sob custódia', () => {
    const data = ledger([op('BUY', '3', '100'), op('BUY', '2', '5', { assetId: 'fund' })], {
      btc: '100',
      fund: '5',
    })
    data.assets = data.assets.map((a) => (a.id === 'fund' ? { ...a, kind: 'OPTION' } : a))
    data.holdings = [{ ...holding, fundId: 'fund', mode: 'DELTA', value: '-0.4' }]
    const r = report(data)
    expect(position(r).quantity).toBe('3')
    expect(exposure(r)).toMatchObject({ quantity: '2.2', underlyingValue: '220' })
    expect(r.totals.marketValue).toBe('310')
  })
  it('detecta ciclo de fundos e não infla a carteira', () => {
    const data = portfolio()
    data.holdings.push({ ...holding, fundId: 'btc', underlyingId: 'ibit' })
    const r = report(data)
    expect(r.issues.some((i) => i.code === 'EXPOSURE' && i.severity === 'high')).toBe(true)
    expect(r.exposures.some((x) => x.assetId === 'btc')).toBe(false)
  })
  it('peso que excede 100% não gera exposição enganosa', () => {
    const data = portfolio()
    data.holdings = [
      { ...holding, mode: 'WEIGHT', value: '0.51' },
      { ...holding, underlyingId: 'sol', mode: 'WEIGHT', value: '0.5' },
    ]
    const r = report(data)
    expect(r.issues.some((i) => i.code === 'EXPOSURE')).toBe(true)
    expect(r.exposures.some((x) => x.assetId === 'btc')).toBe(false)
  })
  it('sem cotação do subjacente o peso não é quantidade', () => {
    const data = portfolio()
    data.holdings = [{ ...holding, mode: 'WEIGHT', value: '0.5' }]
    const r = report(data)
    expect(r.issues.some((i) => i.code === 'EXPOSURE')).toBe(true)
    expect(r.exposures.some((x) => x.assetId === 'btc')).toBe(false)
  })
})
