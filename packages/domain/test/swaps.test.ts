import { describe, expect, it } from 'vitest'
import { report } from '../src/index.ts'
import { ledger, operation as op, position } from './fixtures.ts'

describe('Permutas compostas e taxas em espécie', () => {
  it('reconhece ganho do ativo alienado; nova base em SOL usa o mesmo valor justo da permuta', () => {
    const data = ledger(
      [
        op('BUY', '1', '100', { fx: '4' }),
        op('SWAP', '0.25', '120', { toAssetId: 'sol', toQuantity: '3', fx: '5' }),
      ],
      { btc: '120', sol: '10' },
    )
    const usd = report(data)
    expect(position(usd)).toMatchObject({
      quantity: '0.75',
      cost: '75',
      realized: '5',
      unrealized: '15',
    })
    expect(position(usd, 'sol')).toMatchObject({
      quantity: '3',
      cost: '30',
      average: '10',
      realized: '0',
    })
    expect(usd.totals).toMatchObject({ result: '20', marketValue: '120', contributions: '0' })
    const brl = report(data, 'BRL')
    expect(position(brl)).toMatchObject({ cost: '300', realized: '50' })
    expect(position(brl, 'sol')).toMatchObject({ cost: '150' })
  })

  it('contabiliza a taxa monetária da permuta uma única vez', () => {
    const data = ledger(
      [
        op('BUY', '1', '100'),
        op('SWAP', '0.25', undefined, { toAssetId: 'sol', toQuantity: '3', gross: '30', fee: '2' }),
      ],
      { btc: '120', sol: '10' },
    )
    expect(report(data).totals.result).toBe('18')
  })

  it('sem preço do swap preserva ambas as quantidades e não inventa o custo do destino', () => {
    const r = report(
      ledger([
        op('BUY', '1', '100'),
        op('SWAP', '0.25', undefined, { toAssetId: 'sol', toQuantity: '3' }),
      ]),
    )
    expect(position(r)).toMatchObject({ quantity: '0.75', realized: null })
    expect(position(r, 'sol')).toMatchObject({ quantity: '3', cost: null, average: null })
    expect(r.issues.some((i) => i.eventIds.includes('event-1'))).toBe(true)
    expect(r.totals.result).toBeNull()
  })

  it('taxa no ativo comprado reduz o estoque e não duplica despesa', () => {
    const r = report(
      ledger([op('BUY', '1', '100', { fee: '0.02', feeAssetId: 'btc', feePrice: '100' })], {
        btc: '120',
      }),
    )
    expect(position(r)).toMatchObject({
      quantity: '0.98',
      cost: '98',
      realized: '0',
      unrealized: '19.6',
    })
    expect(r.totals).toMatchObject({ expenses: '2', result: '17.6' })
  })

  it('taxa paga em terceiro ativo realiza ganho sobre a parcela entregue', () => {
    const r = report(
      ledger(
        [
          op('BUY', '2', '10', { assetId: 'bnb' }),
          op('BUY', '1', '100', { fee: '0.5', feeAssetId: 'bnb', feePrice: '12' }),
        ],
        { btc: '100', bnb: '12' },
      ),
    )
    expect(position(r)).toMatchObject({ quantity: '1', cost: '100' })
    expect(position(r, 'bnb')).toMatchObject({
      quantity: '1.5',
      cost: '15',
      realized: '1',
      unrealized: '3',
    })
    expect(r.totals).toMatchObject({ expenses: '6', result: '-2' })
    const legs = r.trades.filter((trade) => trade.eventId === 'event-1')
    expect(legs.filter((trade) => trade.gross !== null)).toHaveLength(1)
    expect(legs.find((trade) => trade.assetId === 'bnb')).toMatchObject({
      gross: null,
      realized: '1',
      quantity: '1.5',
    })
  })
})
