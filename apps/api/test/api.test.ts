import { randomUUID } from 'node:crypto'
import type { State, TaxPreview, TaxView } from '@carteira/domain'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { ibitExpected, ibitTrades } from '../../../packages/domain/test/ibit.ts'
import { createApi } from '../src/api.ts'
import { type Database, openDatabase } from '../src/db.ts'
import { taxViewSchema } from '../src/tax-schema.ts'

let db: Database
let app: Awaited<ReturnType<typeof createApi>>
beforeAll(async () => {
  db = await openDatabase({ url: process.env.TEST_DATABASE_URL })
  app = await createApi(db, { origin: 'http://localhost:3000' })
  await app.ready()
}, 30000)
afterAll(async () => {
  await app?.close()
  await db?.close()
})

const at = '2026-01-01T10:00:00.000Z'
let clients = 0
async function session() {
  const remoteAddress = `192.0.2.${++clients}`
  const auth = { email: `${randomUUID()}@example.com`, password: randomUUID() }
  const registered = await app.inject({
    url: '/api/register',
    method: 'POST',
    remoteAddress,
    payload: auth,
  })
  expect(registered.statusCode, registered.body).toBe(200)
  const cookie = registered.cookies[0]
  expect(cookie).toMatchObject({ httpOnly: true, path: '/api', sameSite: 'Strict' })
  const cookies = { [cookie.name]: cookie.value }
  async function post(path: string, payload: object, status = 200) {
    const result = await app.inject({
      url: `/api/${path}`,
      method: 'POST',
      cookies,
      remoteAddress,
      payload,
    })
    expect(result.statusCode, result.body).toBe(status)
    return result.json()
  }
  async function state(base = 'USD'): Promise<State> {
    const result = await app.inject({ url: `/api/state?base=${base}`, cookies, remoteAddress })
    expect(result.statusCode, result.body).toBe(200)
    return result.json()
  }
  async function account(broker: string): Promise<string> {
    const { id } = await post('accounts', { broker, name: 'Principal' })
    return id
  }
  async function asset(ticker: string, market = 'Global'): Promise<string> {
    const { id } = await post('assets', {
      ticker,
      name: ticker,
      currency: 'USD',
      market,
      kind: ticker === 'IBIT' ? 'ETF' : 'Criptomoeda',
    })
    return id
  }
  async function tax(query = 'year=2026', status = 200): Promise<TaxView> {
    const result = await app.inject({ url: `/api/tax?${query}`, cookies, remoteAddress })
    expect(result.statusCode, result.body).toBe(status)
    return status === 200 ? taxViewSchema.parse(result.json()) : result.json()
  }
  return { post, auth, cookies, account, asset, state, tax }
}

it('publica o contrato de entrada, a demonstração e o estado de saúde sem expor contas', async () => {
  const spec = await app.inject({ url: '/api/openapi.json' })
  expect(
    spec.json().paths['/api/events'].post.requestBody.content['application/json'].schema.properties.type
      .enum,
  ).toContain('SWAP')
  expect((await app.inject({ url: '/api/health' })).json()).toEqual({ ok: true })
  const demoResponse = await app.inject({ url: '/api/demo?base=BRL&portfolio=brasil' })
  expect(demoResponse.statusCode).toBe(200)
  expect(demoResponse.headers['cache-control']).toBe('no-store')
  const demoState = demoResponse.json<State>()
  expect(demoState.assets.map((asset) => asset.ticker)).toEqual(['DEMO-IBOV', 'DEMO-AC1', 'DEMO-FII'])
  expect(demoState.report.base).toBe('BRL')
  expect(demoState.report.totals.marketValue).toBe('6373')
  const globalDemo = await app.inject({ url: '/api/demo?portfolio=global' })
  expect(globalDemo.json<State>().assets.map((asset) => asset.ticker)).toContain('DEMO-SP500')
  expect((await app.inject({ url: '/api/demo?portfolio=inexistente' })).statusCode).toBe(400)
  expect((await app.inject({ url: '/api/demo' })).statusCode).toBe(200)
  expect((await app.inject({ url: '/api/state' })).statusCode).toBe(401)
  expect((await app.inject({ url: '/api/export' })).statusCode).toBe(401)
})

it('rejeita formulários, origens não autorizadas, credenciais inválidas e sessões revogadas', async () => {
  const { cookies, post, auth } = await session()
  expect(
    (await app.inject({ url: '/api/logout', cookies, method: 'POST', payload: 'sem JSON' })).statusCode,
  ).toBe(415)
  expect(
    (
      await app.inject({
        url: '/api/logout',
        cookies,
        method: 'POST',
        headers: { origin: 'https://example.com' },
        payload: {},
      })
    ).statusCode,
  ).toBe(403)
  await post('logout', {})
  expect((await app.inject({ url: '/api/state', cookies })).statusCode).toBe(401)
  await post('login', { ...auth, password: randomUUID() }, 401)
  expect(await post('login', auth)).toEqual({ email: auth.email })
})

