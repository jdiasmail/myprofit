import { describe, expect, it } from 'vitest'
import { report } from '../src/index.ts'
import type { EventInput } from '../src/types.ts'
import { amount, date, ledger, operation as op, position } from './fixtures.ts'

const end = '2026-01-01T12:00:00.000Z'
const linked = { metadata: { cashAssetId: 'usd' } }
function cashLedger(events: EventInput[]) {
  const d = ledger(events)
  d.assets.push({ id: 'usd', ticker: 'USD', name: 'Caixa', currency: 'USD', market: 'US', kind: 'CASH' })
  d.prices.push({ at: date(1), price: '1', currency: 'USD', source: 'test', assetId: 'usd', fx: '5' })
  return d
}

describe('Liquidação com caixa explícito e aportes', () => {
  it('fecha a identidade patrimônio − aportes = resultado, sem dupla contagem de caixa, vendas ou rendimentos', () => {
    const data = cashLedger([
      op('DEPOSIT', '1000', '1', { assetId: 'usd' }),
      op('BUY', '2', '100', { ...linked, fee: '2' }),
      op('SELL', '1', '120', { ...linked, fee: '1' }),
      op('DIVIDEND', '5', undefined, { ...linked, fee: '0.5' }),
      op('INTEREST', '3', undefined, linked),
      op('FEE', '1', undefined, linked),
      op('TAX', '2', undefined, linked),
    ])
    data.prices.push(
      ...[date(2), date(3), end].map((at, i) => ({
        at,
        assetId: 'btc',
        currency: 'USD' as const,
        price: ['100', '120', '130'][i],
        source: 'test',
      })),
    )
    const r = report(data)
    expect(position(r, 'usd')).toMatchObject({
      quantity: '921.5',
      cost: '921.5',
      realized: '0',
      net: '0',
    })
    expect(position(r, 'btc')).toMatchObject({
      quantity: '1',
      cost: '101',
      realized: '18',
      unrealized: '29',
      income: '8',
      tax: '2',
      expenses: '1.5',
    })
    expect(r.totals).toMatchObject({
      marketValue: '1051.5',
      contributions: '1000',
      net: '83',
      result: '51.5',
    })
    expect(r.history.map((p) => p.value)).toEqual([
      '1000',
      '998',
      '1037',
      '1041.5',
      '1044.5',
      '1043.5',
      '1041.5',
      '1051.5',
    ])
    for (const value of [
      r.performance.nominal,
      r.performance.twr,
      r.performance.xirr,
      r.performance.cagr,
    ])
      amount(value, '0.051500000000')
  })

  it('reconhece variação cambial ao gastar dólares e marca o saldo remanescente pela nova cotação', () => {
    const data = cashLedger([
      op('DEPOSIT', '100', '1', { assetId: 'usd', fx: '5' }),
      op('BUY', '1', '80', { at: end, ...linked, fx: '6' }),
    ])
    data.prices.push(
      { ...data.prices[0], at: end, fx: '6' },
      { assetId: 'btc', at: end, currency: 'USD', price: '80', fx: '6', source: 'test' },
    )
    const r = report(data, 'BRL')
    expect(position(r, 'usd')).toMatchObject({
      quantity: '20',
      cost: '100',
      realized: '80',
      unrealized: '20',
      marketValue: '120',
    })
    expect(position(r, 'btc')).toMatchObject({
      quantity: '1',
      cost: '480',
      marketValue: '480',
      result: '0',
    })
    expect(r.totals).toMatchObject({ marketValue: '600', contributions: '500', result: '100' })
    expect(r.performance.twr).toBe('0.2')
    const usd = report(data, 'USD')
    expect(usd.totals).toMatchObject({ marketValue: '100', contributions: '100', result: '0' })
    expect(usd.performance.twr).toBe('0')
  })

  it('saldo de caixa insuficiente impede rendimento apesar de cotações completas', () => {
    const data = cashLedger([
      op('DEPOSIT', '100', '1', { assetId: 'usd' }),
      op('BUY', '1', '120', linked),
    ])
    data.prices.push({ assetId: 'btc', at: date(2), currency: 'USD', price: '120', source: 'test' })
    const r = report(data)
    expect(position(r, 'usd').quantity).toBe('-20')
    expect(r.issues.some((i) => i.assetId === 'usd' && i.code === 'NEGATIVE_BALANCE')).toBe(true)
    expect(r.totals.marketValue).toBeNull()
    expect(r.performance.twr).toBeNull()
  })
})

