import { Decimal } from 'decimal.js'
import type { Base } from './types.ts'
export const D = Decimal.clone({
  precision: 60,
  rounding: Decimal.ROUND_HALF_EVEN,
  toExpNeg: -60,
  toExpPos: 80,
})
export type Money = Decimal | null
export const zero = new D(0)
export const str = (v: Money) => (v === null ? null : v.toDecimalPlaces(32).toFixed())
export const plus = (a: Money, b: Money) => (a === null || b === null ? null : a.plus(b))
export const minus = (a: Money, b: Money) => (a === null || b === null ? null : a.minus(b))
export const times = (a: Money, b: Money) => (a === null || b === null ? null : a.mul(b))
export const div = (a: Money, b: Money) => (a === null || b === null || b.eq(0) ? null : a.div(b))
export function convert(value: Money, from: Base, to: Base, fx?: string): Money {
  if (!value || from === to || value.eq(0)) return value
  if (!fx) return null
  return from === 'USD' ? value.mul(fx) : value.div(fx)
}
