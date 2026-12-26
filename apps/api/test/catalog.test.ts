import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createApi } from '../src/api.ts'
import { cryptoCatalog } from '../src/catalog-currencies.ts'
import { CatalogSourceError, coinGeckoJson } from '../src/catalog-download.ts'
import { b3Instruments, usInstruments } from '../src/catalog-equities.ts'
import { type Candidate, type CatalogBatch, rankCatalog } from '../src/catalog-model.ts'
import { createQuoteLookup, refreshCatalogQuotes } from '../src/catalog-quotes.ts'
import { publishCatalog, refreshCatalog, seedCatalog } from '../src/catalog-refresh.ts'
import { type Database, openDatabase } from '../src/db.ts'
import { isEquityQuoteStale, refreshEquityQuotes } from '../src/equity-quotes.ts'
import { collectBatches } from '../src/market-cache.ts'
import { createPtax } from '../src/ptax.ts'

const date = '2026-06-20'
const at = `${date}T12:00:00.000Z`
const otherDay = '2026-06-22'
const first = {
  id: 'fixture:network-b',
  ticker: 'VERTTEST',
  name: 'Rede B sintética',
  kind: 'Criptomoeda',
  currency: 'USD',
  market: 'Rede B sintética',
  identifiers: { registry: 'test-identity-b' },
  source: 'Fixture de teste',
  score: '123.000000000000001',
  referenceDate: date,
} satisfies Candidate
const second: Candidate = {
  ...first,
  id: 'fixture:network-a',
  name: 'Rede A sintética',
  market: 'Rede A sintética',
  identifiers: { registry: 'test-identity-a' },
}
function batch(candidates: Candidate[], referenceDate = date): CatalogBatch {
  return {
    kind: 'Criptomoeda',
    market: 'Mercado sintético',
    source: 'Fixture de teste',
    metric: 'Capitalização sintética',
    window: 'Fixture datada',
    tieBreak: 'Identificador estável',
    referenceDate,
    candidates,
    shortfall: { status: 'SOURCE_LIMITED', reason: 'Base sintética de teste' },
  }
}

let db: Database
let api: Awaited<ReturnType<typeof createApi>>
beforeAll(async () => {
  db = await openDatabase({ url: process.env.TEST_DATABASE_URL })
  api = await createApi(db)
  await api.ready()
}, 30000)
afterAll(async () => {
  await api?.close()
  await db?.close()
})
async function session() {
  const result = await api.inject({
    url: '/api/register',
    method: 'POST',
    payload: { email: `${randomUUID()}@example.com`, password: randomUUID() },
  })
  expect(result.statusCode, result.body).toBe(200)
  return { [result.cookies[0].name]: result.cookies[0].value }
}