it.each([
  ['http://localhost:3000', 200],
  ['http://127.0.0.1:3000', 200],
  ['http://127.0.0.1:3001', 403],
  ['http://localhost.example.com:3000', 403],
] as const)('valida origem local %s', async (origin, status) => {
  const response = await app.inject({
    url: '/api/logout',
    method: 'POST',
    headers: { origin },
    payload: {},
  })
  expect(response.statusCode).toBe(status)
})

it('isola usuários, exige uma justificativa e preserva o original e a trilha de estorno', async () => {
  const alice = await session()
  const bob = await session()
  const accountId = await alice.account("D'Água")
  const assetId = await alice.asset('ABC', 'Mercado A')
  expect(await alice.asset('ABC', 'Mercado B')).not.toBe(assetId)
  const event = {
    at,
    type: 'BUY',
    accountId,
    assetId,
    price: '15.22',
    quantity: '3.55',
    currency: 'USD',
    fee: '0.11',
    externalId: '123',
  }
  const { id } = await alice.post('events', event)
  await alice.post('events', event, 409)
  await alice.post('events', { ...event, quantity: 'inválido' }, 400)
  await bob.post('events', { ...event, accountId: await bob.account('Banco') }, 400)
  await bob.post('prices', { assetId, at, source: 'Teste', price: '20', currency: 'USD' }, 400)
  await bob.post('reverse', { id, reason: 'Não é meu' }, 404)
  expect((await bob.state()).events).toEqual([])
  await alice.post('reverse', { id, reason: '  ' }, 400)
  await alice.post('reverse', { id, reason: 'Confirmação do extrato' })
  await alice.post('reverse', { id, reason: 'Repetido' }, 404)
  expect((await alice.state()).events).toEqual([])
  const exported = await app.inject({ url: '/api/export', cookies: alice.cookies })
  expect(exported.body).not.toMatch(/password_hash|token_hash/)
  expect(exported.body).not.toContain(bob.auth.email)
  const { history } = exported.json()
  expect(history.transactions[0]).toMatchObject({ id, payload: event })
  expect(history.ledger_entries).toHaveLength(6)
  expect(history.ledger_entries[0].reversed).toBe(true)
  expect(history.reversals[0].reason).toBe('Confirmação do extrato')
  expect(history.audit_logs.map((a: { action: string }) => a.action)).toContain('event.reversed')
  await expect(db.query(sql`DELETE FROM transactions WHERE id=${id}`)).rejects.toThrow()
  await expect(
    db.query(sql`UPDATE ledger_pairs SET amount=1 WHERE transaction_id=${id}`),
  ).rejects.toThrow()
})

it('renomeia somente conta própria e preserva a posição, os lançamentos e o nome anterior', async () => {
  const owner = await session()
  const other = await session()
  const broker = 'Corretora de teste'
  const id = await owner.account(broker)
  await owner.post('accounts', { broker, name: 'Reserva' })
  await owner.post('events', {
    type: 'BUY',
    at,
    accountId: id,
    assetId: await owner.asset('ABC'),
    currency: 'USD',
    quantity: '2',
    price: '10',
    fee: '0',
  })
  const before = await owner.state()
  await other.post('accounts/rename', { id, name: 'Outro nome' }, 404)
  await owner.post('accounts/rename', { id, name: '  ' }, 400)
  await owner.post('accounts/rename', { id, name: 'Reserva' }, 409)
  expect(await owner.state()).toEqual(before)

  const name = 'Longo prazo'
  expect(await owner.post('accounts/rename', { id, name: ` ${name} ` })).toEqual({ id, name })
  await owner.post('accounts/rename', { id, name })
  const after = await owner.state()
  expect(after.accounts.find((row) => row.id === id)).toEqual({ id, name, broker })
  expect(after.events).toEqual(before.events)
  expect(after.report).toEqual(before.report)
  const { history } = (await app.inject({ url: '/api/export', cookies: owner.cookies })).json()
  expect(
    history.audit_logs.filter((entry: { action: string }) => entry.action === 'account.renamed'),
  ).toMatchObject([{ details: { id, previousName: 'Principal', name } }])
  await expect(db.query(sql`UPDATE accounts SET broker_id=broker_id WHERE id=${id}`)).rejects.toThrow()
  await expect(db.query(sql`DELETE FROM accounts WHERE id=${id}`)).rejects.toThrow()
})

