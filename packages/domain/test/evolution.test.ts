import { describe, expect, it } from 'vitest'
import { type MarketHistory, monthlyEvolution, report } from '../src/index.ts'
import { D } from '../src/math.ts'
import { ledger, operation as op } from './fixtures.ts'

const end = '2026-03-22T16:00:00Z'
const at = (day: string) => `2026-${day}T16:00:00Z`
function references(): MarketHistory {
  return { warnings: [], fx: {}, prices: [], distributions: [], indices: {} }
}
describe('Evolução mensal e proventos', () => {
  it('reconstrói fechamentos, separa vendas, proventos e ganho realizado, sem mudar o relatório', () => {
    const data = ledger([
      op('BUY', '2', '100', { at: at('01-03') }),
      op('SELL', '1', '120', { at: at('02-10') }),
      op('DIVIDEND', '5', undefined, { at: at('02-11') }),
      op('INTEREST', '1', '2', { at: at('02-15') }),
      op('FEE', '1', undefined, { at: at('02-16') }),
      op('TAX', '2', undefined, { at: at('02-17') }),
      op('DIVIDEND', '50', undefined, { at: at('03-29') }),
    ])
    const original = report(data)
    const refs = references()
    refs.prices = [
      ['2026-01-31', '110'],
      ['2026-02-27', '130'],
      ['2026-03-20', '104'],
    ].map(([date, price]) => ({ date, price, assetId: 'btc', currency: 'USD', source: 'Teste' }))
    const result = monthlyEvolution(data, 'USD', '2026-01', '2026-03', end, refs)
    // Fev: 20 realizado + 7 bruto − 1 despesa − 2 imposto + (30−20) em aberto = 34.
    expect(result.rows[0]).toMatchObject({
      value: '220',
      purchases: '200',
      monthly: '0.1',
      accumulated: '0.1',
    })
    expect(result.rows[1]).toMatchObject({
      value: '130',
      purchases: '0',
      sales: '120',
      realized: '20',
      income: '7',
      result: '34',
      basis: '220',
      accumulated: '0.27',
    })
    expect(result.rows[2]).toMatchObject({
      monthly: '-0.2',
      accumulated: '0.016',
      value: '104',
    })
    expect(result.income).toBe('7')
    expect(result.rows[1].entries).toHaveLength(2)
    expect(report(data)).toEqual(original)
    const shorter = monthlyEvolution(data, 'USD', '2026-02', '2026-03', end, refs)
    expect(shorter.rows[0]).toMatchObject({
      monthly: result.rows[1].monthly,
      accumulated: result.rows[1].monthly,
    })
    expect(shorter.rows[1].accumulated).toBe(
      new D(254).div(220).mul('0.8').minus(1).toDecimalPlaces(32).toFixed(),
    )
  })
  it('não duplica entradas, liquidação ou dividendos; preserva o resultado quando o caixa muda de conta', () => {
    const data = ledger([
      op('DEPOSIT', '500', undefined, { assetId: 'usd', at: at('01-01') }),
      op('BUY', '2', '100', { at: at('01-03'), metadata: { cashAssetId: 'usd' } }),
      op('DIVIDEND', '20', undefined, { at: at('02-01'), metadata: { cashAssetId: 'usd' } }),
      op('TRANSFER', '50', undefined, { at: at('02-02'), assetId: 'usd', toAccountId: 'bin' }),
      op('WITHDRAWAL', '100', undefined, { at: at('02-10'), assetId: 'usd' }),
      op('DEPOSIT', '500', undefined, { at: at('02-15'), assetId: 'usd' }),
    ])
    data.assets.push({
      id: 'usd',
      kind: 'Caixa',
      name: 'USD',
      ticker: 'USD',
      currency: 'USD',
      market: 'Teste',
    })
    data.prices = ['01-30', '02-27'].map((d) => ({
      at: at(d),
      assetId: 'btc',
      price: '100',
      currency: 'USD',
      source: 'Teste',
    }))
    const view = monthlyEvolution(data, 'USD', '2026-01', '2026-02', end)
    expect(view.rows[0]).toMatchObject({ basis: '500', value: '500', result: '0', monthly: '0' })
    expect(view.rows[1]).toMatchObject({
      basis: '1000',
      value: '920',
      income: '20',
      result: '20',
      monthly: '0.02',
    })
    expect(view.rows[1].entries).toHaveLength(1)
    expect(view.income).toBe('20')
  })
  it('considera posição antes da data ex por conta e não transforma estimativa em receita', () => {
    const data = ledger([
      op('BUY', '2', '10', { at: at('01-01') }),
      op('TRANSFER', '1', undefined, { at: at('01-10'), toAccountId: 'bin' }),
      op('SELL', '1', '11', { at: at('01-15') }),
      op('BUY', '5', '11', { at: at('01-15'), accountId: 'by' }),
    ])
    const refs = references()
    refs.distributions = [
      { assetId: 'btc', currency: 'USD', source: 'Teste', exDate: '2026-01-15', perUnit: '0.185' },
    ]
    const r = monthlyEvolution(data, 'USD', '2026-01', '2026-02', end, refs)
    expect(r.estimates.map((e) => [e.accountId, e.gross])).toEqual([
      ['cb', '0.185'],
      ['bin', '0.185'],
    ])
    expect(r.income).toBe('0')
    expect(r.rows[0].value).toBeNull()
    expect(data.events).toHaveLength(4)
  })
  it('aplica o fuso de Brasília e o câmbio histórico ao provento; estorno retira só o lançamento efetivo', () => {
    const data = ledger([
      op('DIVIDEND', '10', undefined, { at: '2026-02-01T01:00:00Z', fx: '5.1234567890123456789' }),
      op('INTEREST', '4', undefined, { at: at('02-13') }),
    ])
    const view = monthlyEvolution(data, 'BRL', '2026-01', '2026-02', end)
    expect(view.rows[0].income).toBe('51.234567890123456789')
    expect(view.rows[1].income).toBeNull()
    expect(view.income).toBeNull()
    data.events.pop()
    expect(monthlyEvolution(data, 'BRL', '2026-01', '2026-02', end).income).toBe('51.234567890123456789')
  })
  it('não usa cotação futura ou atual no passado; não encadeia uma lacuna como retorno zero', () => {
    const data = ledger([op('BUY', '1', '100', { at: at('01-03') })])
    data.marketQuotes = [
      {
        assetId: 'btc',
        usd: '125',
        brl: '600',
        at: at('03-20'),
        collectedAt: at('03-20'),
        source: 'Teste',
        stale: false,
      },
    ]
    data.prices = [{ assetId: 'btc', currency: 'USD', price: '200', source: 'Teste', at: at('02-15') }]
    const view = monthlyEvolution(data, 'USD', '2026-01', '2026-03', end)
    expect(view.rows.map((r) => r.value)).toEqual([null, '200', '125'])
    expect(view.rows.map((r) => r.accumulated)).toEqual([null, null, null])
    data.prices[0].at = at('01-15')
    const gap = monthlyEvolution(data, 'USD', '2026-01', '2026-03', end)
    expect(gap.rows.map((r) => r.accumulated)).toEqual(['1', null, null])
    expect(() => monthlyEvolution(data, 'USD', '2026-01', '2026-04', end)).toThrow()
  })
  it('inclui o primeiro mês de capital sem projetar a carteira antes da abertura', () => {
    const data = ledger([op('BUY', '1', '100', { at: at('03-01') })])
    data.prices = [{ assetId: 'btc', currency: 'USD', price: '80', source: 'Teste', at: at('03-20') }]
    const refs = references()
    refs.indices.IBOV = { '2025-12': '100', '2026-01': '100', '2026-03': '120' }
    refs.indices['S&P 500'] = { '2025-12': '100', '2026-01': '100', '2026-02': '110', '2026-03': '121' }
    const view = monthlyEvolution(data, 'USD', '2026-01', '2026-03', end, refs)
    expect(view.rows.map((r) => r.accumulated)).toEqual([null, null, '-0.2'])
    expect(view.rows[2].monthly).toBe('-0.2')
    expect(view.rows.map((r) => r.comparisons['S&P 500'])).toEqual(['0', '0.1', '0.21'])
    const br = monthlyEvolution(data, 'BRL', '2026-01', '2026-03', end, refs)
    expect(br.rows.map((r) => r.comparisons.IBOV)).toEqual(['0', null, null])
  })
  it('compara níveis e taxas mensais com PTAX do fechamento, sem presumir mês ainda não publicado', () => {
    const refs = references()
    refs.indices = {
      IBOV: { '2025-12': '100', '2026-01': '110', '2026-02': '121' },
      CDI: { '2026-01': '1', '2026-02': '1' },
      IPCA: { '2026-01': '-0.5' },
    }
    for (const [m, rate] of [
      ['2025-12', '5'],
      ['2026-01', '5.5'],
      ['2026-02', '5.5'],
    ])
      refs.fx[m] = { rate, side: 'sell', date: `${m}-28` }
    refs.indices['S&P 500'] = { '2025-12': '100', '2026-01': '120', '2026-02': '90' }
    const br = monthlyEvolution(ledger([]), 'BRL', '2026-01', '2026-02', end, refs)
    expect(br.rows[0].comparisons).toMatchObject({
      IBOV: '0.1',
      CDI: '0.01',
      IPCA: '-0.005',
      'S&P 500': '0.32',
    })
    expect(br.rows[1].comparisons).toMatchObject({ IBOV: '0.21', CDI: '0.0201', IPCA: null })
    const us = monthlyEvolution(ledger([]), 'USD', '2026-01', '2026-02', end, refs)
    expect(us.rows[0].comparisons).toMatchObject({ IBOV: '0', 'S&P 500': '0.2' })
    expect(us.rows[1].comparisons.IBOV).toBe('0.1')
    delete refs.fx['2025-12']
    delete refs.indices.IBOV?.['2025-12']
    const withoutPrior = monthlyEvolution(ledger([]), 'USD', '2026-01', '2026-02', end, refs)
    expect(withoutPrior.rows[0].comparisons).toMatchObject({
      IBOV: null,
      CDI: null,
      IPCA: null,
      IFIX: null,
    })
    expect(withoutPrior.rows[1].comparisons.IBOV).toBeNull()
  })
})