it('atualiza a cotação pública por identidade, preserva decimais e não exige câmbio para marcar em BRL', async () => {
  const providerId = 'vertice-quote-fixture'
  const id = `coingecko:${providerId}`
  await db.query(sql`INSERT INTO catalog_instruments
    (id,ticker,name,kind,currency,market,identifiers,status,source,reference_date,collected_at)
    VALUES (${id},'AUTO','Cotação sintética','Criptomoeda','USD','Fixture',
      ${JSON.stringify({ coingecko: providerId })}::jsonb,'ACTIVE','Fixture',${date},now())`)
  const cookies = await session()
  async function post(path: string, payload: object) {
    const r = await api.inject({ url: `/api/${path}`, method: 'POST', cookies, payload })
    expect(r.statusCode, r.body).toBe(200)
    return r.json()
  }
  const linked = await post('catalog/link', { id })
  const manual = await post('assets', {
    ticker: 'AUTO',
    name: 'Outro ativo sintético',
    kind: 'Criptomoeda',
    market: 'Fixture',
    currency: 'USD',
  })
  const { id: accountId } = await post('accounts', { broker: 'Sintético', name: 'Teste' })
  for (const assetId of [linked.id, manual.id]) {
    await post('events', {
      type: 'BUY',
      assetId,
      accountId,
      at,
      price: '10',
      quantity: '2',
      fee: '0',
      currency: 'USD',
    })
  }
  const now = new Date()
  const epoch = Math.floor(now.valueOf() / 1000) - 60
  const fixture = (timestamp: number, brl: string) =>
    new Response(
      `{"${providerId}":{"usd":12.123456789012345678,"brl":${brl},"last_updated_at":${timestamp}}}`,
    )
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const url = new URL(String(input))
    expect(url.origin).toBe('https://api.coingecko.com')
    expect(url.searchParams.get('ids')?.split(',')).toContain(providerId)
    expect(url.searchParams.get('ids')).not.toContain(accountId)
    expect(url.searchParams.get('precision')).toBe('full')
    return fixture(epoch, '71.25')
  })
  expect(await refreshCatalogQuotes(db.query, { fetch, now: () => now })).toBe(1)
  fetch.mockResolvedValueOnce(fixture(epoch - 1, '1'))
  expect(await refreshCatalogQuotes(db.query, { fetch, now: () => now })).toBe(0)
  fetch.mockResolvedValueOnce(new Response(null, { status: 503 }))
  await expect(refreshCatalogQuotes(db.query, { fetch, now: () => now })).rejects.toThrow('HTTP_503')

  const response = await api.inject({ url: '/api/state?base=BRL', cookies })
  expect(response.statusCode, response.body).toBe(200)
  const state = response.json()
  expect(state.prices).toEqual([])
  expect(state.marketQuotes).toMatchObject([
    { assetId: linked.id, usd: '12.123456789012345678', brl: '71.25' },
  ])
  expect(state.report.positions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ assetId: linked.id, marketValue: '142.5', cost: null }),
      expect.objectContaining({ assetId: manual.id, marketValue: null }),
    ]),
  )
  expect(state.events.every((event: { fx?: string }) => event.fx === undefined)).toBe(true)
})

it('ordena por decimal exato, desempata por ID, não duplica e preserva âncora fora do top 200', () => {
  const many = Array.from(
    { length: 201 },
    (_, i): Candidate => ({
      ...first,
      id: `fixture:${String(i).padStart(3, '0')}`,
      score: '124',
    }),
  )
  const better = { ...many[200], score: '124.000000000000001' }
  const pinned = { ...first, pinned: true as const }
  const ranking = rankCatalog(batch([...many, better, pinned]))
  expect(ranking.status).toBe('TARGET_REACHED')
  expect(ranking.eligible).toBe(202)
  expect(ranking.rows).toHaveLength(201)
  expect(ranking.rows.slice(0, 3).map(({ id, rank }) => [id, rank])).toEqual([
    [better.id, 1],
    [many[0].id, 2],
    [many[1].id, 3],
  ])
  expect(ranking.rows.at(-1)).toMatchObject({ id: first.id, rank: null })
})

it('mantém identidade por rede, pagina, filtra e vincula sem mesclar nem criar saldos', async () => {
  await publishCatalog(db, [batch([first, second])], at)
  const [a, b] = await Promise.all([session(), session()])
  expect((await api.inject('/api/catalog')).statusCode).toBe(401)
  const get = (url: string, cookies = a) => api.inject({ url, cookies })
  const page1 = await get('/api/catalog?q=vertTEST&limit=1&page=1')
  expect(page1.statusCode, page1.body).toBe(200)
  expect(page1.json()).toMatchObject({ total: 2, page: 1, limit: 1, items: [{ id: second.id }] })
  expect((await get('/api/catalog?q=VERTTEST&limit=1&page=2')).json()).toMatchObject({
    total: 2,
    items: [{ id: first.id }],
  })
  expect((await get('/api/catalog?q=VERTTEST&limit=1&page=3')).json()).toMatchObject({
    total: 2,
    items: [],
  })
  const filter = new URLSearchParams({
    q: 'vert',
    kind: first.kind,
    currency: 'usd',
    market: first.market,
  })
  expect((await get(`/api/catalog?${filter}`)).json()).toMatchObject({
    total: 1,
    items: [{ id: first.id }],
  })
  expect((await get('/api/catalog?q=test-identity-b')).json()).toMatchObject({
    items: [{ id: first.id, rankingValue: first.score }],
  })
  const manual = await api.inject({
    method: 'POST',
    url: '/api/assets',
    cookies: a,
    payload: {
      name: first.name,
      ticker: first.ticker,
      kind: first.kind,
      currency: first.currency,
      market: first.market,
    },
  })
  expect(manual.statusCode, manual.body).toBe(200)
  const link = (cookies = a, id = first.id) =>
    api.inject({
      method: 'POST',
      url: '/api/catalog/link',
      cookies,
      payload: { id },
    })
  const [linkedA, linkedAgain] = await Promise.all([link(), link()])
  const links = [linkedA.json(), linkedAgain.json()]
  expect(links.map((item) => item.created).sort()).toEqual([false, true])
  expect(links[0].id).toBe(links[1].id)
  expect(links[0].id).not.toBe(manual.json().id)
  expect((await get(`/api/catalog/${encodeURIComponent(first.id)}`, b)).json().assetId).toBeNull()
  expect((await link(b)).json().id).not.toBe(links[0].id)
  expect((await link(a, 'fixture:missing')).statusCode).toBe(404)
  const state = (await get('/api/state')).json()
  expect(state.assets.map(({ id }: { id: string }) => id).sort()).toEqual(
    [manual.json().id, links[0].id].sort(),
  )
  expect(state.events).toEqual([])
  expect(state.report.positions).toEqual([])
})

