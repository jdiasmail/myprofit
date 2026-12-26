export type Base = 'USD' | 'BRL'
export type Asset = {
  id: string
  ticker: string
  name: string
  kind: string
  currency: string
  market: string
  identifiers?: Record<string, string>
  catalogId?: string
}
export type Account = { id: string; name: string; broker: string }
export function isSettlementAsset(asset: Asset, currency: string) {
  return (
    ['Caixa', 'Moeda fiduciária', 'FIAT', 'CASH'].includes(asset.kind) && asset.currency === currency
  )
}
export function settlementCurrency(asset: Asset | undefined): Base | undefined {
  if (!asset || (asset.currency !== 'USD' && asset.currency !== 'BRL')) return undefined
  return isSettlementAsset(asset, asset.currency) ? asset.currency : undefined
}

export function cashEventCurrency(asset: Asset | undefined, type: string) {
  if (
    ![
      'BUY',
      'SELL',
      'DEPOSIT',
      'WITHDRAWAL',
      'OPENING_BALANCE',
      'ADJUSTMENT',
      'DIVIDEND',
      'INTEREST',
      'FEE',
      'TAX',
    ].includes(type)
  )
    return undefined
  return settlementCurrency(asset)
}
export const eventTypes = [
  'BUY',
  'SELL',
  'SWAP',
  'FX_CONVERSION',
  'DEPOSIT',
  'WITHDRAWAL',
  'TRANSFER',
  'FEE',
  'DIVIDEND',
  'INTEREST',
  'STAKING_REWARD',
  'AIRDROP',
  'SPLIT',
  'REVERSE_SPLIT',
  'STOCK_DIVIDEND',
  'CORPORATE_ACTION',
  'TAX',
  'ADJUSTMENT',
  'OPTION_EXERCISE',
  'OPTION_EXPIRATION',
  'OPENING_BALANCE',
] as const
export type EventInput = {
  type: (typeof eventTypes)[number]
  at: string
  accountId: string
  assetId: string
  quantity: string
  currency: Base
  price?: string
  gross?: string
  fx?: string
  fee?: string | null
  feeAssetId?: string
  feePrice?: string
  toAccountId?: string
  toAssetId?: string
  toQuantity?: string
  externalId?: string
  reportedQuantity?: string
  reportedAverage?: string
  note?: string
  metadata?: Record<string, string>
}
export type Event = EventInput & { id: string; source: string }
export type PtaxReference = {
  buy: string
  sell: string
  effectiveDate: string
  quotedAt: string
  collectedAt: string
  bulletin: 'Fechamento'
  source: 'BCB/PTAX'
  quality: 'CONFIRMED'
  side: 'buy' | 'sell'
  requestedDate: string
  brlPerUsd: string
  previous: boolean
}
export type Price = {
  assetId: string
  at: string
  price: string
  currency: Base
  fx?: string
  fxReference?: PtaxReference
  source: string
  kind?: 'MARKET' | 'NAV'
  quality?: 'CONFIRMED' | 'ESTIMATED'
  delayMinutes?: number
}
export type AutomaticQuote = {
  marketClosed?: boolean
  assetId: string
  at: string
  collectedAt: string
  source: string
  usd: string | null
  brl: string | null
  fxReference?: PtaxReference
  stale: boolean
}
export type Holding = {
  fundId: string
  underlyingId: string
  at: string
  source: string
  mode: 'UNITS' | 'WEIGHT' | 'DELTA'
  value: string
}
export type Data = {
  assets: Asset[]
  accounts: Account[]
  events: Event[]
  prices: Price[]
  holdings: Holding[]
  marketQuotes?: AutomaticQuote[]
  displayFx?: Record<string, PtaxReference>
}
export type Issue = {
  code: string
  severity: 'high' | 'medium' | 'low'
  message: string
  suggestion: string
  assetId: string
  accountId?: string
  eventIds: string[]
  impact: string | null
}
export type Metrics = {
  quantity: string
  cost: string | null
  average: string | null
  historicalBuy: string | null
  historicalSell: string | null
  bought: string | null
  sold: string | null
  buyQuantity: string
  sellQuantity: string
  net: string | null
  realized: string | null
  unrealized: string | null
  unrealizedRatio: string | null
  income: string | null
  expenses: string | null
  tax: string | null
  result: string | null
  historicalCost: string | null
  resultRatio: string | null
  breakEven: string | null
  marketValue: string | null
  price: string | null
}
export type Position = Metrics & {
  assetId: string
  accountId?: string
  cycle: number
  partialHistory: boolean
}
export type Exposure = {
  assetId: string
  quantity: string
  positiveQuantity: string
  cost: string | null
  average: string | null
  breakEven: string | null
  realized: string | null
  marketValue: string | null
  nav: string | null
  underlyingValue: string | null
  weight: string | null
  components: { assetId: string; quantity: string; positiveQuantity: string }[]
}
export type Point = { at: string; value: string | null; contributions: string | null }
export type Trade = {
  accrued: string | null
  bought: string | null
  sold: string | null
  eventId: string
  assetId: string
  accountId: string
  cycle: number
  at: string
  realized: string | null
  eventRealized?: string | null
  releasedCost?: string | null
  quantity: string
  cost: string | null
  average: string | null
  breakEven: string | null
  gross: string | null
  net: string | null
  usd: string | null
  brl: string | null
}
export type Report = {
  base: Base
  version: string
  appliedMarketQuotes?: AutomaticQuote[]
  positions: Position[]
  byAccount: Position[]
  exposures: Exposure[]
  issues: Issue[]
  history: Point[]
  trades: Trade[]
  totals: {
    marketValue: string | null
    contributions: string | null
    grossInputs: string | null
    resultRatio: string | null
    openCost: string | null
    unrealizedRatio: string | null
    net: string | null
    realized: string | null
    unrealized: string | null
    result: string | null
    income: string | null
    expenses: string | null
    tax: string | null
  }
  performance: Record<
    'nominal' | 'twr' | 'xirr' | 'cagr' | 'drawdown' | 'maxDrawdown' | 'volatility' | 'sharpe',
    string | null
  >
}
export type State = Data & { email: string; report: Report }