it('corrige a digitação atomicamente, preservando o original e a ordem do replay no mesmo instante', async () => {
  const owner = await session()
  const other = await session()
  const accountId = await owner.account('Corretora de teste')
  const assetId = await owner.asset('EDIT')
  const payload = { accountId, assetId, at, currency: 'USD', fee: '0', fx: '5' }
  const bought = await owner.post('events', {
    ...payload,
    type: 'BUY',
    quantity: '2',
    price: '100',
    externalId: 'nota-edit',
  })
  const sold = await owner.post('events', { ...payload, type: 'SELL', quantity: '1', price: '120' })
  const before = await owner.state()
  const body = { id: bought.id, reason: 'Erro de digitação', changes: { price: '110' } }
  await other.post('events/correct', body, 404)
  await owner.post('events/correct', { ...body, reason: '' }, 400)
  await owner.post('events/correct', { ...body, changes: {} }, 400)
  await owner.post('events/correct', { ...body, changes: { assetId: await other.asset('FAKE') } }, 400)
  expect((await owner.state()).events).toEqual(before.events)

  const first = await owner.post('events/correct', body)
  await owner.post('events/correct', body, 404)
  const second = await owner.post('events/correct', { ...body, id: first.id, changes: { price: '115' } })
  const active = await owner.state()
  expect(active.events.map((event) => event.id)).toEqual([second.id, sold.id])
  expect(active.events[0]).toMatchObject({ price: '115', fx: '5', externalId: 'nota-edit' })
  expect(active.report.positions[0]).toMatchObject({ cost: '115', quantity: '1', realized: '5' })
  const { history } = (await app.inject({ url: '/api/export', cookies: owner.cookies })).json()
  expect(history.transactions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: bought.id, payload: expect.objectContaining({ price: '100' }) }),
      expect.objectContaining({ id: first.id, corrects_transaction_id: bought.id }),
      expect.objectContaining({ id: second.id, corrects_transaction_id: first.id }),
    ]),
  )
  expect(history.reversals.map((row: { transaction_id: string }) => row.transaction_id)).toEqual(
    expect.arrayContaining([bought.id, first.id]),
  )
  expect(history.audit_logs).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        action: 'event.corrected',
        details: expect.objectContaining({
          id: second.id,
          originalId: first.id,
          reason: body.reason,
        }),
      }),
    ]),
  )
})

it('reproduz o referencial IBIT/BTC no PostgreSQL e mantém o déficit até ajuste explícito', async () => {
  const { account, asset, post, state, cookies } = await session()
  const broker = await account('Interactive Brokers')
  const coinbase = await account('Coinbase')
  const binance = await account('Binance')
  await account('Bybit')
  const ibit = await asset('IBIT')
  const btc = await asset('BTC')
  const base = { at, currency: 'USD', fee: '0' }
  for (const [type, quantity, price] of ibitTrades) {
    await post('events', { ...base, type, quantity, price, accountId: broker, assetId: ibit })
  }
  await post('events', {
    ...base,
    accountId: coinbase,
    assetId: btc,
    type: 'OPENING_BALANCE',
    quantity: '1.11667056',
    price: '45961.1024',
  })
  const adjustment = { ...base, accountId: binance, assetId: btc, type: 'ADJUSTMENT' }
  await post('events', {
    ...adjustment,
    quantity: '-0.11162677',
    note: 'Saldo registrado no extrato de teste',
  })
  await post('holdings', {
    fundId: ibit,
    underlyingId: btc,
    at,
    source: 'Referência',
    value: '0.00056575',
    mode: 'UNITS',
  })
  const { report } = await state()
  expect(report.positions.find((p) => p.assetId === ibit)).toMatchObject({
    quantity: ibitExpected.quantity,
    cost: ibitExpected.cost,
    realized: ibitExpected.realized,
    net: ibitExpected.net,
  })
  expect(report.exposures.find((e) => e.assetId === btc)).toMatchObject({
    quantity: ibitExpected.registeredTotal,
    positiveQuantity: ibitExpected.reconciledTotal,
  })
  expect(report.issues).toContainEqual(
    expect.objectContaining({ code: 'NEGATIVE_BALANCE', accountId: binance }),
  )
  expect((await state()).report).toEqual(report)
  const { id } = await post('events', {
    ...adjustment,
    quantity: '0.11162677',
    note: 'Conciliação de saldo zero confirmada no cenário de teste',
  })
  const updated = await state()
  expect(updated.report.exposures.find((e) => e.assetId === btc)).toMatchObject({
    quantity: ibitExpected.reconciledTotal,
    cost: ibitExpected.reconciledCost,
  })
  expect(updated.report.issues.some((i) => i.code === 'NEGATIVE_BALANCE')).toBe(false)
  await post('reverse', { id, reason: 'Simular cancelamento da confirmação' })
  for (const base of ['USD', 'BRL']) {
    const result = await app.inject({ url: `/api/reconciliation?base=${base}`, cookies })
    const { history } = result.json<{
      history: { status: string; details: { code: string }; cause: { id: string; action: string } }[]
    }>()
    const deficit = history.filter((i) => i.details.code === 'NEGATIVE_BALANCE')
    expect(deficit.map((i) => i.status)).toEqual(['OPEN', 'RESOLVED', 'REOPENED'])
    expect(deficit[1].cause).toEqual({ id, action: 'event.created' })
    expect(deficit[2].cause).toEqual({ id, action: 'event.reversed' })
  }
  expect(
    await db.query(
      sql`SELECT transaction_id,leg,unit FROM ledger_entries GROUP BY transaction_id,leg,unit HAVING sum(amount)<>0 OR count(*)<>2`,
    ),
  ).toEqual([])
})

