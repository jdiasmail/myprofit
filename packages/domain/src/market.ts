import { convert, D, str } from './math.ts'
import type { Asset, Base, Data, EventInput, Holding, Price } from './types.ts'

export type Window = { from: string; through: string }
export interface PriceProvider {
  prices(asset: Asset, period: Window): Promise<Price[]>
}
export interface FxProvider {
  rates(period: Window): Promise<
    {
      at: string
      brlPerUsd: string
      source: string
      quality: 'CONFIRMED' | 'ESTIMATED'
      delayMinutes?: number
    }[]
  >
}
export function convertReference(amount: string, from: Base, brlPerUsd?: string) {
  const to = from === 'USD' ? 'BRL' : 'USD'
  return { amount, from, to, value: brlPerUsd ? str(convert(new D(amount), from, to, brlPerUsd)) : null }
}

export interface CompositionProvider {
  holdings(fund: Asset, period: Window): Promise<Holding[]>
}
export interface IssuerProvider {
  // Proposals only: never post to a user's ledger without review.
  dividends(asset: Asset, period: Window): Promise<EventInput[]>
  corporateActions(asset: Asset, period: Window): Promise<EventInput[]>
}

// A valuation date cuts every time series, not just transactions. An entry
// recorded later with an earlier effective date belongs in the restated view.
export function asOf(data: Data, through: string): Data {
  const end = Date.parse(through)
  if (!Number.isFinite(end)) throw new RangeError('Data de referência inválida')
  const included = (row: { at: string }) => Date.parse(row.at) <= end
  return {
    ...data,
    events: data.events.filter(included),
    prices: data.prices.filter(included),
    ...(data.marketQuotes && { marketQuotes: data.marketQuotes.filter(included) }),
    holdings: data.holdings.filter(included),
  }
}

// Somente para a projeção gerencial. O registro e o câmbio executado têm precedência.
export function displayRate(row: EventInput | Price, base: Base, refs: Data['displayFx']) {
  if (row.fx || row.currency === base || ('type' in row && row.type === 'FX_CONVERSION')) return row.fx
  return refs?.[row.at]?.brlPerUsd
}
