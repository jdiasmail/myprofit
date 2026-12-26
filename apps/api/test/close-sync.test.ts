import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sql } from 'drizzle-orm'
import { expect, it, vi } from 'vitest'
import { createApi } from '../src/api.ts'
import { seedCatalog } from '../src/catalog-refresh.ts'
import { createCloseSync } from '../src/close-sync.ts'
import { dailySeries } from '../src/daily-series.ts'
import { openDatabase } from '../src/db.ts'
import { equityOpen } from '../src/equity-quotes.ts'
import { lastSession } from '../src/sessions.ts'

it('respeita feriados, sábado cripto e a margem de publicação do dia UTC', async () => {
  expect(equityOpen(new Date('2026-02-18T15:00Z'), true)).toBe(false)
  expect(equityOpen(new Date('2026-02-18T16:00Z'), true)).toBe(true)
  expect(equityOpen(new Date('2026-11-27T18:01Z'))).toBe(false)
  expect(equityOpen(new Date('2026-11-27T20:30Z'), true)).toBe(true)
  expect(lastSession(new Date('2026-02-18T12:00Z'), 'B3')).toBe('2026-02-13')
  expect(lastSession(new Date('2026-07-06T12:00Z'), 'US')).toBe('2026-07-02')
  expect(lastSession(new Date('2026-07-06T00:10Z'), 'CRYPTO')).toBe('2026-07-04')
  const now = new Date('2026-07-06T01:00Z')
  const series = await dailySeries(
    {
      now,
      fetch: async () =>
        Response.json({
          prices: [
            [Date.parse('2026-07-05T00:00Z'), '0.99999999999999999999'],
            [Date.parse('2026-07-06T00:00Z'), '1.02'],
            [Date.parse('2026-07-06T00:30Z'), '9'],
            [Date.parse('2026-07-07T00:00Z'), '8'],
          ],
        }),
    },
    { market: 'CoinGecko', symbol: 'fixture', kind: 'COIN', currency: 'USD' },
  )
  expect(Object.values(series.prices)).toEqual([
    { date: '2026-07-04', price: '0.99999999999999999999' },
    { date: '2026-07-05', price: '1.02' },
  ])
})