it('aceita taxa nula, preserva o original e identifica reimportação com taxa zero', async () => {
  const { account, asset, post, state } = await session()
  const accountId = await account('Corretora sintética')
  const assetId = await asset('LINK')
  const buy = {
    type: 'BUY',
    accountId,
    assetId,
    at,
    price: '5',
    quantity: '2',
    currency: 'USD',
    fee: null,
    externalId: 'fee-fixture',
  }
  const { id } = await post('events', buy)
  const saved = await state()
  expect(saved.events.find((e) => e.id === id)?.fee).toBeNull()
  expect(saved.report.positions[0]).toMatchObject({ quantity: '2', cost: '10' })
  expect(saved.report.issues.some((issue) => issue.code === 'MISSING_FEE')).toBe(false)
  const legs = await db.query(
    sql`SELECT leg FROM ledger_entries WHERE transaction_id=${id} AND leg='fee'`,
  )
  expect(legs).toEqual([])
  const { accountId: _accountId, ...row } = buy
  const input = {
    accountId,
    assetId,
    filename: 'taxa-sintetica.json',
    content: JSON.stringify([{ ...row, fee: '0.00' }]),
  }
  expect((await post('imports/preview', input)).rows[0].duplicate).toBe(true)
})

it('confirma lote uma única vez, guarda o original e não aceita lote parcialmente inválido', async () => {
  const { account, asset, post, state, cookies } = await session()
  const accountId = await account('Banco')
  const assetId = await asset('BTC')
  const row = {
    at,
    type: 'BUY',
    assetId,
    quantity: '0.05000001',
    price: '100',
    currency: 'USD',
    fee: '0',
    fx: '5',
    externalId: 'buy-1',
  }
  const input = { accountId, assetId, filename: 'teste.json', content: JSON.stringify([row]) }
  const invalid = {
    ...input,
    content: JSON.stringify([row, { ...row, quantity: 'x', externalId: 'buy-2' }]),
  }
  await post('imports/confirm', invalid, 400)
  expect((await post('imports/preview', input)).rows[0].event.quantity).toBe(row.quantity)
  expect((await state()).events).toHaveLength(0)
  const answers = await Promise.all([post('imports/confirm', input), post('imports/confirm', input)])
  expect(answers.map((r) => r.imported).sort()).toEqual([0, 1])
  expect((await post('imports/preview', input)).rows[0].duplicate).toBe(true)
  await post('prices', { assetId, at, price: '101', currency: 'USD', fx: '5', source: 'Teste' })
  const saved = await state('BRL')
  expect(saved.events).toHaveLength(1)
  expect(saved.report.positions[0]).toMatchObject({
    quantity: row.quantity,
    price: '505',
    average: '500',
  })
  const { history } = (await app.inject({ url: '/api/export', cookies })).json()
  expect(history.import_batches).toHaveLength(1)
  expect(history.import_batches[0].original.content).toBe(input.content)
  expect(history.import_rows[0].transaction_id).toBe(saved.events[0].id)
})

