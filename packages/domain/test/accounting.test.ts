import { Decimal } from 'decimal.js'
import { describe, expect, it } from 'vitest'
import { report } from '../src/index.ts'
import { amount, date, ledger, operation as op, position } from './fixtures.ts'

describe('Custo médio móvel, memória financeira e resultados', () => {
  it('uma compra não é aporte e preço de aquisição não substitui cotação', () => {
    const r = report(ledger([op('BUY', '0.001', '42500')]))
    expect(position(r)).toMatchObject({
      quantity: '0.001',
      cost: '42.5',
      average: '42500',
      breakEven: '42500',
      net: '42.5',
      realized: '0',
      marketValue: null,
      unrealized: null,
    })
    expect(r.totals.contributions).toBe('0')
    expect(r.totals.marketValue).toBeNull()
  })

  it('venda parcial preserva média móvel e taxas monetárias são reconhecidas uma vez', () => {
    const r = report(
      ledger(
        [
          op('BUY', '10', '100', { fee: '5' }),
          op('BUY', '5', '120', { fee: '2' }),
          op('SELL', '6', '150', { fee: '3' }),
        ],
        { btc: '150' },
      ),
    )
    const p = position(r)
    expect(p).toMatchObject({
      quantity: '9',
      cost: '964.2',
      bought: '1607',
      sold: '897',
      net: '710',
      realized: '254.2',
      unrealized: '385.8',
      marketValue: '1350',
      result: '640',
    })
    amount(p.average, '107.133333333333')
    amount(p.breakEven, '78.888888888889')
    expect(r.trades[1]?.average).toBe(r.trades[2]?.average)
    expect(r.trades[2]?.realized).toBe('254.2')
    expect(r.totals.result).toBe('640')
  })

  it('zerar reconhece a perda, zera custo, mas mantém a memória histórica na reentrada', () => {
    const closed = [op('BUY', '3', '50'), op('SELL', '3', '30')]
    expect(position(report(ledger(closed)))).toMatchObject({
      quantity: '0',
      cost: '0',
      average: null,
      breakEven: null,
      realized: '-60',
    })
    const reopened = position(report(ledger([...closed, op('BUY', '2', '80')], { btc: '90' })))
    expect(reopened).toMatchObject({
      quantity: '2',
      cost: '160',
      average: '80',
      cycle: 2,
      historicalBuy: '62',
      historicalSell: '30',
      net: '220',
      breakEven: '110',
      realized: '-60',
      unrealized: '20',
      result: '-40',
    })
  })

  it('retorno acima do custo total conserva equilíbrio negativo em vez de ajustá-lo para zero', () => {
    const p = position(report(ledger([op('BUY', '3', '100'), op('SELL', '2', '200')], { btc: '150' })))
    expect(p).toMatchObject({
      cost: '100',
      net: '-100',
      realized: '200',
      average: '100',
      breakEven: '-100',
      result: '250',
    })
  })

  it('distingue receitas, despesas, tributos e capital negociado', () => {
    const events = [
      op('BUY', '2', '100'),
      op('SELL', '1', '120'),
      op('DIVIDEND', '1', '10'),
      op('INTEREST', '1', '3'),
      op('FEE', '1', '2'),
      op('TAX', '1', '4'),
    ]
    const r = report(ledger(events, { btc: '105' }))
    expect(position(r)).toMatchObject({
      cost: '100',
      realized: '20',
      unrealized: '5',
      income: '13',
      expenses: '2',
      tax: '4',
      net: '80',
      breakEven: '73',
      result: '32',
    })
    expect(r.totals).toMatchObject({ result: '32', net: '80', contributions: '0' })
  })

  it('usa valor bruto da nota quando o preço unitário está arredondado', () => {
    const p = position(
      report(
        ledger([
          op('BUY', '3', '3.3333', { gross: '10' }),
          op('SELL', '1', '4.0099', { gross: '4.01' }),
        ]),
      ),
    )
    expect(p).toMatchObject({ bought: '10', sold: '4.01', net: '5.99' })
    amount(p.realized, '0.676666666667')
  })

  it('não perde centavos nem satoshis acima da faixa de inteiros exatos de Number', () => {
    const p = position(
      report(
        ledger([op('BUY', '9007199254740993.00000001', '1'), op('SELL', '9007199254740993', '1')], {
          btc: '2',
        }),
      ),
    )
    amount(p.quantity, '0.00000001')
    amount(p.cost, '0.00000001')
    amount(p.result, '0.00000001')
  })

  it('separa ativos com mesmo ticker, sem confundir custos ou moedas', () => {
    const data = ledger([op('BUY', '2', '35'), op('BUY', '1', '200', { assetId: 'sol' })])
    data.assets = data.assets.map((a) => ({ ...a, ticker: 'X', market: a.id }))
    const r = report(data)
    expect(position(r, 'btc').cost).toBe('70')
    expect(position(r, 'sol').cost).toBe('200')
  })
})

