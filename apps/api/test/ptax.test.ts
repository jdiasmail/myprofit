import { randomUUID } from 'node:crypto'
import { report } from '@carteira/domain'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createApi } from '../src/api.ts'
import { type Database, openDatabase } from '../src/db.ts'
import { createPtax } from '../src/ptax.ts'

// Synthetic rates. Partial bulletin deliberately differs from the closing rate.
const fixture = `{"value":[
  {"cotacaoCompra":5.11111,"cotacaoVenda":5.11112,"dataHoraCotacao":"2026-06-26 10:00:00","tipoBoletim":"Abertura"},
  {"cotacaoCompra":5.43210,"cotacaoVenda":5.43219,"dataHoraCotacao":"2026-06-26 13:07:00.123456","tipoBoletim":"Fechamento"}
]}`
const friday = '2026-06-26T18:00:00.000Z'
const saturday = '2026-06-27T18:00:00.000Z'
let db: Database

beforeAll(async () => {
  db = await openDatabase({ url: process.env.TEST_DATABASE_URL })
}, 30000)
afterAll(async () => db?.close())

function fixtureProvider() {
  return vi.fn<typeof fetch>(async (request) => {
    const url = new URL(String(request))
    expect(url.origin).toBe('https://olinda.bcb.gov.br')
    expect(url.searchParams.get('@moeda')).toBe("'USD'")
    const from = url.searchParams.get('@dataInicial') ?? ''
    const to = url.searchParams.get('@dataFinalCotacao') ?? ''
    const body = from <= "'06-26-2026'" && to >= "'06-26-2026'" ? fixture : '{"value":[]}'
    return new Response(body, { headers: { 'Content-Type': 'application/json' } })
  })
}