it('confere o caixa vinculado, taxas e a integridade da conta de liquidação', async () => {
  const { account, asset, post } = await session()
  const accountId = await account('Banco')
  const assetId = await asset('BTC')
  const { id: cashAssetId } = await post('assets', {
    ticker: 'USD',
    market: 'Global',
    kind: 'Caixa',
    name: 'Dólar',
    currency: 'USD',
  })
  const base = { at, accountId, assetId, quantity: '1', currency: 'USD', metadata: { cashAssetId } }
  await post('events', { ...base, type: 'BUY' }, 400)
  await post('events', { ...base, type: 'BUY', price: '30', currency: 'BRL' }, 400)
  await post('events', { ...base, type: 'BUY', price: '30', metadata: { cashAssetId: assetId } }, 400)
  const nonCash = await asset('ETH')
  await post('events', { ...base, type: 'BUY', price: '30', metadata: { cashAssetId: nonCash } }, 400)
  await post(
    'events',
    { ...base, type: 'BUY', price: '30', metadata: { cashAssetId: randomUUID() } },
    400,
  )
  await post('events', { ...base, type: 'DEPOSIT', price: '10' }, 400)
  await post('events', {
    at,
    accountId,
    assetId: cashAssetId,
    type: 'DEPOSIT',
    quantity: '200',
    price: '1',
    currency: 'USD',
  })
  for (const [type, price, expected] of [
    ['BUY', '30', '-30.1'],
    ['SELL', '41', '40.9'],
    ['DIVIDEND', '8', '7.9'],
    ['FEE', '3', '-3.1'],
    ['TAX', '4', '-4.1'],
    ['INTEREST', '1', '0.9'],
  ]) {
    const { id } = await post('events', { ...base, type, price, fee: '0.1' })
    const rows = await db.query(sql`SELECT book,unit,sum(amount)::text AS total FROM ledger_entries
      WHERE transaction_id=${id} AND unit=${cashAssetId} GROUP BY book,unit`)
    expect(rows).toContainEqual({ book: `settlement:${accountId}`, unit: cashAssetId, total: '0.0' })
    expect(rows).toContainEqual({ book: `custody:${accountId}`, unit: cashAssetId, total: expected })
  }
})

it('IR exige sessão e valida anos, campos, titularidade, custódia e decimais na API', async () => {
  const { paths } = (await app.inject({ url: '/api/openapi.json' })).json()
  expect(paths['/api/tax'].get.parameters.map((p: { name: string }) => p.name)).toEqual([
    'year',
    'revision',
  ])
  for (const uri of ['/api/tax/preview', '/api/tax/confirm']) {
    expect(paths[uri].post.security).toEqual([{ session: [] }])
    expect((await app.inject({ url: uri, method: 'POST', payload: {} })).statusCode).toBe(401)
  }
  expect((await app.inject({ url: '/api/tax?year=2026' })).statusCode).toBe(401)
  const owner = await session()
  const other = await session()
  for (const query of ['year=2023', 'year=2027', 'year=2026&userId=outro', 'year=2024&revision=0'])
    await owner.tax(query, 400)
  const { settings } = await owner.tax()
  expect(settings).toMatchObject({
    resident: false,
    complete: false,
    losses: {},
    months: [],
    openings: [],
  })
  const accountId = await owner.account('Corretora de teste')
  const assetId = await owner.asset('BTC')
  const { id: eventId } = await owner.post('events', {
    at,
    type: 'BUY',
    price: '20',
    quantity: '1',
    currency: 'BRL',
    accountId,
    assetId,
  })
  const account = { accountId, country: 'BR', custody: 'BR' }
  const opening = { accountId, assetId, quantity: '1', cost: '100' }
  const proposal = { year: 2026, revision: 0, settings }
  for (const invalid of [
    { deferred: { previous6015: '10' } },
    { deferred: { previous4600: '-1' } },
    { events: [{ eventId, incomeIR: '10' }] },
    { accounts: [{ ...account, custody: 'SELF', country: 'US' }] },
    { months: [{ month: 13 }] },
    { months: [{ month: 1 }, { month: 1 }] },
    { months: [{ month: 1, paidCrypto: 10 }] },
    { events: [{ eventId, fx: '5' }] },
    { events: [{ eventId, nature: 'AMORTIZATION' }] },
    { events: [{ eventId, creditAllowed: true }] },
    { accounts: [account, account] },
    { accounts: [{ ...account, country: 'US' }] },
    { accounts: [{ ...account, country: 'Brasil' }] },
    { openings: [opening, opening] },
    { openings: [{ ...opening, quantity: '0' }] },
    { losses: { fii: '-1' } },
    { losses: { foreign: 'NaN' } },
    { resident: 'true' },
  ])
    await owner.post('tax/preview', { ...proposal, settings: { ...settings, ...invalid } }, 400)
  for (const stolen of [
    { accounts: [account] },
    { assets: [{ assetId, kind: 'CRYPTO' }] },
    { openings: [opening] },
    { events: [{ eventId, brl: '1' }] },
  ])
    await other.post('tax/preview', { ...proposal, settings: { ...settings, ...stolen } }, 400)
  await owner.post(
    'tax/preview',
    { ...proposal, year: 2025, settings: { ...settings, events: [{ eventId, brl: '1' }] } },
    400,
  )
  const { token } = await owner.post('tax/preview', proposal)
  const confirmation = {
    ...proposal,
    token,
    idempotencyKey: randomUUID(),
    confirmed: true,
    reason: 'Teste de sessão',
  }
  await other.post('tax/confirm', confirmation, 409)
  await owner.post('tax/confirm', { ...confirmation, confirmed: false }, 400)
  await owner.post('tax/confirm', { ...confirmation, reason: '  ' }, 400)
  await owner.post('tax/confirm', { ...confirmation, settings: { ...settings, complete: true } }, 409)
  expect((await owner.tax()).history).toEqual([])
})

