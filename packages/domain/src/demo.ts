import { report } from './accounting.ts'
import type { Base, Data, State } from './types.ts'

const source = 'Demonstração fictícia'

const groups = [
  {
    kind: 'Ação',
    accountId: 'demo-investimentos',
    quantity: '40',
    sellQuantity: '10',
    options: [
      { ticker: 'DEMO-AC1', name: 'Aurora Energia', buy: '48.50', sell: '53.25', mark: '55.10' },
      { ticker: 'DEMO-AC2', name: 'Horizonte Digital', buy: '76.20', sell: '81.10', mark: '79.45' },
    ],
  },
  {
    kind: 'ETF',
    accountId: 'demo-investimentos',
    quantity: '25',
    sellQuantity: '5',
    options: [
      { ticker: 'DEMO-ETF1', name: 'Índice Global', buy: '86.75', sell: '91.30', mark: '95.40' },
      {
        ticker: 'DEMO-ETF2',
        name: 'Índice de Infraestrutura',
        buy: '68.40',
        sell: '64.10',
        mark: '65.20',
      },
    ],
  },
  {
    kind: 'Criptomoeda',
    accountId: 'demo-digitais',
    quantity: '12.5',
    sellQuantity: '2.5',
    options: [
      { ticker: 'DEMO-CR1', name: 'Órbita', buy: '120.30', sell: '113.20', mark: '110.85' },
      { ticker: 'DEMO-CR2', name: 'Nébula', buy: '94.60', sell: '97.15', mark: '102.50' },
    ],
  },
]

export const demoVariantCount = 2 ** groups.length

// O sorteio é externo ao domínio. A mesma variante produz o mesmo extrato e replay.
export function demo(base: Base = 'USD', variant = 0): State {
  const data: Data = {
    assets: [],
    accounts: [
      { id: 'demo-investimentos', name: 'Investimentos', broker: 'Corretora fictícia' },
      { id: 'demo-digitais', name: 'Ativos digitais', broker: 'Exchange fictícia' },
    ],
    events: [],
    prices: [],
    holdings: [],
  }
  for (const [index, group] of groups.entries()) {
    const { ticker, name, buy, sell, mark } = group.options[(variant >> index) & 1]
    const assetId = ticker.toLowerCase()
    data.assets.push({
      id: assetId,
      ticker,
      name,
      kind: group.kind,
      market: 'Simulado',
      currency: 'USD',
    })
    const entry = { accountId: group.accountId, assetId, currency: 'USD', fee: '0', source } as const
    data.events.push(
      {
        ...entry,
        id: `${assetId}-buy`,
        type: 'BUY',
        at: '2000-01-01T00:00:00.000Z',
        quantity: group.quantity,
        price: buy,
      },
      {
        ...entry,
        id: `${assetId}-sell`,
        type: 'SELL',
        at: '2000-02-01T00:00:00.000Z',
        quantity: group.sellQuantity,
        price: sell,
      },
    )
    data.prices.push({ assetId, currency: 'USD', at: '2000-03-01T00:00:00.000Z', price: mark, source })
  }
  data.events.sort((a, b) => a.at.localeCompare(b.at))
  return { ...data, email: '', report: report(data, base) }
}