it('mantém a última carga válida em falha, reaproveita cache e conserva o instrumento removido', async () => {
  const load = vi.fn(async () => [batch([first, second])])
  const providers = [
    { name: 'Fonte sintética', kinds: ['Criptomoeda'] as const satisfies CatalogBatch['kind'][], load },
  ]
  const now = new Date(at)
  await expect(refreshCatalog(db, { providers, force: true, now })).resolves.toEqual([
    { provider: 'Fonte sintética', status: 'UPDATED' },
  ])
  await expect(refreshCatalog(db, { providers, now })).resolves.toEqual([
    { provider: 'Fonte sintética', status: 'CACHED' },
  ])
  expect(load).toHaveBeenCalledTimes(1)
  load.mockRejectedValueOnce(new Error('Provedor fora do ar — sintético'))
  const future = new Date(`${otherDay}T12:00:00Z`)
  expect(await refreshCatalog(db, { providers, now: future })).toEqual([
    { provider: 'Fonte sintética', status: 'FAILED', code: 'CARGA_INVALIDA' },
  ])
  expect(await db.query(sql`SELECT status FROM catalog_instruments WHERE id=${second.id}`)).toEqual([
    { status: 'ACTIVE' },
  ])
  load.mockResolvedValueOnce([batch([{ ...first, referenceDate: otherDay }], otherDay)])
  await expect(refreshCatalog(db, { providers, now: future })).resolves.toEqual([
    { provider: 'Fonte sintética', status: 'UPDATED' },
  ])
  expect(
    await db.query(sql`SELECT id,status,rank FROM catalog_instruments WHERE id=${second.id}`),
  ).toEqual([{ id: second.id, status: 'OUT_OF_RANKING', rank: 1 }])
  expect(
    await db.query(
      sql`SELECT reference_date FROM catalog_observations WHERE instrument_id=${first.id} ORDER BY reference_date`,
    ),
  ).toEqual([{ reference_date: date }, { reference_date: otherDay }])
  const cookies = await session()
  const inactive = await api.inject({ url: '/api/catalog?q=VERTTEST&includeInactive=true', cookies })
  expect(inactive.json().total).toBe(2)
  expect((await api.inject({ url: '/api/catalog?q=VERTTEST', cookies })).json().total).toBe(1)
})

it('semeia referências sem rede nem duplicatas, incluindo moedas e caixa distintos', async () => {
  await seedCatalog(db, at)
  await seedCatalog(db, at)
  const anchors = await db.query<{ id: string }>(
    sql`SELECT id FROM catalog_instruments WHERE id IN (
      'coingecko:bitcoin','coingecko:usd-coin','coingecko:ethereum','us:XNAS:IBIT',
      'iso4217:BRL','iso4217:USD','cash:BRL','cash:USD') ORDER BY id`,
  )
  expect(anchors).toHaveLength(8)
})