it('retoma após desligamento, repara lacuna interna, preserva divergência, isola e reproduz sem rede', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'vertice-test-'))
  let db = await openDatabase({ directory })
  let now = new Date('2026-01-31T12:00:00Z')
  let fail = false
  let revised = false
  const historyFetch = vi.fn<typeof fetch>(async (url) => {
    if (fail || !String(url).includes('/chart/SLV')) return new Response(null, { status: 503 })
    return Response.json({
      chart: {
        error: null,
        result: [
          {
            meta: { symbol: 'SLV', exchangeName: 'PCX', currency: 'USD', instrumentType: 'ETF' },
            timestamp: ['01-30', '01-31', '02-02', '02-03', '02-04'].map(
              (d) => Date.parse(`2026-${d}T15:00Z`) / 1000,
            ),
            indicators: {
              quote: [
                { close: [revised ? '99' : '11.123456789012345678', 88, revised ? '12' : null, 13, 15] },
              ],
            },
          },
        ],
      },
    })
  })
  const options = {
    historyFetch,
    historyNow: () => now,
    ptax: { fetch: async () => new Response(null, { status: 503 }) },
  }
  let api = await createApi(db, options)
  try {
    await seedCatalog(db)
    async function register() {
      const login = await api.inject({
        method: 'POST',
        url: '/api/register',
        payload: { email: `${randomUUID()}@example.com`, password: randomUUID() },
      })
      return { [login.cookies[0].name]: login.cookies[0].value }
    }
    const cookies = await register()
    const other = await register()
    async function post(path: string, payload: object) {
      const r = await api.inject({ method: 'POST', url: `/api/${path}`, payload, cookies })
      expect(r.statusCode, r.body).toBe(200)
      return r.json()
    }
    const { id: assetId } = await post('catalog/link', { id: 'us:ARCX:SLV' })
    const { id: accountId } = await post('accounts', { broker: 'Teste', name: 'Teste' })
    await post('events', {
      assetId,
      accountId,
      at: '2026-01-30T16:00:00Z',
      type: 'BUY',
      quantity: '2',
      price: '10',
      fee: '0',
      currency: 'USD',
    })
    const get = async (url: string) => (await api.inject({ url, cookies })).json()
    const days = () => get(`/api/closes?assetId=${assetId}`)
    const before = await get('/api/state')
    expect((await api.inject('/api/closes')).statusCode).toBe(401)
    expect(
      (await api.inject({ cookies: other, url: `/api/closes?assetId=${assetId}` })).statusCode,
    ).toBe(404)
    expect((await api.inject({ cookies: other, url: '/api/closes' })).json()).toEqual({ items: [] })
    const service = createCloseSync(db, options)
    await Promise.all([service.run(), service.run()])
    await service.drain()
    expect(historyFetch).toHaveBeenCalledTimes(1)
    expect((await days()).days).toMatchObject([
      { date: '2026-01-30', price: '11.123456789012345678', origin: 'DAILY' },
    ])
    await service.stop()
    await api.close()
    await db.close()
    now = new Date('2026-02-04T18:00:00Z')
    db = await openDatabase({ directory })
    api = await createApi(db, { ...options, autoSync: true })
    await api.ready()
    await vi.waitFor(
      async () =>
        expect((await days()).items[0]).toMatchObject({ running: false, stored: 2, missing: 1 }),
      { timeout: 3000 },
    )
    expect((await days()).days.map((r: { date: string }) => r.date)).toEqual([
      '2026-02-03',
      '2026-02-02',
      '2026-01-30',
    ])
    fail = true
    now = new Date('2026-02-04T18:02:00Z')
    expect(await post('closes/sync', {})).toEqual({ queued: 1 })
    await vi.waitFor(async () =>
      expect((await days()).items[0]).toMatchObject({
        failed: true,
        running: false,
        missing: 1,
        stored: 2,
      }),
    )
    expect(await post('closes/sync', {})).toEqual({ queued: 0 })
    now = new Date('2026-02-04T18:04:00Z')
    fail = false
    revised = true
    await post('closes/sync', {})
    await vi.waitFor(async () =>
      expect((await days()).items[0]).toMatchObject({
        failed: false,
        missing: 0,
        recovered: 1,
        conflicts: 1,
        stored: 3,
      }),
    )
    expect((await days()).days).toMatchObject([
      { price: '13' },
      { price: '12', origin: 'BACKFILL' },
      { price: '11.123456789012345678', conflict: true },
    ])
    expect(await post('closes/sync', {})).toEqual({ queued: 0 })
    const url = '/api/evolution?from=2026-01&to=2026-02&base=USD'
    const online = await get(url)
    expect(online.rows.map((r: { value: string }) => r.value)).toEqual(['22.246913578024691356', '26'])
    await api.close()
    fail = true
    api = await createApi(db, options)
    expect((await get(url)).rows).toEqual(online.rows)
    expect((await get('/api/state')).events).toEqual(before.events)
    expect((await get('/api/state')).prices).toEqual([])
    expect(historyFetch.mock.calls.map(([u]) => String(u)).join(' ')).not.toContain(assetId)
    const pending = await get(`/api/closes?assetId=${assetId}&pending=true`)
    expect(pending.days).toMatchObject([{ date: '2026-01-30', observedPrice: '99' }])
    const manual = {
      assetId,
      at: '2026-01-30T20:00:00Z',
      currency: 'USD',
      price: '17',
      source: 'Documento de teste',
      closeConfirmation: { assetId, date: '2026-01-30', confirmed: true },
    }
    for (const [change, status] of [
      [{ confirmed: false }, 400],
      [{ assetId: randomUUID() }, 400],
      [{ date: '2026-01-29' }, 400],
    ] as const) {
      const invalid = await api.inject({
        method: 'POST',
        url: '/api/prices',
        cookies,
        payload: { ...manual, closeConfirmation: { ...manual.closeConfirmation, ...change } },
      })
      expect(invalid.statusCode).toBe(status)
    }
    const resolved = await api.inject({
      method: 'POST',
      url: '/api/prices',
      cookies,
      payload: {
        ...manual,
        at: '2026-02-02T20:00:00Z',
        closeConfirmation: { ...manual.closeConfirmation, date: '2026-02-02' },
      },
    })
    expect(resolved.statusCode).toBe(409)
    await post('prices', manual)
    expect((await get(url)).rows[0].value).toBe('34')
    expect((await days()).days[2].price).toBe('11.123456789012345678')
    await expect(db.query(sql`UPDATE catalog_daily_closes SET price=1`)).rejects.toThrow()
    expect(await db.query(sql`SELECT price FROM catalog_daily_closes`)).toHaveLength(3)
  } finally {
    await api.close()
    await db.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 30000)

it('pausa a fonte em 429 e repete uma vez fora do ciclo de 30 minutos', async () => {
  const now = new Date('2026-02-04T18:00:00Z')
  const historyFetch = vi.fn<typeof fetch>(
    async () => new Response(null, { status: 429, headers: { 'Retry-After': '150' } }),
  )
  const service = createCloseSync(
    { query: async () => [], transaction: vi.fn(), close: vi.fn() },
    { historyFetch, historyNow: () => now },
  )
  const item: Parameters<typeof service.enqueue>[0][number] = {
    assetId: null,
    catalogId: 'us:ARCX:SLV',
    market: 'ARCX',
    currency: 'USD',
    kind: 'ETF',
    ticker: 'SLV',
    instrument: { symbol: 'SLV', kind: 'EQUITY', market: 'ARCX', currency: 'USD', etf: true },
    first: '2026-02-03',
    through: '2026-02-03',
    region: 'US',
    dates: [],
    saved: new Set(),
    conflicts: [],
    recovered: 0,
    missing: ['2026-02-03'],
    sessions: ['2026-02-03'],
    attemptedAt: null,
    quoteAttempt: null,
    failed: null,
  }
  vi.useFakeTimers()
  try {
    expect(service.enqueue([item])).toBe(1)
    await service.drain()
    expect(service.retryAt(item)).toBe('2026-02-04T18:02:31.000Z')
    expect(service.enqueue([item], true)).toBe(0)
    now.setTime(+now + 150000)
    await vi.advanceTimersByTimeAsync(150000)
    expect(historyFetch).toHaveBeenCalledTimes(1)
    now.setTime(+now + 1000)
    await vi.advanceTimersByTimeAsync(1000)
    await service.drain()
    expect(historyFetch).toHaveBeenCalledTimes(2)
    expect(service.isPending(item.catalogId)).toBe(false)
    await vi.advanceTimersByTimeAsync(300000)
    expect(historyFetch).toHaveBeenCalledTimes(2)
  } finally {
    await service.stop()
    vi.useRealTimers()
  }
})
