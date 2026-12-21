import { expect, it } from 'vitest'
import { demo, report } from '../src/index.ts'

it.each([
  ['brasil', ['DEMO-IBOV', 'DEMO-AC1', 'DEMO-FII'], '1274.6', '6373'],
  ['global', ['DEMO-SP500', 'DEMO-GLOBAL', 'DEMO-DIGITAL'], '5595.5', '27977.5'],
  ['diversificada', ['DEMO-IBOV', 'DEMO-FII', 'DEMO-SP500', 'DEMO-CR1'], '3960.5', '19802.5'],
] as const)('reproduz a carteira %s nas duas moedas sem pendências', (portfolio, tickers, usd, brl) => {
  for (const [base, expected] of [
    ['USD', usd],
    ['BRL', brl],
  ] as const) {
    const { report: initial, ...data } = demo(base, portfolio)
    expect(data.assets.map((asset) => asset.ticker)).toEqual(tickers)
    expect(initial.positions).toHaveLength(tickers.length)
    expect(initial.totals.marketValue).toBe(expected)
    expect(initial.issues).toEqual([])
    expect(data.email).toBe('')
    expect(report(data, base)).toEqual(initial)
  }
})

it('reprocessa a carteira Brasil sem as vendas parciais', () => {
  const { report: initial, ...data } = demo('BRL', 'brasil')
  expect(initial.totals).toMatchObject({ openCost: '6055', realized: '97.5', unrealized: '318' })
  expect(
    report({ ...data, events: data.events.filter((event) => event.type === 'BUY') }, 'BRL').totals,
  ).toMatchObject({ openCost: '8215', realized: '0' })
})