it('distingue categoria stablecoin e preserva as casas decimais do provedor', async () => {
  const bitcoin =
    '{"id":"bitcoin","symbol":"btc","name":"Bitcoin","market_cap":999999999999999.00001,"last_updated":"2026-06-20T10:00:00Z"}'
  const stable =
    '{"id":"usd-coin","symbol":"usdc","name":"USDC","market_cap":50000.001,"last_updated":"2026-06-20T10:00:00Z"}'
  const mock = vi.fn<typeof fetch>(
    async (input) =>
      new Response(
        String(input).includes('category=stablecoins') ? `[${stable}]` : `[${bitcoin},${stable}]`,
      ),
  )
  const [coins, stables] = await cryptoCatalog({ fetch: mock, now: new Date(at) })
  expect(coins.candidates).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: 'coingecko:bitcoin',
        market: 'Bitcoin',
        score: '999999999999999.00001',
      }),
    ]),
  )
  expect(coins.candidates.some((item) => item.ticker === 'USDC')).toBe(false)
  expect(stables.candidates).toEqual([
    expect.objectContaining({ market: 'Global (multi-rede)', ticker: 'USDC', score: '50000.001' }),
  ])
  expect(mock).toHaveBeenCalledTimes(3)
  expect(coins.directory?.items.map((row) => row.kind)).toEqual(['Criptomoeda', 'Stablecoin'])
})

it('respeita a espera da CoinGecko em segundo plano sem prender a consulta interativa', async () => {
  const url = new URL('https://api.coingecko.com/api/v3/coins/list')
  const limited = () => new Response(null, { status: 429, headers: { 'retry-after': '0' } })
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(limited())
    .mockResolvedValueOnce(limited())
    .mockResolvedValueOnce(Response.json([]))
  const ctx = { now: new Date(at), fetch }
  await expect(coinGeckoJson(ctx, url, false)).rejects.toThrow('HTTP_429')
  expect(fetch).toHaveBeenCalledTimes(1)
  await expect(coinGeckoJson(ctx, url)).resolves.toEqual([])
  expect(fetch).toHaveBeenCalledTimes(3)
})

it('lê volume COTAHIST como decimal e não usa o ISIN do subjacente para identificar a opção', () => {
  const record = (kind: string, ticker: string, expiry: string) => {
    const line = Array.from(' '.repeat(245))
    const put = (start: number, value: string) => line.splice(start, value.length, ...value)
    put(0, '0120260620')
    put(10, kind === '010' ? '02' : '78')
    put(12, ticker)
    put(24, kind)
    put(27, 'TESTE')
    put(39, 'ON')
    put(170, '000000000000012345')
    put(188, '0000000003401')
    put(202, expiry)
    put(230, 'BRVERTACNOR9')
    return line.join('')
  }
  const contents = [
    '00COTAHIST',
    record('010', 'VERT3', '99991231'),
    record('070', 'VERTB34', '20270219'),
    record('070', 'VERTB34', '20280218'),
    '99COTAHIST',
  ].join('\n')
  const instruments = b3Instruments(contents, date)
  expect(new Set(instruments.map((item) => item.id)).size).toBe(3)
  expect(instruments).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: 'Ação brasileira', ticker: 'VERT3', score: '123.45' }),
      expect.objectContaining({
        kind: 'Opção',
        identifiers: expect.objectContaining({
          underlyingIsin: 'BRVERTACNOR9',
          strike: '34.01',
          expiry: '2027-02-19',
        }),
      }),
    ]),
  )
})

it('preserva as referências dos EUA na atualização sem inventar volume ou ranking', () => {
  const instruments = usInstruments(
    'Date|Symbol|ShortVolume|ShortExemptVolume|TotalVolume|Market\n20260620|COIN|0|0|1|Q\n1',
    'Symbol|Security Name|Category|Test|Status|Lot|ETF|Next\nCOIN|Coinbase Global, Inc. - Class A Common Stock|Q|N|N|100|N|N\nFile Creation Time:',
    'ACT Symbol|Security Name|Exchange|Symbol|ETF|Lot|Test|Nasdaq\nFile Creation Time:',
    date,
  )
  expect(
    instruments
      .filter((row) => row.pinned)
      .map((row) => row.id)
      .sort(),
  ).toEqual(['us:ARCX:SLV', 'us:XNAS:COIN', 'us:XNAS:IBIT', 'us:XNAS:IPGP', 'us:XNYS:CRCL'])
  expect(instruments.find((row) => row.ticker === 'IPGP')?.score).toBeUndefined()
  expect(instruments.find((row) => row.ticker === 'COIN')?.score).toBe('1')
})

