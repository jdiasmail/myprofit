import { expect, it } from 'vitest'
import { asOf, report } from '../src/index.ts'
import { date, ledger, operation, position } from './fixtures.ts'

it('compara saldo e preço médio informados sem reescrever a posição', () => {
  const data = ledger([operation('BUY', '2', '150', { reportedAverage: '120', reportedQuantity: '1' })])
  const r = report(data)
  expect(position(r)).toMatchObject({ quantity: '2', average: '150' })
  expect(r.issues).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ code: 'BALANCE_MISMATCH', impact: '150' }),
      expect.objectContaining({ code: 'AVERAGE_MISMATCH', impact: '60' }),
    ]),
  )
})
it('recorte por data exclui negócios, cotações e composições futuras', () => {
  const data = ledger(
    [
      operation('BUY', '2', '100', { assetId: 'ibit' }),
      operation('SELL', '1', '120', { assetId: 'ibit', at: date(15) }),
    ],
    { ibit: '130' },
  )
  data.holdings = ['0.1', '0.08'].map((value, i) => ({
    value,
    at: date(1 + i * 10),
    source: 'teste',
    mode: 'UNITS',
    fundId: 'ibit',
    underlyingId: 'btc',
  }))
  const r = report(asOf(data, date(5)))
  expect(position(r, 'ibit')).toMatchObject({ quantity: '2', price: null, realized: '0' })
  expect(r.exposures.find((e) => e.assetId === 'btc')?.quantity).toBe('0.2')
})