describe('Movimentação entre contas e eventos corporativos', () => {
  it('transfere quantidade e custo proporcionais sem criar aportes nem vendas', () => {
    const data = ledger(
      [
        op('BUY', '5', '200'),
        op('TRANSFER', '2', undefined, { toAccountId: 'bin' }),
        op('SELL', '1', '220', { accountId: 'bin' }),
      ],
      { btc: '210' },
    )
    const r = report(data)
    expect(position(r, 'btc', 'cb')).toMatchObject({ quantity: '3', cost: '600', realized: '0' })
    expect(position(r, 'btc', 'bin')).toMatchObject({ quantity: '1', cost: '200', realized: '20' })
    expect(position(r)).toMatchObject({
      quantity: '4',
      cost: '800',
      net: '780',
      realized: '20',
      unrealized: '40',
      result: '60',
      breakEven: '195',
    })
    expect(r.totals.contributions).toBe('0')
  })

  it('depósitos e retiradas são fluxos externos, não volume negociado', () => {
    const r = report(ledger([op('DEPOSIT', '10', '10'), op('WITHDRAWAL', '3', '10')], { btc: '10' }))
    expect(r.totals).toMatchObject({ contributions: '70', net: '0', marketValue: '70' })
    expect(position(r)).toMatchObject({
      quantity: '7',
      cost: '70',
      bought: '0',
      sold: '0',
      realized: '0',
    })
  })

  it('preserva custo total em desdobramento e grupamento', () => {
    const buys = [op('BUY', '12', '15'), op('SPLIT', '3')]
    expect(position(report(ledger(buys)))).toMatchObject({
      quantity: '36',
      cost: '180',
      average: '5',
      breakEven: '5',
    })
    const reversed = report(ledger([...buys, op('REVERSE_SPLIT', '0.25'), op('SELL', '1', '17')]))
    expect(position(reversed)).toMatchObject({
      quantity: '8',
      cost: '160',
      average: '20',
      realized: '-3',
    })
  })

  it('isola câmbio de cada evento, sem converter o resultado inteiro pelo último câmbio', () => {
    const data = ledger(
      [op('BUY', '2', '500', { currency: 'BRL', fx: '5' }), op('SELL', '1', '120', { fx: '6' })],
      { btc: '125' },
    )
    data.prices[0].fx = '6'
    const usd = report(data, 'USD'),
      brl = report(data, 'BRL')
    expect(position(usd)).toMatchObject({
      cost: '100',
      net: '80',
      realized: '20',
      unrealized: '25',
      marketValue: '125',
      result: '45',
    })
    expect(position(brl)).toMatchObject({
      cost: '500',
      net: '280',
      realized: '220',
      unrealized: '250',
      marketValue: '750',
      result: '470',
    })
    expect(usd.trades[0]).toMatchObject({ usd: '200', brl: '1000' })
    expect(usd.trades[1]).toMatchObject({ usd: '120', brl: '720' })
  })

  it('sem câmbio histórico não apresenta custo estrangeiro como confirmado', () => {
    const data = ledger([op('BUY', '1', '50', { currency: 'BRL' })])
    expect(position(report(data, 'BRL')).cost).toBe('50')
    const usd = report(data, 'USD')
    expect(position(usd)).toMatchObject({ quantity: '1', cost: null, average: null, breakEven: null })
    expect(usd.issues.some((i) => i.eventIds.includes('event-0'))).toBe(true)
  })
})

describe('Replay e invariantes', () => {
  it('uma operação retroativa é recalculada em ordem temporal sem alterar a entrada', () => {
    const data = ledger([op('SELL', '1', '50', { at: date(4) }), op('BUY', '3', '30', { at: date(1) })])
    const before = structuredClone(data)
    const first = report(data)
    expect(data).toEqual(before)
    expect(report(structuredClone(data))).toEqual(first)
    expect(position(first)).toMatchObject({ quantity: '2', cost: '60', realized: '20' })
    expect(
      first.issues.some((i) =>
        ['RETROACTIVE', 'INSUFFICIENT', 'OVERSELL', 'NEGATIVE_BALANCE'].includes(i.code),
      ),
    ).toBe(false)
    expect(first.positions).toEqual(report({ ...data, events: [...data.events].reverse() }).positions)
  })

  it('mantém a pendência quando a data efetiva realmente deixa a saída sem saldo', () => {
    const first = report(
      ledger([op('BUY', '3', '30', { at: date(4) }), op('SELL', '1', '50', { at: date(1) })]),
    )
    expect(first.issues.some((i) => i.code === 'RETROACTIVE')).toBe(false)
    expect(first.issues.some((i) => i.code === 'OVERSELL')).toBe(true)
    expect(position(first).quantity).toBe('2')
  })

  it('preserva identidades financeiras em todos os prefixos de uma sequência com dízimas', () => {
    const events = Array.from({ length: 7 }, () => [
      op('BUY', '1.13', '6.07'),
      op('BUY', '0.1', '5.04'),
      op('SELL', '0.72', '6.92'),
    ]).flat()
    for (let i = 1; i <= events.length; i++) {
      const p = position(report(ledger(events.slice(0, i), { btc: '7.03' })))
      if ([p.bought, p.sold, p.cost, p.realized, p.breakEven, p.marketValue, p.result].includes(null)) {
        throw new Error('Histórico completo não deve conter indicadores nulos')
      }
      const decimal = (value: string | null) => new Decimal(value as string)
      const net = decimal(p.bought).minus(decimal(p.sold))
      const costMinusRealized = decimal(p.cost).minus(decimal(p.realized))
      expect(costMinusRealized.minus(net).abs().lt('1e-15')).toBe(true)
      expect(decimal(p.quantity).times(decimal(p.breakEven)).minus(net).abs().lt('1e-15')).toBe(true)
      expect(decimal(p.marketValue).minus(net).minus(decimal(p.result)).abs().lt('1e-15')).toBe(true)
    }
  })
})