it('IR versiona sem tocar no WAC, rejeita prévias obsoletas e isola os instantâneos e a exportação', async () => {
  const owner = await session()
  const other = await session()
  const accountId = await owner.account('Conta fiscal de teste')
  const assetId = await owner.asset('IBIT')
  const event = { accountId, assetId, at, type: 'BUY', quantity: '2', price: '15', currency: 'USD' }
  const { id: eventId } = await owner.post('events', event)
  const before = await owner.state('BRL')
  const input: TaxPreview = {
    year: 2026,
    revision: 0,
    settings: {
      resident: true,
      complete: true,
      accounts: [{ accountId, country: 'US', custody: 'FOREIGN' }],
      assets: [{ assetId, kind: 'FOREIGN' }],
      openings: [{ accountId, assetId, quantity: '1', cost: '50' }],
      losses: { foreign: '10' },
      months: [{ month: 1, paid6015: '15.02' }],
      events: [{ eventId, fx: '5' }],
    },
  }
  const preview: TaxView = await owner.post('tax/preview', input)
  expect(preview.report.positions.find((row) => row.assetId === assetId)).toMatchObject({
    quantity: '3',
  })
  expect((await owner.tax()).revision).toBe(0)
  const confirmation = {
    ...input,
    token: preview.token,
    idempotencyKey: randomUUID(),
    confirmed: true,
    reason: 'Conferência sintética',
  }
  const [first, second] = await Promise.all([
    owner.post('tax/confirm', confirmation),
    owner.post('tax/confirm', confirmation),
  ])
  expect(first).toEqual(second)
  expect(first).toMatchObject({ revision: 1, report: preview.report, changed: false })
  expect((await owner.tax()).changed).toBe(false)
  expect(await owner.state('BRL')).toEqual(before)
  await owner.post('tax/confirm', { ...confirmation, reason: 'Chave reutilizada' }, 409)
  await owner.post('tax/preview', input, 409)
  await other.tax('year=2026&revision=1', 404)
  const foreignExport = await app.inject({ url: '/api/export', cookies: other.cookies })
  expect(foreignExport.json().history.tax_revisions).toEqual([])
  expect(foreignExport.body).not.toContain(eventId)

  const { id: newId } = await owner.post('events/correct', {
    id: eventId,
    reason: 'Correção de teste',
    changes: { price: '16' },
  })
  const after = await owner.tax()
  expect(after.changed).toBe(true)
  expect(after.settings.events).toEqual([])
  expect(after.differences.join(' ')).toContain('estornados')
  expect(after.report.rows.flatMap((row) => row.eventIds)).not.toContain(eventId)
  expect(await owner.tax('year=2026&revision=1')).toEqual(first)
  const updated = { year: 2026, revision: 1, settings: after.settings }
  const { token } = await owner.post('tax/preview', updated)
  await owner.post('reverse', { id: newId, reason: 'Estorno sintético' })
  const replacement = { ...confirmation, ...updated, token, idempotencyKey: randomUUID() }
  await owner.post('tax/confirm', replacement, 409)
  const fresh = await owner.post('tax/preview', updated)
  const saved = await owner.post('tax/confirm', { ...replacement, token: fresh.token })
  expect(saved.revision).toBe(2)
  expect(saved.history).toHaveLength(2)
  expect(saved.differences.length).toBeGreaterThan(0)
  expect((await owner.tax()).changed).toBe(false)
  expect(await owner.post('tax/confirm', confirmation)).toEqual(first)
  const exported = (await app.inject({ url: '/api/export', cookies: owner.cookies })).json().history
  expect(exported.tax_revisions).toHaveLength(2)
  expect(
    exported.audit_logs.filter((log: { action: string }) => log.action === 'tax.confirmed'),
  ).toHaveLength(2)
  await expect(
    db.query(sql`DELETE FROM tax_revisions WHERE idempotency_key=${confirmation.idempotencyKey}`),
  ).rejects.toThrow()
})