it('não conta a noite nem o fim de semana como horas de pregão em Nova York', () => {
  const close = new Date('2026-03-06T21:00:00Z')
  expect(isEquityQuoteStale(close, new Date('2026-03-08T20:00:00Z'))).toBe(false)
  // A abertura de segunda já é no horário de verão.
  expect(isEquityQuoteStale(close, new Date('2026-03-09T15:29:00Z'))).toBe(false)
  expect(isEquityQuoteStale(close, new Date('2026-03-09T15:31:00Z'))).toBe(true)
})

it('cota SLV e ações por bolsa e moeda, usa a PTAX disponível e preserva a cotação nas falhas', async () => {
  await seedCatalog(db)
  const cookies = await session()
  const now = new Date('2025-08-09T12:00:00Z')
  const close = '2025-08-08T20:00:00.000Z'
  const link = await api.inject({
    url: '/api/catalog/link',
    method: 'POST',
    cookies,
    payload: { id: 'us:ARCX:SLV' },
  })
  expect(link.statusCode).toBe(200)
  const assetId = link.json().id
  for (const ticker of ['crcl', 'coin', 'ipgp']) {
    const search = await api.inject({
      url: `/api/catalog?kind=A%C3%A7%C3%A3o%20internacional&q=${ticker}`,
      cookies,
    })
    expect(search.json().items[0]).toMatchObject({
      ticker: ticker.toUpperCase(),
      currency: 'USD',
      status: 'ACTIVE',
    })
  }
  const account = await api.inject({
    url: '/api/accounts',
    method: 'POST',
    cookies,
    payload: { broker: 'Teste', name: 'Principal' },
  })
  const buy = await api.inject({
    url: '/api/events',
    method: 'POST',
    cookies,
    payload: {
      accountId: account.json().id,
      assetId,
      at: '2025-08-08T15:00:00Z',
      type: 'BUY',
      quantity: '2',
      price: '9',
      currency: 'USD',
    },
  })
  expect(buy.statusCode).toBe(200)
  const ptax = createPtax(db.query, {
    now: () => now,
    fetch: async () =>
      new Response(
        '{"value":[{"cotacaoCompra":4.9,"cotacaoVenda":5,"dataHoraCotacao":"2025-08-08 13:00:00","tipoBoletim":"Fechamento"}]}',
      ),
  })
  await ptax.lookup({ date: '2025-08-08' })
  function quote(symbol: string, exchangeName: string, other: Record<string, unknown> = {}) {
    const meta = {
      symbol,
      exchangeName,
      currency: 'USD',
      instrumentType: symbol === 'SLV' ? 'ETF' : 'EQUITY',
      regularMarketTime: Date.parse(close) / 1000,
      regularMarketPrice: '10.123456789012345678',
      ...other,
    }
    return { symbol, response: [{ meta }] }
  }
  const response = (...result: unknown[]) => Response.json({ spark: { error: null, result } })
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const url = new URL(String(input))
    expect(url.host).toBe('query1.finance.yahoo.com')
    expect(url.searchParams.get('symbols')?.split(',').sort()).toEqual([
      'COIN',
      'CRCL',
      'IBIT',
      'IPGP',
      'SLV',
    ])
    return response(
      quote('CRCL', 'NYQ'),
      quote('SLV', 'PCX'),
      quote('COIN', 'NMS'),
      quote('IPGP', 'NMS'),
      quote('IBIT', 'NGM', { currency: 'CAD', instrumentType: 'ETF' }),
    )
  })
  expect(await refreshEquityQuotes(db.query, { now, fetch })).toBe(4)
  fetch.mockResolvedValueOnce(
    response(
      quote('SLV', 'NYQ'),
      quote('SLV', 'PCX', { regularMarketTime: now.valueOf() / 1000 + 1 }),
      quote('SLV', 'PCX', { regularMarketPrice: '0' }),
      quote('SLV', 'PCX', { regularMarketTime: Date.parse(close) / 1000 - 1 }),
    ),
  )
  expect(await refreshEquityQuotes(db.query, { now, fetch })).toBe(0)
  fetch.mockResolvedValueOnce(new Response(null, { status: 503 }))
  await expect(refreshEquityQuotes(db.query, { now, fetch })).rejects.toThrow('HTTP_503')
  const state = (await api.inject({ url: '/api/state?base=BRL', cookies })).json()
  expect(state.marketQuotes).toMatchObject([
    {
      assetId,
      at: close,
      usd: '10.123456789012345678',
      brl: '50.61728394506172839',
      fxReference: { source: 'BCB/PTAX', effectiveDate: '2025-08-08', side: 'sell' },
    },
  ])
  expect(state.report.positions[0]).toMatchObject({ marketValue: '101.23456789012345678', cost: null })
  expect(state.events[0].fx).toBeUndefined()
  const prior = (await api.inject({ url: '/api/state?through=2025-08-08T19:59:59Z', cookies })).json()
  expect(prior.report.positions[0].marketValue).toBeNull()
})

