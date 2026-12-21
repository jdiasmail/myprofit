import { expect, it } from 'vitest'
import { demo, demoVariantCount, report } from '../src/index.ts'

it('gera apenas posições fictícias de classes diferentes em todas as variantes', () => {
  const compositions = new Set<string>()
  for (let variant = 0; variant < demoVariantCount; variant++) {
    const state = demo('USD', variant)
    expect(state.assets.map((asset) => asset.kind)).toEqual(['Ação', 'ETF', 'Criptomoeda'])
    expect(state.assets.every((asset) => asset.ticker.startsWith('DEMO-'))).toBe(true)
    expect(state.report.positions).toHaveLength(state.assets.length)
    expect(state.report.issues).toEqual([])
    expect(state.email).toBe('')
    compositions.add(state.assets.map((asset) => asset.id).join(','))
  }
  expect(compositions.size).toBe(demoVariantCount)
})

it('reproduz os resultados com os lançamentos e cotações sintéticos, sem alterar o cálculo', () => {
  const { report: initial, ...data } = demo()
  expect(initial.totals).toMatchObject({
    marketValue: '4669.5',
    openCost: '4393',
    realized: '52.5',
    unrealized: '276.5',
  })
  expect(report(data)).toEqual(initial)
  expect(
    report({ ...data, events: data.events.filter((event) => event.type === 'BUY') }).totals,
  ).toMatchObject({ openCost: '5612.5', realized: '0' })
})