it('usa apenas boletim oficial de fechamento, compra/venda em decimal e nunca dados futuros', async () => {
  const fetch = fixtureProvider()
  const ptax = createPtax(db.query, { fetch, now: () => new Date(saturday), side: 'buy' })
  const latest = await ptax.lookup({})
  expect(latest).toMatchObject({
    status: 'available',
    requestedDate: '2026-06-27',
    policy: 'previous',
    reference: {
      buy: '5.43210',
      sell: '5.43219',
      brlPerUsd: '5.43210',
      side: 'buy',
      previous: true,
      effectiveDate: '2026-06-26',
      quotedAt: '2026-06-26T13:07:00.123456-03:00',
      bulletin: 'Fechamento',
      source: 'BCB/PTAX',
    },
  })
  expect(await ptax.lookup({ at: '2026-06-26T15:02:00Z' })).toMatchObject({
    status: 'unpublished',
    reference: null,
  })
  expect(await ptax.lookup({ at: '2026-06-26T16:07:00.123Z' })).toMatchObject({
    status: 'unpublished',
    reference: null,
  })
  expect(await ptax.lookup({ at: '2026-06-27T01:00:00Z', side: 'sell' })).toMatchObject({
    requestedDate: '2026-06-26',
    reference: { previous: false, brlPerUsd: '5.43219' },
  })
  expect(await ptax.lookup({ date: '2026-06-27', policy: 'exact' })).toMatchObject({
    status: 'unpublished',
    reference: null,
  })
  expect(await ptax.lookup({ date: '2026-06-28' })).toMatchObject({
    status: 'no-reference',
    reference: null,
  })
  expect(await ptax.rates({ from: friday.slice(0, 10), through: saturday })).toEqual([
    {
      at: '2026-06-26T13:07:00.123456-03:00',
      brlPerUsd: '5.43210',
      quality: 'CONFIRMED',
      source: 'BCB/PTAX',
    },
  ])
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('mantém cache persistente, sinaliza falha, limita retentativas e volta a consultar', async () => {
  let now = new Date('2026-06-28T18:00:00Z')
  const fetch = fixtureProvider()
  fetch.mockRejectedValueOnce(new Error('rede indisponível'))
  const ptax = createPtax(db.query, { fetch, now: () => now })
  expect(await ptax.lookup({})).toMatchObject({
    status: 'available',
    stale: true,
    reference: { effectiveDate: '2026-06-26' },
  })
  expect(await ptax.lookup({ date: '2026-06-28' })).toMatchObject({ status: 'unavailable' })
  expect(fetch).toHaveBeenCalledTimes(1)
  now = new Date('2026-06-28T18:03:00Z')
  expect(await ptax.lookup({ date: '2026-06-28' })).toMatchObject({ status: 'unpublished' })
  expect(fetch).toHaveBeenCalledTimes(2)
})

async function session(app: Awaited<ReturnType<typeof createApi>>) {
  const auth = await app.inject({
    method: 'POST',
    url: '/api/register',
    payload: { email: `ptax-${randomUUID()}@example.com`, password: randomUUID() },
  })
  expect(auth.statusCode, auth.body).toBe(200)
  const cookie = auth.cookies[0]
  const cookies = { [cookie.name]: cookie.value }
  return {
    async get(path: string) {
      const response = await app.inject({ url: `/api/${path}`, cookies })
      expect(response.statusCode, response.body).toBe(200)
      return response.json()
    },
    async post(path: string, payload: object, status = 200) {
      const response = await app.inject({ method: 'POST', url: `/api/${path}`, payload, cookies })
      expect(response.statusCode, response.body).toBe(status)
      return response.json()
    },
  }
}

it('integra formulário, histórico, importação e backfill confirmado sem reescrever evento', async () => {
  const fetch = fixtureProvider()
  const app = await createApi(db, { ptax: { fetch, now: () => new Date(saturday) } })
  try {
    const user = await session(app)
    const other = await session(app)
    const historical = await user.get('ptax/history?from=2026-06-26&to=2026-06-27&side=buy')
    expect(historical.quotes).toMatchObject([{ requestedDate: '2026-06-26', brlPerUsd: '5.43210' }])
    expect(await user.get('ptax?date=2026-06-26&side=buy&amount=10&from=USD')).toMatchObject({
      conversion: { value: '54.321', to: 'BRL' },
    })
    expect(await user.get('ptax?date=2026-06-26&side=buy&amount=54.321&from=BRL')).toMatchObject({
      conversion: { value: '10', to: 'USD' },
    })
    const { id: accountId } = await user.post('accounts', {
      broker: 'Corretora sintética',
      name: 'Teste',
    })
    const { id: assetId } = await user.post('assets', {
      ticker: 'MOCKFX',
      name: 'Instrumento sintético',
      market: 'Fixture',
      kind: 'Outros',
      currency: 'USD',
    })
    const canonical = {
      accountId,
      assetId,
      type: 'BUY',
      quantity: '1',
      price: '10',
      currency: 'USD',
      fee: '0',
    }
    const old = await user.post('events', { ...canonical, at: friday })
    const auto = await user.post('events', { ...canonical, at: saturday, fxPolicy: 'previous' })
    const manual = await user.post('events', {
      ...canonical,
      at: saturday,
      fx: '6',
      fxPolicy: 'previous',
    })
    await user.post('prices', {
      assetId,
      at: saturday,
      price: '11',
      currency: 'USD',
      source: 'Fixture',
      fxPolicy: 'previous',
    })
    const imported = {
      filename: 'synthetic.csv',
      content: `at,type,ticker,quantity,price,fee,currency\n${friday},BUY,MOCKFX,2,10,0,USD`,
      accountId,
      fxPolicy: 'exact',
    }
    const importPreview = await user.post('imports/preview', imported)
    expect(importPreview.rows[0].event.fx).toBe('5.43219')
    await user.post('imports/confirm', imported, 409)
    await user.post('imports/confirm', { ...imported, fxToken: importPreview.fxToken })
    const preview = await user.post('ptax/backfill/preview', { policy: 'exact' })
    expect(preview.items).toMatchObject([{ eventId: old.id, reference: { brlPerUsd: '5.43219' } }])
    await other.post('ptax/backfill/confirm', { policy: 'exact', token: preview.token }, 409)
    expect(await user.post('ptax/backfill/confirm', { policy: 'exact', token: preview.token })).toEqual({
      applied: 1,
    })
    const replay = await user.get('state?base=BRL')
    expect(replay.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: old.id, fx: '5.43219' }),
        expect.objectContaining({ id: auto.id, fx: '5.43219' }),
        expect.objectContaining({ id: manual.id, fx: '6' }),
      ]),
    )
    expect(replay.prices).toMatchObject([{ fx: '5.43219', fxReference: { previous: true } }])
    expect(replay.report.positions[0]).toMatchObject({ cost: '277.2876', marketValue: '298.77045' })
    expect(
      await db.query(sql`SELECT payload ? 'fx' AS amended FROM transactions WHERE id=${old.id}`),
    ).toEqual([{ amended: false }])
    const references = await db.query(
      sql`SELECT brl_per_usd FROM fx_rates WHERE transaction_id=${old.id}`,
    )
    expect(references).toEqual([{ brl_per_usd: '5.43219' }])
    expect(fetch).not.toHaveBeenCalled()
    await user.post('reverse', { id: old.id, reason: 'Fixture de replay' })
    const reversed = await user.get('state?base=BRL')
    expect(reversed.events.some((event: { id: string }) => event.id === old.id)).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  } finally {
    await app.close()
  }
})

