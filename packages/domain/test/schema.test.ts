import { describe, expect, it } from 'vitest'
import { eventSchema, holdingSchema, priceSchema } from '../src/schema.ts'
import { date, operation as op } from './fixtures.ts'

const at = date(1)
const base = { source: 'test', at }
describe('Validação de dados financeiros', () => {
  it.each(['abc', '', '1,50', '1e-7', 'NaN', 'Infinity', '0xFF', '0.0000000000000000000000001'])(
    'recusa %j sem lançar falha interna de decimal',
    (invalid) => {
      expect(eventSchema.safeParse(op('BUY', invalid, '1', { at })).success).toBe(false)
      expect(
        priceSchema.safeParse({ ...base, assetId: 'btc', currency: 'USD', price: invalid }).success,
      ).toBe(false)
      expect(
        holdingSchema.safeParse({
          ...base,
          fundId: 'ibit',
          underlyingId: 'btc',
          mode: 'WEIGHT',
          value: invalid,
        }).success,
      ).toBe(false)
    },
  )
  it.each([
    op('BUY', '0', '1'),
    op('SELL', '-1', '1'),
    op('BUY', '2', '10', { fx: '0' }),
    op('BUY', '2', '10', { fee: '-1' }),
    op('TRANSFER', '1'),
    op('TRANSFER', '1', undefined, { toAccountId: 'cb' }),
    op('SWAP', '1', undefined, { toAssetId: 'btc', toQuantity: '2' }),
    op('SWAP', '1', undefined, { toAssetId: 'sol' }),
    op('SPLIT', '0.5'),
    op('REVERSE_SPLIT', '2'),
    op('ADJUSTMENT', '-1', undefined, { note: ' ' }),
  ])('bloqueia lançamento inválido: $type $quantity', (event) => {
    expect(eventSchema.safeParse({ ...event, at }).success).toBe(false)
  })
  it('normaliza fuso antes da ordenação cronológica', () => {
    const e = eventSchema.parse(op('BUY', '1', '10', { at: '2025-01-01T09:00:00-03:00' }))
    expect(e.at).toBe(at)
  })
})