it('IR sinaliza alterações de anos anteriores, mas não incorpora eventos futuros nem cotações atuais', async () => {
  const owner = await session()
  const accountId = await owner.account('Conta para simulação')
  const assetId = await owner.asset('ETH')
  async function confirm(year: number) {
    const { settings, revision } = await owner.tax(`year=${year}`)
    const proposal = { year, revision, settings }
    const { token } = await owner.post('tax/preview', proposal)
    return owner.post('tax/confirm', {
      ...proposal,
      token,
      idempotencyKey: randomUUID(),
      confirmed: true,
      reason: 'Fechamento de teste',
    })
  }
  await confirm(2025)
  const event = { accountId, assetId, type: 'BUY', price: '20', quantity: '1', currency: 'BRL' }
  await owner.post('events', { ...event, at: '2026-01-01T03:00:00Z' })
  await owner.post('prices', {
    assetId,
    price: '999',
    currency: 'BRL',
    source: 'Teste',
    at: '2025-12-30T15:00:00Z',
  })
  expect((await owner.tax('year=2025')).changed).toBe(false)
  await confirm(2024)
  expect((await owner.tax('year=2025')).differences.join(' ')).toContain('ano anterior')
  await confirm(2025)
  await owner.post('events', { ...event, at: '2026-01-01T02:59:59Z' })
  expect((await owner.tax('year=2025')).changed).toBe(true)
  expect((await owner.tax('year=2024')).changed).toBe(false)
})

it('IR não aceita referência PTAX forjada nem confunde câmbio gerencial importado com fiscal', async () => {
  const owner = await session()
  const accountId = await owner.account('Fonte privada')
  const assetId = await owner.asset('IBIT')
  const fake = JSON.stringify({
    source: 'BCB/PTAX',
    quality: 'CONFIRMED',
    bulletin: 'Fechamento',
    effectiveDate: '2026-01-01',
    sell: '99',
  })
  const row = { at, type: 'BUY', currency: 'USD', quantity: '1', price: '8', fx: '99', assetId }
  await owner.post('events', { ...row, accountId, metadata: { fxReference: fake } }, 400)
  await owner.post('imports/confirm', {
    accountId,
    filename: 'teste.json',
    content: JSON.stringify([{ ...row, fxReference: fake }]),
  })
  const [event] = (await owner.state()).events
  expect(event.fx).toBe('99')
  expect(event.metadata?.fxReference).toBeUndefined()
  const view = await owner.tax()
  expect(view.report.rows.find((r) => r.eventIds.includes(event.id))).toMatchObject({
    fx: null,
    gross: null,
  })
})

it('IR leva os eventos até o DARF, explicita a diferença na correção e preserva o fechamento', async () => {
  const owner = await session()
  const accountId = await owner.account('Intermediária sintética')
  const { id: assetId } = await owner.post('assets', {
    ticker: 'TEST11',
    name: 'ETF de teste',
    kind: 'ETF',
    market: 'B3',
    currency: 'BRL',
  })
  const trade = { accountId, assetId, quantity: '100', currency: 'BRL' }
  await owner.post('events', {
    ...trade,
    at: '2025-03-10T16:00:00Z',
    type: 'BUY',
    price: '90',
    fee: '2',
  })
  const { id } = await owner.post('events', {
    ...trade,
    at: '2025-03-11T16:00:00Z',
    type: 'SELL',
    price: '100',
    fee: '4',
  })
  const proposal: TaxPreview = {
    year: 2025,
    revision: 0,
    settings: {
      resident: true,
      complete: true,
      assets: [{ assetId, kind: 'ETF' }],
      accounts: [{ accountId, country: 'BR', custody: 'BR' }],
      openings: [],
      events: [],
      losses: { common: '94' },
      months: [{ month: 3, commonIR: '2', paid6015: '100' }],
    },
  }
  const preview = taxViewSchema.parse(await owner.post('tax/preview', proposal))
  // (10.000 − 4 − 9.002 − 94) × 15% − 2 de IRRF − 100 pagos = 33.
  expect(preview.report.assessments).toMatchObject([
    { group: 'common', result: '994', offset: '94', base: '900', tax: '135', due: '133' },
  ])
  expect(preview.report.bills).toMatchObject([
    { month: 3, code: '6015', paid: '100', balance: '33', deadline: '2025-04-30' },
  ])
  await owner.post('tax/confirm', {
    ...proposal,
    confirmed: true,
    token: preview.token,
    reason: 'Teste de DARF',
    idempotencyKey: randomUUID(),
  })
  await owner.post('events/correct', { id, reason: 'Conferência do preço', changes: { price: '101' } })
  const current = await owner.tax('year=2025')
  expect(current.report.bills[0].balance).toBe('48')
  expect(current.differences.join(' ')).toContain('R$ 33 → R$ 48')
  expect((await owner.tax('year=2025&revision=1')).report).toEqual(preview.report)
})