it('busca fora do ranking, consulta a B3 sob demanda e acompanha o vínculo sem criar saldo', async () => {
  const stock: Candidate = {
    ...first,
    id: 'b3:BRTESTACNOR1',
    kind: 'Ação brasileira',
    market: 'BVMF',
    currency: 'BRL',
    ticker: 'TSTB3',
    identifiers: { b3: 'TSTB3', isin: 'BRTESTACNOR1' },
  }
  const etf: Candidate = {
    ...stock,
    id: 'b3:BRTESTCTF001',
    ticker: 'TSTB11',
    kind: 'ETF',
    identifiers: { b3: 'TSTB11', isin: 'BRTESTCTF001' },
  }
  const update: CatalogBatch = {
    ...batch([stock]),
    kind: stock.kind,
    directory: { provider: 'B3', items: [stock, etf] },
  }
  await publishCatalog(db, [update], at)
  const cookies = await session()
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    const symbols = new URL(String(input)).searchParams.get('symbols')
    const symbol = 'TSTB11.SA'
    return Response.json({
      spark: {
        error: null,
        result: symbols?.includes(symbol)
          ? [
              {
                symbol,
                response: [
                  {
                    meta: {
                      symbol,
                      currency: 'BRL',
                      exchangeName: 'SAO',
                      instrumentType: 'EQUITY',
                      regularMarketTime: Date.parse('2025-09-08T20:00:00Z') / 1000,
                      regularMarketPrice: 25.75,
                    },
                  },
                ],
              },
            ]
          : [],
      },
    })
  })
  const server = await createApi(db, { loadQuote: createQuoteLookup(db.query, fetcher) })
  try {
    const search = await server.inject({ url: '/api/catalog?q=tstb11&kind=ETF', cookies })
    expect(search.json().items).toMatchObject([{ id: etf.id, rank: null, assetId: null }])
    const request = { url: '/api/catalog/quote', method: 'POST' as const, payload: { id: etf.id } }
    expect((await server.inject(request)).statusCode).toBe(401)
    expect(
      (await server.inject({ ...request, cookies, payload: { id: 'b3:desconhecido' } })).statusCode,
    ).toBe(404)
    expect(fetcher).not.toHaveBeenCalled()
    await refreshEquityQuotes(db.query, { fetch: fetcher, now: new Date() }, 'B3')
    expect(new URL(String(fetcher.mock.calls[0][0])).searchParams.get('symbols')).toBe('TSTB3.SA')
    fetcher.mockClear()
    const previews = await Promise.all([
      server.inject({ ...request, cookies }),
      server.inject({ ...request, cookies }),
    ])
    for (const result of previews)
      expect(result.json()).toMatchObject({ quote: { brl: '25.75', usd: null } })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(new URL(String(fetcher.mock.calls[0][0])).searchParams.get('symbols')).toBe('TSTB11.SA')
    const read = async () => (await server.inject({ url: '/api/state', cookies })).json()
    expect((await read()).assets).toEqual([])
    const link = await server.inject({ ...request, url: '/api/catalog/link', cookies })
    expect(link.json().created).toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(1)
    await publishCatalog(db, [update], at)
    const ptax = createPtax(db.query, {
      now: () => new Date('2025-09-09T12:00:00Z'),
      fetch: async () =>
        new Response(
          '{"value":[{"cotacaoCompra":5,"cotacaoVenda":5,"dataHoraCotacao":"2025-09-08 13:00:00","tipoBoletim":"Fechamento"}]}',
        ),
    })
    await ptax.lookup({ date: '2025-09-08' })
    const state = await read()
    expect(state.events).toEqual([])
    expect(state.report.positions).toEqual([])
    expect(state.marketQuotes).toMatchObject([{ assetId: link.json().id, brl: '25.75', usd: '5.15' }])
    await refreshEquityQuotes(db.query, { fetch: fetcher, now: new Date() }, 'B3')
    expect(new URL(String(fetcher.mock.calls.at(-1)?.[0])).searchParams.get('symbols')).toContain(
      'TSTB11.SA',
    )
    const other = await session()
    expect((await server.inject({ url: '/api/state', cookies: other })).json().assets).toEqual([])
  } finally {
    await server.close()
  }
})

