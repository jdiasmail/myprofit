import { describe, expect, it } from 'vitest'
import { asOf, report } from '../src/index.ts'
import { date, ledger, operation as op, position } from './fixtures.ts'

describe('Opções, proventos e eventos sem negociação', () => {
  it('exercício incorpora prêmio à base, mas não ao desembolso duas vezes; a parcela expirada vira perda', () => {
    const data = ledger(
      [
        op('BUY', '2', '4', { assetId: 'fund' }),
        op('OPTION_EXERCISE', '1', undefined, {
          assetId: 'fund',
          toAssetId: 'btc',
          toQuantity: '10',
          gross: '100',
          fee: '1',
        }),
        op('OPTION_EXPIRATION', '1', undefined, { assetId: 'fund' }),
      ],
      { btc: '11' },
    )
    data.assets = data.assets.map((a) => (a.id === 'fund' ? { ...a, kind: 'OPTION' } : a))
    const r = report(data)
    expect(position(r, 'fund')).toMatchObject({ quantity: '0', cost: '0', realized: '-4' })
    expect(position(r, 'btc')).toMatchObject({
      quantity: '10',
      cost: '105',
      average: '10.5',
      unrealized: '5',
    })
    expect(r.totals).toMatchObject({ marketValue: '110', realized: '-4', result: '1', net: '109' })
  })

  it('dividendo líquido deduz a taxa na linha do evento e uma única vez na posição', () => {
    const r = report(
      ledger([op('BUY', '1', '50'), op('DIVIDEND', '1', '5', { fee: '0.25' })], { btc: '51' }),
    )
    expect(position(r)).toMatchObject({
      income: '5',
      expenses: '0.25',
      result: '5.75',
      breakEven: '45.25',
    })
    expect(r.trades.at(-1)).toMatchObject({ gross: '5', net: '4.75' })
  })

  it('staking e airdrop reconhecem renda e base a valor justo sem criar compras ou aportes', () => {
    const r = report(ledger([op('STAKING_REWARD', '2', '10'), op('AIRDROP', '1', '13')], { btc: '12' }))
    expect(position(r)).toMatchObject({
      quantity: '3',
      cost: '33',
      income: '33',
      unrealized: '3',
      result: '36',
      bought: '0',
      breakEven: '0',
    })
    expect(r.totals.contributions).toBe('0')
  })

  it('bonificação em quantidade e fator corporativo preservam custo', () => {
    const r = report(
      ledger([op('BUY', '5', '12'), op('STOCK_DIVIDEND', '1'), op('CORPORATE_ACTION', '2')], {
        btc: '5',
      }),
    )
    expect(position(r)).toMatchObject({
      quantity: '12',
      cost: '60',
      average: '5',
      bought: '60',
      realized: '0',
      result: '0',
    })
  })

  it('não reutiliza preço anterior ao desdobramento sem ajuste', () => {
    const data = ledger([op('BUY', '5', '12'), op('SPLIT', '2')], { btc: '12' })
    data.prices[0].at = date(1)
    const r = report(data)
    expect(position(r)).toMatchObject({ quantity: '10', average: '6', price: null, marketValue: null })
    expect(r.totals.marketValue).toBeNull()
  })
})

