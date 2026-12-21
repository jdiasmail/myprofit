import type { Asset, Event } from '@carteira/domain'
import { expect, it, vi } from 'vitest'
import { createHistory } from '../src/evolution.ts'
import { createPtax } from '../src/ptax.ts'

const now = new Date('2026-02-25T18:00:00Z')
const one: Asset = {
  id: 'privado',
  name: 'Nome privado',
  ticker: 'TEST',
  market: 'XNAS',
  catalogId: 'us:XNAS:TEST',
  kind: 'Ação internacional',
  identifiers: { nasdaq: 'TEST' },
  currency: 'USD',
}
const dataset = (a: Asset) => ({
  assets: [a],
  events: [
    {
      type: 'BUY',
      assetId: a.id,
      at: '2026-01-02T16:00:00Z',
      accountId: 'conta-privada',
      currency: 'USD',
      quantity: '987.65',
      source: 'Teste',
      id: 'op-privada',
    } satisfies Event,
  ],
})
function provider() {
  const ptax = createPtax(async () => [], {
    now: () => now,
    fetch: async () => Response.json({ value: [] }),
  })
  return ptax
}
it('confere identidade, guarda apenas dados públicos em cache e usa close não ajustado por dividendos', async () => {
  const fetcher = vi.fn<typeof fetch>(async (url) => {
    const u = new URL(url.toString())
    if (u.hostname === 'api.bcb.gov.br') return Response.json([{ data: '01/01/2026', valor: '1.03' }])
    if (u.hostname === 'sistemaswebb3-listados.b3.com.br')
      return Response.json([{ month: 1, year: 2026, indexClosingRate: 101 }])
    const isIndex = u.pathname.endsWith('GSPC')
    return Response.json({
      chart: {
        error: null,
        result: [
          {
            meta: {
              symbol: isIndex ? '^GSPC' : 'TEST',
              currency: 'USD',
              exchangeName: isIndex ? 'SNP' : 'NMS',
              instrumentType: isIndex ? 'INDEX' : 'EQUITY',
            },
            timestamp: [1767636000, 1769796000, 1770314400],
            indicators: { quote: [{ close: [21, 22, 24] }], adjclose: [{ adjclose: [2, 2, 2] }] },
            events: {
              dividends: { a: { date: 1769796000, amount: 0.25 } },
              splits: { b: { date: 1770314400, numerator: 2, denominator: 1 } },
            },
          },
        ],
      },
    })
  })
  const load = createHistory(provider(), fetcher)
  const first = await load(dataset(one), '2026-01', '2026-02', now)
  expect(first.prices.map((p) => p.price)).toEqual(['44', '24'])
  expect(first.distributions).toMatchObject([{ perUnit: '0.5', assetId: 'privado' }])
  expect(first.indices.CDI?.['2026-01']).toBe('1.03')
  expect(first.indices.IFIX?.['2026-01']).toBe('101')
  const calls = fetcher.mock.calls.length
  const second = await load(dataset({ ...one, id: 'outro' }), '2026-01', '2026-02', now)
  expect(fetcher).toHaveBeenCalledTimes(calls)
  expect(second.prices.every((p) => p.assetId === 'outro')).toBe(true)
  expect(second.distributions[0].assetId).toBe('outro')
  expect(fetcher.mock.calls.map(([url]) => String(url)).join(' ')).not.toMatch(/privad|987\.65|outro/)
  const manual = await load(dataset({ ...one, catalogId: undefined }), '2026-01', '2026-02', now)
  expect(manual.prices).toHaveLength(0)
  expect(manual.distributions).toHaveLength(0)
})
it('isola falha das séries externas e não aceita símbolo ou mercado divergente', async () => {
  const load = createHistory(provider(), async () =>
    Response.json({
      chart: {
        error: null,
        result: [
          {
            meta: { symbol: 'OUTRO', currency: 'USD', exchangeName: 'NMS', instrumentType: 'EQUITY' },
            timestamp: [1769796000],
            indicators: { quote: [{ close: [2] }] },
          },
        ],
      },
    }),
  )
  const refs = await load(dataset(one), '2026-01', '2026-02', now)
  expect(refs.prices).toHaveLength(0)
  expect(refs.warnings.length).toBeGreaterThan(0)
  expect(refs.indices).toEqual({})
})
