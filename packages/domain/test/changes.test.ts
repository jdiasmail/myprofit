import { describe, expect, it } from 'vitest'
import { asOf, report } from '../src/index.ts'
import { date, ledger, operation as op, position } from './fixtures.ts'

describe('WAC-1.3 · variação em aberto e resultado acumulado', () => {
  it('venda parcial preserva o custo original do acumulado, mas não o do saldo', () => {
    const data = ledger([op('BUY', '2', '100'), op('SELL', '1', '120')], { btc: '130' })
    const original = structuredClone(data)
    const r = report(data)
    expect(r.totals).toMatchObject({
      grossInputs: '200',
      openCost: '100',
      result: '50',
      resultRatio: '0.25',
      unrealized: '30',
      unrealizedRatio: '0.3',
      contributions: '0',
    })
    expect(position(r)).toMatchObject({
      historicalCost: '200',
      resultRatio: '0.25',
      unrealizedRatio: '0.3',
    })
    expect(r.performance.twr).toBeNull()
    expect(report(data)).toEqual(r)
    expect(data).toEqual(original)
    expect(report(asOf(data, date(4))).totals.resultRatio).toBeNull()
    data.events.pop()
    expect(report(data).totals).toMatchObject({ resultRatio: '0.3', unrealizedRatio: '0.3' })
  })
  it('inclui proventos e encargos uma vez, mantendo o acumulado de uma posição encerrada', () => {
    const data = ledger([
      op('BUY', '2', '99', { fee: '2' }),
      op('DIVIDEND', '6'),
      op('FEE', '1'),
      op('TAX', '2'),
      op('SELL', '2', '90', { fee: '3' }),
    ])
    const r = report(data)
    expect(position(r)).toMatchObject({
      quantity: '0',
      unrealizedRatio: null,
      result: '-20',
      resultRatio: '-0.1',
      historicalCost: '200',
    })
    expect(r.totals).toMatchObject({ openCost: '0', unrealizedRatio: null, resultRatio: '-0.1' })
  })
  it('consolida por custo e não pela média dos percentuais, inclusive após transferência', () => {
    const data = ledger(
      [
        op('BUY', '1', '100'),
        op('BUY', '3', '100', { assetId: 'ibit' }),
        op('TRANSFER', '0.5', undefined, { toAccountId: 'bin' }),
      ],
      { btc: '130', ibit: '90' },
    )
    const r = report(data)
    expect(r.totals).toMatchObject({ grossInputs: '400', resultRatio: '0', unrealizedRatio: '0' })
    expect(position(r, 'btc', 'cb')).toMatchObject({ historicalCost: '50', resultRatio: '0.3' })
    expect(position(r, 'btc', 'bin')).toMatchObject({ historicalCost: '50', resultRatio: '0.3' })
    expect(position(r)).toMatchObject({ historicalCost: '100', resultRatio: '0.3' })
    expect(position(r, 'ibit').unrealizedRatio).toBe('-0.1')
  })
  it('não soma liquidação, retirada ou permuta como dinheiro novo, nem mistura os retornos com o TWR', () => {
    const data = ledger(
      [
        op('DEPOSIT', '500', undefined, { assetId: 'usd' }),
        op('BUY', '2', '100', { metadata: { cashAssetId: 'usd' } }),
        op('WITHDRAWAL', '100', undefined, { assetId: 'usd' }),
        op('SWAP', '1', undefined, { gross: '120', toAssetId: 'sol', toQuantity: '6' }),
      ],
      { btc: '150', sol: '25' },
    )
    data.assets.push({
      id: 'usd',
      kind: 'Caixa',
      market: 'Conta',
      ticker: 'USD',
      name: 'Dólar',
      currency: 'USD',
    })
    const r = report(data)
    // 200 em caixa + 150 em BTC + 150 em SOL. Ganho: 20 realizado e 80 em aberto.
    expect(r.totals).toMatchObject({
      marketValue: '500',
      grossInputs: '500',
      contributions: '400',
      result: '100',
      resultRatio: '0.2',
      openCost: '420',
    })
    expect(position(r)).toMatchObject({ result: '70', resultRatio: '0.35' })
    expect(position(r, 'sol')).toMatchObject({ result: '30', resultRatio: '0.25' })
  })
  it('usa a última marca automática por moeda sem inseri-la no histórico', () => {
    const data = ledger([op('BUY', '1', '100', { fx: '5' })])
    data.marketQuotes = [
      {
        assetId: 'btc',
        at: date(5),
        collectedAt: date(6),
        source: 'Teste',
        usd: '90',
        brl: '540',
        stale: false,
      },
    ]
    expect(report(data, 'USD').totals.resultRatio).toBe('-0.1')
    expect(report(data, 'BRL').totals.resultRatio).toBe('0.08')
    expect(report(data, 'BRL').history[0].value).toBeNull()
  })
  it('distingue valor estável, preço ausente, custo zero, saldo negativo e ajuste', () => {
    const data = ledger([op('BUY', '1', '100')], { btc: '100' })
    expect(report(data).totals.resultRatio).toBe('0')
    expect(report({ ...data, prices: [] }).totals.resultRatio).toBeNull()
    expect(report(ledger([op('BUY', '1', '0')], { btc: '10' })).totals).toMatchObject({
      result: '10',
      resultRatio: null,
      unrealizedRatio: null,
    })
    expect(
      report(ledger([op('BUY', '1', '100'), op('ADJUSTMENT', '1', '100')], { btc: '120' })).totals,
    ).toMatchObject({ resultRatio: null, unrealizedRatio: '0.2' })
    const negative = report(
      ledger([op('BUY', '2', '100'), op('SELL', '1', '120', { accountId: 'bin' })], { btc: '120' }),
    )
    expect(negative.totals.unrealizedRatio).toBeNull()
    expect(position(negative).unrealizedRatio).toBeNull()
    expect(position(negative, 'btc', 'cb').unrealizedRatio).toBe('0.2')
  })
})
