import { convert, D, div, type Money, times, zero } from './math.ts'
import {
  type Asset,
  type Base,
  cashEventCurrency,
  type EventInput,
  settlementCurrency,
} from './types.ts'

// O replay só completa ausências. Valores históricos explícitos não são sobrescritos.
export function withCashUnits<T extends EventInput>(event: T, asset?: Asset, payer?: Asset): T {
  const nominal = cashEventCurrency(asset, event.type) === event.currency
  const price = nominal && event.price === undefined && event.gross === undefined
  const feePrice =
    event.type !== 'FX_CONVERSION' &&
    event.feePrice === undefined &&
    event.feeAssetId &&
    settlementCurrency(payer) === event.currency &&
    event.fee &&
    new D(event.fee).gt(0)
  if (!price && !feePrice) return event
  return { ...event, ...(price && { price: '1' }), ...(feePrice && { feePrice: '1' }) }
}

export function cashValueError(event: EventInput, asset?: Asset, payer?: Asset) {
  if (
    cashEventCurrency(asset, event.type) === event.currency &&
    ((event.price !== undefined && !new D(event.price).eq(1)) ||
      (event.gross !== undefined && !new D(event.gross).eq(new D(event.quantity).abs())))
  )
    return 'Na própria moeda, o preço do caixa é 1 e o valor bruto corresponde à quantidade.'
  if (
    event.type !== 'FX_CONVERSION' &&
    event.feePrice !== undefined &&
    settlementCurrency(payer) === event.currency &&
    !new D(event.feePrice).eq(1)
  )
    return 'O preço do caixa usado na taxa é 1 na própria moeda.'
}

/** Montantes brutos efetivamente negociados, sem arredondar a perna oposta. */
export function conversionAmount(event: EventInput, base: Base): Money {
  if (event.type !== 'FX_CONVERSION' || !event.toQuantity) return null
  return new D(base === event.currency ? event.quantity : event.toQuantity)
}

export function executedFx(event: EventInput): Money {
  return div(conversionAmount(event, 'BRL'), conversionAmount(event, 'USD'))
}

export function inKindFeeValue(event: EventInput, asset: Asset | undefined, base: Base): Money {
  if (!event.feeAssetId || !event.fee) return zero
  const units = new D(event.fee)
  if (units.isZero()) return zero
  const cash = settlementCurrency(asset)
  if (event.type === 'FX_CONVERSION' && cash) {
    if (cash === base) return units
    return div(times(units, conversionAmount(event, base)), conversionAmount(event, cash))
  }
  const unitValue = event.feePrice ?? (event.feeAssetId === event.assetId ? event.price : undefined)
  return unitValue === undefined ? null : convert(units.mul(unitValue), event.currency, base, event.fx)
}