describe('Valor nominal do caixa · WAC-1.2', () => {
  it.each(['USD', 'BRL'] as const)(
    'avalia saldo, aportes e retiradas de %s por 1 no replay sem cotação nem preço digitado',
    (currency) => {
      const data = ledger([
        op('DEPOSIT', '800', undefined, { currency, assetId: 'cash' }),
        op('WITHDRAWAL', '103.18', undefined, { currency, assetId: 'cash' }),
      ])
      data.assets.push({
        id: 'cash',
        name: 'Saldo',
        market: 'Conta',
        ticker: currency,
        currency,
        kind: 'Caixa',
      })
      const original = structuredClone(data)
      const r = report(data, currency)
      expect(position(r, 'cash')).toMatchObject({
        price: '1',
        average: '1',
        quantity: '696.82',
        cost: '696.82',
        marketValue: '696.82',
        result: '0',
      })
      expect(position(r, 'cash', 'cb')).toMatchObject({ price: '1', marketValue: '696.82' })
      expect(r.history.map((p) => p.value)).toEqual(['800', '696.82'])
      expect(r.totals.contributions).toBe('696.82')
      expect(r.issues).toEqual([])
      expect(report(data, currency)).toEqual(r)
      expect(data).toEqual(original)
      const converted = report(data, currency === 'BRL' ? 'USD' : 'BRL')
      expect(position(converted, 'cash')).toMatchObject({ price: null, marketValue: null, cost: null })
      expect(converted.issues.map((i) => i.code)).toContain('MISSING_FX')
    },
  )
  it('avalia saldo inicial e liquidação mesmo sem cotação manual; não presume paridade para stablecoin', () => {
    const data = cashLedger([
      op('OPENING_BALANCE', '200', undefined, { assetId: 'usd' }),
      op('BUY', '2', '50', linked),
      op('BUY', '1', undefined, { assetId: 'usdc' }),
    ])
    data.assets.push({
      id: 'usdc',
      name: 'Stable',
      ticker: 'USDC',
      currency: 'USD',
      kind: 'Stablecoin',
      market: 'Rede',
    })
    data.prices = []
    const r = report(data, 'USD')
    expect(position(r, 'usd')).toMatchObject({
      price: '1',
      quantity: '100',
      cost: '100',
      marketValue: '100',
      partialHistory: true,
    })
    expect(position(r, 'usdc')).toMatchObject({ price: null, cost: null })
    expect(r.issues.filter((i) => i.assetId === 'usd').map((i) => i.code)).toEqual(['PARTIAL_HISTORY'])
  })
  it('não usa a marca em outra moeda para reprecificar o valor nominal, nem altera o custo histórico', () => {
    const data = cashLedger([op('BUY', '3', undefined, { assetId: 'usd', fx: '5' })])
    data.prices = [{ assetId: 'usd', at: date(2), price: '6', currency: 'BRL', source: 'Teste' }]
    expect(position(report(data, 'USD'), 'usd')).toMatchObject({
      price: '1',
      cost: '3',
      marketValue: '3',
    })
    expect(position(report(data, 'BRL'), 'usd')).toMatchObject({
      price: '6',
      cost: '15',
      marketValue: '18',
    })
    expect(data.prices[0].price).toBe('6')
  })
  it('taxa paga em caixa da própria moeda não exige cotação separada', () => {
    const data = cashLedger([
      op('DEPOSIT', '5', undefined, { assetId: 'usd' }),
      op('BUY', '1', '20', { feeAssetId: 'usd', fee: '0.25' }),
    ])
    data.prices = []
    const r = report(data)
    expect(position(r, 'usd')).toMatchObject({ marketValue: '4.75', realized: '0' })
    expect(position(r)).toMatchObject({ expenses: '0.25' })
    expect(r.issues.some((i) => i.code === 'FEE_PRICE')).toBe(false)
  })
})