it('caixa tem preço nominal automático na criação, correção e importação sem inserir preços de mercado', async () => {
  const { account, post, state, tax } = await session()
  const accountId = await account('Teste de saldo')
  const { id: assetId } = await post('assets', {
    ticker: 'BRL',
    market: 'Conta',
    kind: 'Caixa',
    name: 'Caixa em reais',
    currency: 'BRL',
  })
  const event = { at, accountId, assetId, quantity: '120.36', currency: 'BRL', type: 'DEPOSIT' }
  await post('events', { ...event, price: '2' }, 400)
  await post('events', { ...event, gross: '120.35' }, 400)
  await post('prices', { at, assetId, currency: 'BRL', price: '5', source: 'Teste' }, 400)
  const { id } = await post('events', event)
  const saved = await state('BRL')
  expect(saved.prices).toEqual([])
  expect(saved.events[0]).toMatchObject({ price: '1', quantity: '120.36' })
  expect(saved.report.positions[0]).toMatchObject({ price: '1', average: '1', marketValue: '120.36' })
  expect((await tax()).report.positions[0].cost).toBe('120.36')
  await post('prices', { at, assetId, currency: 'BRL', fx: '5', source: 'Teste' })
  expect((await state('USD')).report.positions[0].price).toBe('0.2')
  expect((await state('BRL')).prices[0].price).toBe('1')
  const other = await post('assets', {
    name: 'USDC',
    ticker: 'USDC',
    market: 'Rede',
    kind: 'Stablecoin',
    currency: 'USD',
  })
  await post('prices', { at, assetId: other.id, currency: 'USD', source: 'Teste' }, 400)
  await post(
    'events/correct',
    { id, changes: { price: '0.98' }, reason: 'Preço inválido de teste' },
    400,
  )
  await post('events/correct', { id, changes: { quantity: '121' }, reason: 'Conferência de teste' })
  const input = {
    accountId,
    filename: 'caixa.csv',
    content: 'at,type,ticker,quantity\n2026-02-10T15:00:00Z,WITHDRAWAL,BRL,1',
  }
  const preview = await post('imports/preview', input)
  expect(preview.rows[0].event).toMatchObject({ price: '1', currency: 'BRL' })
  await post('imports/confirm', input)
  expect((await state('BRL')).report.totals.marketValue).toBe('120')
  const duplicate = await post('imports/preview', {
    ...input,
    content: 'at,type,ticker,quantity,price\n2026-02-10T15:00:00Z,WITHDRAWAL,BRL,1,1',
  })
  expect(duplicate.rows[0].duplicate).toBe(true)
  const invalid = await post('imports/preview', {
    ...input,
    content: 'at,type,ticker,quantity,price\n2026-02-10T15:00:00Z,WITHDRAWAL,BRL,1,2',
  })
  expect(invalid.rows[0].error).toMatch(/caixa/)
})

it('evolução é privada, valida período e reflete correção e estorno de crédito sem duplicar posição', async () => {
  const owner = await session(),
    other = await session()
  const accountId = await owner.account('Teste de proventos')
  const assetId = await owner.asset('ACAO')
  const url = '/api/evolution?from=2025-01&to=2025-02&base=BRL'
  expect((await app.inject({ url })).statusCode).toBe(401)
  for (const params of [
    'from=2025-01&to=2024-12',
    'from=2024-01&to=2025-13',
    'from=2001-01&to=2025-12',
    'from=2025-01&to=2025-02&user=outro',
  ]) {
    expect(
      (await app.inject({ url: `/api/evolution?${params}`, cookies: owner.cookies })).statusCode,
    ).toBe(400)
  }
  const { id } = await owner.post('events', {
    accountId,
    assetId,
    type: 'DIVIDEND',
    at: '2025-02-15T16:00:00Z',
    quantity: '4.25',
    currency: 'USD',
    fx: '5',
  })
  const snapshot = await owner.state('BRL')
  const view = (await app.inject({ url, cookies: owner.cookies })).json()
  expect(view.income).toBe('21.25')
  expect(view.rows[1].entries).toMatchObject([{ eventId: id, assetId, accountId, original: '4.25' }])
  expect(await owner.state('BRL')).toEqual(snapshot)
  const unrelated = await app.inject({ url, cookies: other.cookies })
  expect(unrelated.body).not.toContain(id)
  expect(unrelated.body).not.toContain(assetId)
  expect(unrelated.json().income).toBe('0')
  const corrected = await owner.post('events/correct', {
    id,
    reason: 'Crédito sintético retificado',
    changes: { quantity: '5' },
  })
  expect((await app.inject({ url, cookies: owner.cookies })).json().income).toBe('25')
  await owner.post('reverse', { id: corrected.id, reason: 'Estorno de teste' })
  expect((await app.inject({ url, cookies: owner.cookies })).json().income).toBe('0')
})