describe('Sinais de conciliação e qualidade', () => {
  it('usa cotação pública apenas na posição e não muda custos, negociações nem a série histórica', () => {
    const data = ledger([op('BUY', '2', '10'), op('SELL', '1', '15')], { btc: '11' })
    const quote = {
      assetId: 'btc',
      at: date(26),
      collectedAt: date(26),
      source: 'Mercado sintético',
      usd: '12',
      brl: '71',
      stale: true,
    }
    const original = report(data)
    const updated = report({ ...data, marketQuotes: [quote] })
    expect(position(updated)).toMatchObject({ marketValue: '12', cost: '10', realized: '5' })
    expect(updated.trades).toEqual(original.trades)
    expect(updated.history).toEqual(original.history)
    expect(updated.issues.some((i) => i.code === 'STALE_QUOTE')).toBe(true)
    expect(position(report(asOf({ ...data, marketQuotes: [quote] }, date(25))))).toMatchObject({
      marketValue: '11',
    })
    const manual = { ...data.prices[0], at: date(26) }
    expect(position(report({ ...data, prices: [manual], marketQuotes: [quote] })).price).toBe('11')
  })

  it('distingue posição sem cotação de cotação sem câmbio na moeda do relatório', () => {
    const data = ledger([op('BUY', '2', '10', { fx: undefined })], { btc: '12' })
    const quote = { ...data.prices[0], fx: undefined }
    const withoutQuote = report({ ...data, prices: [] }, 'USD')
    expect(withoutQuote.issues.find((i) => i.code === 'NO_QUOTE')).toMatchObject({
      message: 'Posição sem cotação de mercado',
      impact: null,
    })
    const usd = report({ ...data, prices: [quote] }, 'USD')
    expect(usd.issues.some((i) => i.code === 'NO_QUOTE')).toBe(false)
    expect(position(usd)).toMatchObject({ cost: '20', marketValue: '24' })
    const brl = report({ ...data, prices: [quote] }, 'BRL')
    expect(brl.issues.find((i) => i.code === 'NO_QUOTE')).toMatchObject({
      message: 'Cotação sem câmbio para avaliar em BRL',
      impact: null,
    })
    expect(position(brl).marketValue).toBeNull()
  })

  it('não transforma preço estimado em cotação confirmada', () => {
    const data = ledger([op('BUY', '1', '10')], { btc: '12' })
    data.prices[0].quality = 'ESTIMATED'
    expect(report(data).issues.some((i) => i.code === 'ESTIMATED')).toBe(true)
    data.prices.push({ ...data.prices[0], at: date(26), quality: 'CONFIRMED', price: '11' })
    const r = report(data)
    expect(r.issues.some((i) => i.code === 'ESTIMATED')).toBe(false)
    expect(position(r).marketValue).toBe('11')
  })

  it.each(['USD', 'BRL'] as const)('reprocessa em %s taxa omitida ou nula como zero', (base) => {
    const entries = [op('BUY', '2', '100', { fx: '5' }), op('SELL', '1', '120', { fx: '5' })]
    const explicit = report(ledger(entries), base)
    const implicit = report(
      ledger([
        { ...entries[0], fee: undefined },
        { ...entries[1], fee: null },
      ]),
      base,
    )
    expect(implicit).toEqual(explicit)
    expect(implicit.issues.some((i) => i.code === 'MISSING_FEE')).toBe(false)
    const withFee = report(ledger([entries[0], { ...entries[1], fee: '1.50' }]), base)
    expect(position(withFee).realized).toBe(base === 'USD' ? '18.5' : '92.5')
  })

  it('vincula as duas permutas suspeitas sem descartar unilateralmente o histórico', () => {
    const swap = op('SWAP', '1', '10', { at: date(2), toAssetId: 'sol', toQuantity: '5' })
    const r = report(ledger([op('BUY', '2', '10'), swap, swap], { sol: '2' }))
    expect(r.issues.find((i) => i.code === 'DUPLICATE_SWAP')?.eventIds).toEqual(['event-1', 'event-2'])
    expect(new Set(r.trades.map((t) => t.eventId)).size).toBe(3)
  })

  it('uma taxa em terceiro ativo sem preço afeta a quantidade, mas não fabrica resultado', () => {
    const r = report(
      ledger(
        [
          op('BUY', '2', '10', { assetId: 'bnb' }),
          op('BUY', '1', '100', { fee: '1', feeAssetId: 'bnb' }),
        ],
        { bnb: '12', btc: '100' },
      ),
    )
    expect(position(r, 'bnb')).toMatchObject({ quantity: '1', cost: '10', realized: null })
    expect(r.totals.result).toBeNull()
    expect(r.issues.some((i) => i.code === 'FEE_PRICE')).toBe(true)
  })

  it('transferência sem contrapartida é sinalizada e jamais reduz o saldo', () => {
    const r = report(ledger([op('BUY', '2', '10'), op('TRANSFER', '1')]))
    expect(position(r)).toMatchObject({ quantity: '2', cost: '20' })
    expect(r.issues.some((i) => i.code === 'UNPAIRED')).toBe(true)
  })
})
