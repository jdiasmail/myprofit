import type { Decimal } from 'decimal.js'
import { D, div, str, zero } from './math.ts'
import type { Point, Report } from './types.ts'

const year = 365 * 86400000
const one = new D(1)
// Conventional dated cash flows only: ambiguous multiple sign changes are not solved.
function xirr(flows: { time: number; cash: Decimal }[]) {
  const nonzero = flows.filter((f) => !f.cash.isZero())
  if (!nonzero.length || nonzero[0].cash.gte(0) || nonzero.at(-1)?.cash.lte(0)) return null
  let positive = false
  for (const f of nonzero) {
    if (f.cash.gt(0)) positive = true
    else if (positive) return null
  }
  let low = new D('-0.99999999'),
    high = new D('10000')
  const pv = (r: Decimal) =>
    nonzero.reduce(
      (s, f) => s.plus(f.cash.div(one.plus(r).pow(new D(f.time - nonzero[0].time).div(year)))),
      zero,
    )
  if (pv(low).lt(0) || pv(high).gt(0)) return null
  for (let i = 0; i < 90; i++) {
    const mid = low.plus(high).div(2)
    if (pv(mid).gt(0)) low = mid
    else high = mid
  }
  return high.toDecimalPlaces(16)
}
export function performance(points: Point[], riskFree = '0'): Report['performance'] {
  const result: Report['performance'] = {
    nominal: null,
    twr: null,
    xirr: null,
    cagr: null,
    drawdown: null,
    maxDrawdown: null,
    volatility: null,
    sharpe: null,
  }
  if (points.length < 2 || points.some((p) => p.value === null || p.contributions === null))
    return result
  const rows = points.map((p) => ({
    time: Date.parse(p.at),
    value: new D(p.value ?? 0),
    capital: new D(p.contributions ?? 0),
  }))
  const first = rows[0],
    last = rows[rows.length - 1]
  if (!first.value.gt(0) || last.time <= first.time) return result
  let index = one,
    peak = one,
    worst = zero,
    daily = true,
    additional = false
  const returns: Decimal[] = []
  const flows = [{ time: first.time, cash: first.value.neg() }]
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i],
      prev = rows[i - 1]
    const flow = r.capital.minus(prev.capital)
    if (!flow.isZero()) additional = true
    if (!prev.value.gt(0) || r.time <= prev.time) return result
    const factor = r.value.minus(flow).div(prev.value)
    if (factor.lt(0)) return result
    if (r.time - prev.time !== 86400000) daily = false
    returns.push(factor.minus(1))
    flows.push({ time: r.time, cash: flow.neg() })
    index = index.mul(factor)
    peak = D.max(index, peak)
    const drawdown = index.div(peak).minus(1)
    worst = D.min(worst, drawdown)
    result.drawdown = str(drawdown)
  }
  flows[flows.length - 1].cash = flows[flows.length - 1].cash.plus(last.value)
  result.twr = str(index.minus(1))
  result.nominal = str(last.value.minus(last.capital.minus(first.capital)).div(first.value).minus(1))
  result.xirr = str(xirr(flows))
  result.maxDrawdown = str(worst)
  if (!additional && last.time - first.time >= year)
    result.cagr = str(index.pow(new D(year).div(last.time - first.time)).minus(1))
  if (daily && returns.length >= 2) {
    const avg = returns.reduce((a, b) => a.plus(b), zero).div(returns.length)
    const vol = returns
      .reduce((s, r) => s.plus(r.minus(avg).pow(2)), zero)
      .div(returns.length - 1)
      .mul(365)
      .sqrt()
    result.volatility = str(vol)
    result.sharpe = str(div(avg.mul(365).minus(riskFree), vol))
  }
  return result
}