it('converte caixa, operações e preços só na visualização, sem contaminar os originais ou antecipar boletins', async () => {
  const app = await createApi(db, {
    ptax: { fetch: fixtureProvider(), now: () => new Date(saturday) },
    historyNow: () => new Date(saturday),
  })
  try {
    const user = await session(app)
    const { id: accountId } = await user.post('accounts', { broker: 'Teste', name: 'Conta' })
    const { id: assetId } = await user.post('assets', {
      ticker: 'TESTFX',
      name: 'Teste',
      market: 'Teste',
      kind: 'Outros',
      currency: 'USD',
    })
    const { id: cashId } = await user.post('assets', {
      ticker: 'USD',
      name: 'Dólar',
      market: 'Teste',
      kind: 'Caixa',
      currency: 'USD',
    })
    const common = { accountId, at: friday, currency: 'USD' }
    await user.post('events', { ...common, assetId: cashId, type: 'DEPOSIT', quantity: '10' })
    await user.post('events', { ...common, assetId, type: 'BUY', quantity: '2', price: '10' })
    await user.post('prices', { at: saturday, currency: 'USD', assetId, price: '11', source: 'Teste' })
    const usd = await user.get('state?base=USD')
    expect(usd.report.totals).toMatchObject({ marketValue: '32', result: '2' })
    const brl = await user.get('state?base=BRL')
    expect(brl.report.totals).toMatchObject({
      marketValue: '173.83008',
      result: '10.86438',
      contributions: '54.3219',
      net: '108.6438',
    })
    expect(brl.displayFx[saturday]).toMatchObject({ effectiveDate: '2026-06-26', previous: true })
    expect(brl.events).toEqual(usd.events)
    expect(brl.prices).toEqual(usd.prices)
    expect(report(brl, 'BRL')).toEqual(brl.report)
    expect(brl.events[0].fx).toBeUndefined()
    expect(brl.prices[0].fx).toBeUndefined()
    const monthly = await user.get('evolution?base=BRL&from=2026-06&to=2026-06')
    expect(monthly.rows[0]).toMatchObject({
      value: brl.report.totals.marketValue,
      result: brl.report.totals.result,
      accumulated: brl.report.totals.resultRatio,
    })
    expect((await user.get('state?base=USD')).report).toEqual(usd.report)
    const before = await user.get('state?base=BRL&through=2026-06-26T15:00:00Z')
    expect(before.ptax.reference).toBeNull()
    expect(before.report.positions).toEqual([])
    const preview = await user.post('ptax/backfill/preview', { policy: 'previous' })
    expect(preview.items).toHaveLength(2)
    await user.post('events', { ...common, assetId, type: 'BUY', quantity: '1', price: '5', fx: '6' })
    const mixed = await user.get('state?base=BRL')
    expect(mixed.report.totals.net).toBe('138.6438')
    await user.post('events', {
      ...common,
      assetId,
      type: 'BUY',
      quantity: '1',
      price: '8',
      at: '2026-06-26T15:00:00Z',
    })
    const missing = await user.get('state?base=BRL')
    expect(missing.report.totals.marketValue).toBe('293.33826')
    expect(missing.report.totals.result).toBeNull()
    expect(missing.report.issues).toContainEqual(expect.objectContaining({ code: 'MISSING_FX' }))
  } finally {
    await app.close()
  }
})
