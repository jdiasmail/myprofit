import { Decimal } from 'decimal.js'
import { describe, expect, it } from 'vitest'
import { performance, report } from '../src/index.ts'
import type { Point } from '../src/types.ts'
import { amount, date, ledger, operation as op } from './fixtures.ts'

function year(year: number, value: string, contributions = '100'): Point {
  return { at: `${year}-01-01T00:00:00.000Z`, value, contributions }
}

describe('Rentabilidade gerencial em frações, não em pontos percentuais', () => {
  it('sem fluxos intermediários, 21% em 730 dias equivale a 10% a.a.', () => {
    const r = performance([year(2025, '100'), year(2027, '121')])
    expect(r).toMatchObject({
      nominal: '0.21',
      twr: '0.21',
      drawdown: '0',
      maxDrawdown: '0',
      volatility: null,
      sharpe: null,
    })
    amount(r.xirr, '0.100000000000')
    amount(r.cagr, '0.100000000000')
  })

  it('fluxo no fim do período não é retorno: 100×1,1 + 100, depois 210×1,1', () => {
    const r = performance([year(2025, '100'), year(2026, '210', '200'), year(2027, '231', '200')])
    expect(r).toMatchObject({
      nominal: '0.31',
      twr: '0.21',
      cagr: null,
      drawdown: '0',
      maxDrawdown: '0',
    })
    amount(r.xirr, '0.100000000000')
  })

  it('retirada não constitui drawdown e queda posterior é medida sobre o índice sem fluxo', () => {
    const r = performance([year(2025, '100'), year(2026, '75', '50'), year(2027, '60', '50')])
    expect(r).toMatchObject({ twr: '0', drawdown: '-0.2', maxDrawdown: '-0.2', cagr: null })
  })

  it('calcula volatilidade amostral, drawdown e Sharpe para série diária com taxa configurável', () => {
    const points = ['100', '120', '90', '108'].map((value, i) => ({
      value,
      at: date(i + 1),
      contributions: '100',
    }))
    const r = performance(points, '0.05')
    expect(r).toMatchObject({ twr: '0.08', maxDrawdown: '-0.25', drawdown: '-0.1', cagr: null })
    // Retornos diários 20%, -25%, 20%: média 5%, variância amostral 0,0675.
    const vol = new Decimal('0.0675').times(365).sqrt()
    amount(r.volatility, vol.toFixed(12))
    amount(r.sharpe, new Decimal('18.2').div(vol).toFixed(12))
  })

  it('não usa compras e vendas como depósitos e saques para fabricar TWR e XIRR', () => {
    const data = ledger([op('BUY', '1', '100'), op('SELL', '0.5', '110')], { btc: '115' })
    data.prices.push({ at: date(1), price: '100', currency: 'USD', assetId: 'btc', source: 'test' })
    const r = report(data)
    expect(r.totals.contributions).toBe('0')
    expect(r.performance).toMatchObject({ twr: null, xirr: null })
  })

  it('fluxos e cotações simultâneos fecham um ponto por instante; preços futuros não vazam para o passado', () => {
    const data = ledger([
      op('DEPOSIT', '1', '100', { at: year(2025, '100').at }),
      op('DEPOSIT', '1', '110', { at: year(2026, '220').at }),
    ])
    data.prices = ['100', '110', '121'].map((price, i) => ({
      at: year(2025 + i, price).at,
      price,
      currency: 'USD',
      assetId: 'btc',
      source: 'test',
    }))
    const r = report(data)
    expect(r.history).toEqual([year(2025, '100'), year(2026, '220', '210'), year(2027, '242', '210')])
    expect(r.performance.twr).toBe('0.21')
    amount(r.performance.xirr, '0.100000000000')
  })

  it('recusa série incompleta em vez de considerar os ausentes como zero', () => {
    const r = performance([year(2025, '100'), { ...year(2026, '120'), value: null }, year(2027, '135')])
    expect(Object.values(r).every((v) => v === null)).toBe(true)
  })

  it('taxa interna ambígua: múltiplas trocas de sinal ficam pendentes', () => {
    const r = performance([
      year(2025, '100'),
      year(2026, '50', '50'),
      year(2027, '150', '150'),
      year(2028, '165', '150'),
    ])
    expect(r.xirr).toBeNull()
    expect(r.twr).toBe('0.1')
  })
})
