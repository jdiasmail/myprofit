import { Decimal } from 'decimal.js'
import { expect } from 'vitest'
import type { Data, Event, EventInput, Price, Report } from '../src/types.ts'

export function operation(
  type: EventInput['type'],
  quantity: string,
  price?: string,
  other: Partial<EventInput> = {},
): EventInput {
  return {
    type,
    quantity,
    price,
    assetId: 'btc',
    accountId: 'cb',
    at: '',
    currency: 'USD',
    fee: '0',
    ...other,
  }
}

export const date = (day: number) => `2025-01-${String(day).padStart(2, '0')}T12:00:00.000Z`

export function ledger(entries: EventInput[], quotes: Record<string, string> = {}): Data {
  const events: Event[] = entries.map((entry, i) => ({
    ...entry,
    id: `event-${i}`,
    source: 'test',
    at: entry.at || date(i + 1),
  }))
  const prices: Price[] = Object.entries(quotes).map(([assetId, price]) => ({
    assetId,
    price,
    at: date(25),
    source: 'test',
    currency: 'USD',
  }))
  return {
    assets: ['btc', 'ibit', 'sol', 'bnb', 'fund'].map((id) => ({
      id,
      name: id,
      ticker: id.toUpperCase(),
      kind: id === 'ibit' || id === 'fund' ? 'ETF' : 'CRYPTO',
      currency: 'USD',
      market: 'US',
    })),
    accounts: ['cb', 'bin', 'by'].map((id) => ({ id, name: id, broker: id })),
    events,
    prices,
    holdings: [],
  }
}

export function position(r: Report, assetId = 'btc', accountId?: string) {
  const p = (accountId ? r.byAccount : r.positions).find(
    (p) => p.assetId === assetId && (!accountId || p.accountId === accountId),
  )
  if (!p) throw new Error(`Posição ausente: ${assetId}/${accountId ?? 'global'}`)
  return p
}

export function exposure(r: Report, assetId = 'btc') {
  const e = r.exposures.find((e) => e.assetId === assetId)
  if (!e) throw new Error(`Exposição ausente: ${assetId}`)
  return e
}

export function amount(actual: string | null, expected: string) {
  expect(actual).not.toBeNull()
  // A precisão da referência determina a escala comparada, sem converter para Number.
  expect(new Decimal(actual as string).toFixed(expected.split('.')[1]?.length ?? 0)).toBe(expected)
}
