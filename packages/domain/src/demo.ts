import { report } from './accounting.ts'
import type { Base, Data, State } from './types.ts'

export const demoPortfolios = {
  brasil: 'Brasil · Ibovespa, ações e FIIs',
  global: 'Global · ETFs e ações',
  diversificada: 'Diversificada · Brasil, exterior e cripto',
} as const

export type DemoPortfolio = keyof typeof demoPortfolios

const assets = {
  ibov: {
    ticker: 'DEMO-IBOV',
    name: 'ETF simulado de Ibovespa',
    kind: 'ETF',
    currency: 'BRL',
    market: 'B3',
    quantity: '25',
    sellQuantity: '5',
    buy: '125',
    sell: '129',
    mark: '134',
  },
  energia: {
    ticker: 'DEMO-AC1',
    name: 'Aurora Energia',
    kind: 'Ação',
    currency: 'BRL',
    market: 'B3',
    quantity: '40',
    sellQuantity: '10',
    buy: '48.50',
    sell: '53.25',
    mark: '55.10',
  },
  imoveis: {
    ticker: 'DEMO-FII',
    name: 'Fundo Imobiliário Horizonte',
    kind: 'FII',
    currency: 'BRL',
    market: 'B3',
    quantity: '30',
    sellQuantity: '10',
    buy: '105',
    sell: '108',
    mark: '102',
  },
  sp500: {
    ticker: 'DEMO-SP500',
    name: 'ETF simulado de S&P 500',
    kind: 'ETF',
    currency: 'USD',
    market: 'EUA',
    quantity: '25',
    sellQuantity: '5',
    buy: '86.75',
    sell: '91.30',
    mark: '95.40',
  },
  global: {
    ticker: 'DEMO-GLOBAL',
    name: 'ETF simulado de ações internacionais',
    kind: 'ETF',
    currency: 'USD',
    market: 'EUA',
    quantity: '24',
    sellQuantity: '4',
    buy: '68.40',
    sell: '64.10',
    mark: '65.20',
  },
  digital: {
    ticker: 'DEMO-DIGITAL',
    name: 'Meridiano Digital',
    kind: 'Ação',
    currency: 'USD',
    market: 'EUA',
    quantity: '40',
    sellQuantity: '10',
    buy: '76.20',
    sell: '81.10',
    mark: '79.45',
  },
  orbita: {
    ticker: 'DEMO-CR1',
    name: 'Órbita',
    kind: 'Criptomoeda',
    currency: 'USD',
    market: 'Global',
    quantity: '12.5',
    sellQuantity: '2.5',
    buy: '120.30',
    sell: '113.20',
    mark: '110.85',
  },
} as const

const compositions = {
  brasil: [assets.ibov, assets.energia, assets.imoveis],
  global: [assets.sp500, assets.global, assets.digital],
  diversificada: [assets.ibov, assets.imoveis, assets.sp500, assets.orbita],
} satisfies Record<DemoPortfolio, readonly (typeof assets)[keyof typeof assets][]>

const source = 'Demonstração fictícia (preços e câmbio simulados)'
const fx = '5.00'

export function demo(base: Base = 'USD', portfolio: DemoPortfolio = 'brasil'): State {
  const data: Data = { assets: [], accounts: [], events: [], prices: [], holdings: [] }
  for (const {
    ticker,
    name,
    kind,
    currency,
    market,
    quantity,
    sellQuantity,
    buy,
    sell,
    mark,
  } of compositions[portfolio]) {
    const assetId = ticker.toLowerCase()
    const accountId = `demo-${market.toLowerCase()}`
    if (!data.accounts.some((account) => account.id === accountId)) {
      data.accounts.push({ id: accountId, name: market, broker: 'Corretora fictícia' })
    }
    data.assets.push({ id: assetId, ticker, name, kind, market, currency })
    const entry = { accountId, assetId, currency, fee: '0', source, fx }
    data.events.push(
      {
        ...entry,
        id: `${assetId}-buy`,
        type: 'BUY',
        at: '2000-01-01T00:00:00.000Z',
        quantity,
        price: buy,
      },
      {
        ...entry,
        id: `${assetId}-sell`,
        type: 'SELL',
        at: '2000-02-01T00:00:00.000Z',
        quantity: sellQuantity,
        price: sell,
      },
    )
    data.prices.push({ assetId, currency, at: '2000-03-01T00:00:00.000Z', price: mark, source, fx })
  }
  data.events.sort((a, b) => a.at.localeCompare(b.at))
  return { ...data, email: '', report: report(data, base) }
}
