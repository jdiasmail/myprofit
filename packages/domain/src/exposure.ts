import { D, div, type Money, minus, plus, str, times, zero } from './math.ts'
import type { Exposure, Holding, Issue, Position } from './types.ts'

function numberOf(value: string | null) {
  return value === null ? null : new D(value)
}
// The key is a pair, not just the fund: each holding has its own effective dates.
export function exposures(
  holdings: Holding[],
  positions: Position[],
  byAccount: Position[],
  market: Map<string, Money>,
  nav: Map<string, Money>,
  total: string | null,
  issues: Issue[],
): Exposure[] {
  const edges = new Map<string, Map<string, Holding>>()
  for (const h of holdings) {
    const children = edges.get(h.fundId) ?? new Map<string, Holding>()
    const last = children.get(h.underlyingId)
    if (!last || Date.parse(last.at) <= Date.parse(h.at)) children.set(h.underlyingId, h)
    edges.set(h.fundId, children)
  }
  type Part = { quantity: Money; positive: Money; share: Money; p: Position }
  const targets = new Map<string, Map<string, Part>>()
  const warned = new Set<string>()
  function warn(id: string, message: string) {
    if (warned.has(id)) return
    warned.add(id)
    issues.push({
      assetId: id,
      code: 'EXPOSURE',
      severity: 'high',
      message,
      suggestion: 'Confira composição, data e cotações do fundo.',
      eventIds: [],
      impact: null,
    })
  }
  for (const p of positions) {
    const positive = byAccount
      .filter((b) => b.assetId === p.assetId && new D(b.quantity).gt(0))
      .reduce((q, b) => q.plus(b.quantity), zero)
    let steps = 0
    function walk(id: string, factor: Money, share: Money, path: Set<string>) {
      if (++steps > 4096 || path.size >= 32 || path.has(id)) {
        warn(p.assetId, 'Ciclo ou excesso de ramificações na composição')
        return
      }
      const parts = targets.get(id) ?? new Map<string, Part>()
      const part = parts.get(p.assetId) ?? { quantity: zero, positive: zero, share: zero, p }
      part.quantity = plus(part.quantity, times(factor, new D(p.quantity)))
      part.positive = plus(part.positive, times(factor, positive))
      part.share = plus(part.share, share)
      parts.set(p.assetId, part)
      targets.set(id, parts)
      const children = edges.get(id)
      if (!children) return
      const active = Array.from(children.values()).filter((h) => !new D(h.value).isZero())
      if (
        active
          .filter((h) => h.mode === 'WEIGHT')
          .reduce((s, h) => s.plus(h.value), zero)
          .gt(1)
      ) {
        warn(id, 'Pesos do fundo excedem 100%')
        return
      }
      path.add(id)
      for (const h of active) {
        const value = new D(h.value)
        const parentPrice = nav.get(id) ?? market.get(id) ?? null
        const childPrice = market.get(h.underlyingId) ?? null
        const units = h.mode === 'WEIGHT' ? div(times(value, parentPrice), childPrice) : value
        const allocation =
          h.mode === 'WEIGHT'
            ? value
            : active.length === 1
              ? new D(1)
              : div(times(value, childPrice), parentPrice)
        if (units === null || allocation === null) warn(id, 'Faltam preços para decompor a exposição')
        walk(h.underlyingId, times(factor, units), times(share, allocation), path)
      }
      path.delete(id)
    }
    walk(p.assetId, new D(1), new D(1), new Set())
  }
  const result: Exposure[] = []
  for (const [assetId, sources] of targets) {
    const parts = Array.from(sources.values())
    if (parts.some((s) => s.quantity === null || s.positive === null || warned.has(s.p.assetId)))
      continue
    const quantity = parts.reduce((s, t) => s.plus(t.quantity ?? zero), zero)
    const positiveQuantity = parts.reduce((s, t) => s.plus(t.positive ?? zero), zero)
    function sum(fn: (p: Position) => Money) {
      return parts.reduce<Money>((s, t) => plus(s, times(t.share, fn(t.p))), zero)
    }
    const cost = sum((p) => numberOf(p.cost))
    const realized = sum((p) => numberOf(p.realized))
    const accrued = sum((p) =>
      minus(
        minus(plus(numberOf(p.realized), numberOf(p.income)), numberOf(p.tax)),
        numberOf(p.expenses),
      ),
    )
    const marketValue = sum((p) => numberOf(p.marketValue))
    const navValue = sum((p) =>
      p.assetId === assetId
        ? numberOf(p.marketValue)
        : times(new D(p.quantity), nav.get(p.assetId) ?? null),
    )
    const underlyingValue = times(quantity, market.get(assetId) ?? null)
    result.push({
      assetId,
      quantity: quantity.toFixed(),
      positiveQuantity: positiveQuantity.toFixed(),
      cost: str(cost),
      realized: str(realized),
      average: quantity.gt(0) ? str(div(cost, quantity)) : null,
      breakEven:
        quantity.gt(0) && !parts.some(({ p }) => p.partialHistory)
          ? str(div(minus(cost, accrued), quantity))
          : null,
      marketValue: str(marketValue),
      nav: str(navValue),
      underlyingValue: str(underlyingValue),
      weight: str(div(underlyingValue, numberOf(total))),
      components: parts.map((t) => ({
        assetId: t.p.assetId,
        quantity: str(t.quantity) ?? '0',
        positiveQuantity: str(t.positive) ?? '0',
      })),
    })
  }
  return result
}