it('continua após falha de um lote, mas respeita o bloqueio da fonte', async () => {
  const items = ['us:ARCX:SLV', 'us:XNAS:COIN'].map((id) => ({ id }))
  const collect = vi.fn(async () => 1).mockRejectedValueOnce(new CatalogSourceError('REDE'))
  await expect(collectBatches(db.query, items, 1, undefined, collect)).rejects.toThrow('REDE')
  expect(collect).toHaveBeenCalledTimes(2)
  collect.mockClear().mockRejectedValueOnce(new CatalogSourceError('HTTP_429'))
  await expect(collectBatches(db.query, items, 1, undefined, collect)).rejects.toThrow('HTTP_429')
  expect(collect).toHaveBeenCalledTimes(1)
})

it('atualiza os preços acompanhados, distingue confirmação de preço novo e isola o resumo', async () => {
  await seedCatalog(db)
  const cookies = await session()
  const other = await session()
  const symbol = 'SLV'
  const at = '2026-01-02T21:00:00.000Z'
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input))
    if (!url.searchParams.get('symbols')?.includes(symbol)) return new Response(null, { status: 503 })
    return Response.json({
      spark: {
        error: null,
        result: [
          {
            symbol,
            response: [
              {
                meta: {
                  symbol,
                  currency: 'USD',
                  exchangeName: 'PCX',
                  regularMarketTime: Date.parse(at) / 1000,
                  regularMarketPrice: '11.000000000000000001',
                  instrumentType: 'ETF',
                },
              },
            ],
          },
        ],
      },
    })
  })
  const app = await createApi(db, { quoteFetch: fetcher })
  try {
    const refresh = { url: '/api/quotes/refresh', method: 'POST' as const, payload: {} }
    expect((await app.inject(refresh)).statusCode).toBe(401)
    const link = await app.inject({
      ...refresh,
      url: '/api/catalog/link',
      cookies,
      payload: { id: 'us:ARCX:SLV' },
    })
    expect(link.statusCode).toBe(200)
    const reset = () =>
      db.query(sql`UPDATE catalog_instruments SET quote_attempted_at=NULL WHERE id='us:ARCX:SLV'`)
    await reset()
    expect((await app.inject({ ...refresh, cookies: other })).json()).toEqual({
      updated: 0,
      unchanged: 0,
      cached: 0,
      failed: 0,
    })
    expect(fetcher).not.toHaveBeenCalled()
    const update = async () => (await app.inject({ ...refresh, cookies })).json()
    expect(await update()).toEqual({ updated: 1, unchanged: 0, cached: 0, failed: 0 })
    const before = fetcher.mock.calls.length
    expect(await update()).toMatchObject({ cached: 1 })
    expect(fetcher).toHaveBeenCalledTimes(before)
    await reset()
    expect(await update()).toMatchObject({ unchanged: 1, updated: 0 })
    await reset()
    fetcher.mockImplementation(async () => new Response(null, { status: 503 }))
    expect(await update()).toMatchObject({ failed: 1 })
    const state = (await app.inject({ url: '/api/state', cookies })).json()
    expect(state.marketQuotes).toMatchObject([{ at, usd: '11.000000000000000001' }])
    expect(state.events).toEqual([])
  } finally {
    await app.close()
  }
})
