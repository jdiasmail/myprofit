import { randomUUID } from 'node:crypto'
import { type ExchangeInput, report, type State } from '@carteira/domain'
import { sql } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApi } from '../src/api.ts'
import { type Database, openDatabase } from '../src/db.ts'

const start = '2025-02-10T14:00:00.000Z'
const first = '2025-02-10T15:00:00.000Z'
const second = '2025-02-10T16:00:00.000Z'
const nextDay = '2025-02-11T15:00:00.000Z'
const fixtureFetch = vi.fn<typeof fetch>(
  async () =>
    new Response(`{"value":[
    {"cotacaoCompra":5.4101,"cotacaoVenda":5.4109,"dataHoraCotacao":"2025-02-10 11:30:00","tipoBoletim":"Fechamento"}
  ]}`),
)

let db: Database
let app: Awaited<ReturnType<typeof createApi>>
let clients = 0
beforeAll(async () => {
  db = await openDatabase({ url: process.env.TEST_DATABASE_URL })
  app = await createApi(db, { ptax: { fetch: fixtureFetch, now: () => new Date(nextDay) } })
  await app.ready()
}, 30_000)
afterAll(async () => {
  await app?.close()
  await db?.close()
})

async function session() {
  const remoteAddress = `192.0.2.${++clients}`
  const registered = await app.inject({
    url: '/api/register',
    method: 'POST',
    remoteAddress,
    payload: { email: `${randomUUID()}@example.test`, password: randomUUID() },
  })
  expect(registered.statusCode, registered.body).toBe(200)
  const cookie = registered.cookies[0]
  const cookies = { [cookie.name]: cookie.value }
  async function post(path: string, payload: object, status = 200, server = app) {
    const result = await server.inject({
      url: `/api/${path}`,
      method: 'POST',
      cookies,
      payload,
      remoteAddress,
    })
    expect(result.statusCode, result.body).toBe(status)
    return result.json()
  }
  const { id: accountId } = await post('accounts', { broker: 'Corretora sintética', name: 'Teste' })

  async function asset(
    ticker: string,
    kind = 'Criptomoeda',
    currency = 'USD',
    market = 'Teste',
    identifiers?: Record<string, string>,
  ): Promise<string> {
    return (
      await post('assets', { ticker, kind, currency, market, name: `Teste ${ticker}`, identifiers })
    ).id
  }
  async function deposit(assetId: string, quantity: string, price: string, currency = 'USD') {
    return post('events', {
      at: start,
      type: 'DEPOSIT',
      accountId,
      assetId,
      quantity,
      price,
      currency,
      fx: '5',
    })
  }
  async function mark(assetId: string, price: string, at = start, currency = 'USD') {
    return post('prices', { assetId, at, price, source: 'Cotação sintética', currency, fx: '5' })
  }
  async function state(base = 'USD'): Promise<State> {
    return (await app.inject({ url: `/api/state?base=${base}`, cookies, remoteAddress })).json()
  }
  function trade(
    fields: Pick<ExchangeInput, 'fromAssetId' | 'fromQuantity' | 'toAssetId' | 'toQuantity'> &
      Partial<ExchangeInput>,
  ): ExchangeInput {
    return { accountId, at: first, fee: '0', currency: 'USD', fx: '5', ...fields }
  }
  function preview(input: ExchangeInput, status = 200) {
    return post('exchanges/preview', input, status)
  }
  function confirm(
    input: ExchangeInput,
    previewToken: string,
    status = 200,
    idempotencyKey = randomUUID(),
    server = app,
  ) {
    return post('exchanges/confirm', { trade: input, previewToken, idempotencyKey }, status, server)
  }
  async function run(input: ExchangeInput) {
    const result = await preview(input)
    expect(result.canConfirm, JSON.stringify(result.warnings)).toBe(true)
    const { id } = await confirm(input, result.previewToken)
    return { id, result }
  }
  return { post, asset, deposit, mark, state, accountId, trade, preview, confirm, run }
}

describe('Trocas sintéticas pela API', () => {
  it('troca BTC e USDC nos dois sentidos sem assumir paridade e realiza a taxa em ETH uma única vez', async () => {
    const s = await session()
    const btc = await s.asset('BTC')
    const usdc = await s.asset('USDC', 'Stablecoin')
    const eth = await s.asset('ETH')
    await s.deposit(btc, '2', '100')
    await s.deposit(usdc, '100', '0.8')
    await s.deposit(eth, '10', '8')
    await s.mark(usdc, '0.8')
    await s.mark(eth, '12')
    const contributionBefore = (await s.state()).report.totals.contributions
    const leg = s.trade({
      fromAssetId: btc,
      fromQuantity: '0.5',
      toAssetId: usdc,
      toQuantity: '50',
      fee: '1',
      feeAssetId: eth,
    })
    const { id, result } = await s.run(leg)
    expect(result).toMatchObject({
      type: 'SWAP',
      exchangeRatio: '100',
      gross: '40',
      net: '28',
      source: 'Cotação sintética',
      feeSource: 'Cotação sintética',
      valuations: {
        USD: {
          gross: '40',
          fee: '12',
          costReleased: '50',
          realized: '-6',
          feeExpense: '12',
          realizedAfterFees: '-18',
        },
        BRL: {
          gross: '200',
          fee: '60',
          costReleased: '250',
          realized: '-30',
          feeExpense: '60',
          realizedAfterFees: '-90',
        },
      },
    })
    expect(result.balances).toEqual([
      expect.objectContaining({ assetId: btc, available: '2', after: '1.5' }),
      expect.objectContaining({ assetId: usdc, available: '100', after: '150' }),
      expect.objectContaining({ assetId: eth, available: '10', after: '9' }),
    ])
    const withFee = await s.state()
    expect(withFee.report.positions.find((p) => p.assetId === btc)).toMatchObject({
      average: '100',
      realized: '-10',
      expenses: '12',
    })
    expect(withFee.report.positions.find((p) => p.assetId === eth)).toMatchObject({
      quantity: '9',
      realized: '4',
      expenses: '0',
    })
    expect(withFee.events.find((e) => e.id === id)).toMatchObject({
      type: 'SWAP',
      fee: '1',
      feeAssetId: eth,
      feePrice: '12',
      gross: '40',
    })
    const reverse = await s.run(
      s.trade({
        at: second,
        fromAssetId: usdc,
        fromQuantity: '25',
        toAssetId: btc,
        toQuantity: '0.2',
      }),
    )
    expect(reverse.result).toMatchObject({ type: 'SWAP', gross: '20', net: '20' })
    const after = await s.state()
    expect(after.report.totals.contributions).toBe(contributionBefore)
    expect(after.report.positions.find((p) => p.assetId === btc)?.quantity).toBe('1.7')
    expect(after.report.positions.find((p) => p.assetId === usdc)?.quantity).toBe('125')
    for (const entry of [reverse.id, id]) {
      await s.post('reverse', { id: entry, reason: 'Estorno do cenário sintético' })
    }
    expect((await s.state()).report.positions.find((p) => p.assetId === eth)).toMatchObject({
      quantity: '10',
      realized: '0',
    })
    const ledger = await db.query<{ reversed: boolean; unit: string }>(sql`
      SELECT unit,reversed FROM ledger_entries WHERE transaction_id=${id}`)
    expect(ledger).toHaveLength(6)
    expect(ledger.every((p) => p.reversed)).toBe(true)
    expect(new Set(ledger.map((p) => p.unit))).toEqual(new Set([btc, usdc, eth]))
  })

  it('troca BTC e ETH nos dois sentidos, inclusive com preço ausente quando só há marca futura ou antiga', async () => {
    const s = await session()
    const btc = await s.asset('BTC')
    const eth = await s.asset('ETH')
    await s.deposit(btc, '1', '100')
    await s.deposit(eth, '10', '10')
    await s.mark(btc, '100', second)
    await s.mark(eth, '10', '2025-02-09T15:00:00.000Z')
    const pending = await s.run(
      s.trade({
        fromAssetId: btc,
        fromQuantity: '0.25',
        toAssetId: eth,
        toQuantity: '2.5',
        fee: undefined,
      }),
    )
    expect(pending.result).toMatchObject({
      type: 'SWAP',
      pricingPending: true,
      gross: null,
      net: null,
      feeValue: '0',
    })
    const initial = await s.state()
    expect(initial.events.find((e) => e.id === pending.id)?.gross).toBeUndefined()
    expect(initial.report.positions.find((p) => p.assetId === eth)).toMatchObject({
      quantity: '12.5',
      cost: null,
    })
    const value = await s.run(
      s.trade({
        at: second,
        fromAssetId: eth,
        fromQuantity: '2.5',
        toAssetId: btc,
        toQuantity: '0.25',
        fee: null,
      }),
    )
    expect(value.result).toMatchObject({
      type: 'SWAP',
      gross: '25',
      feeValue: '0',
      net: '25',
      pricingPending: false,
    })
    expect(value.result.warnings).not.toContain(
      'Taxa não informada. Declare zero se a troca foi isenta.',
    )
    expect((await s.state()).report.positions.find((p) => p.assetId === btc)?.quantity).toBe('1')
  })

  it('liquida IBIT e USD usando SELL/BUY, preservando o BTC direto, composição e aportes', async () => {
    const s = await session()
    const ibit = await s.asset('IBIT', 'ETF')
    const usd = await s.asset('USD', 'Caixa')
    const btc = await s.asset('BTC')
    await s.deposit(btc, '1', '100')
    await s.deposit(usd, '1000', '1')
    await s.deposit(ibit, '100', '30')
    await s.post('holdings', {
      fundId: ibit,
      underlyingId: btc,
      at: start,
      source: 'Fixture sintética',
      value: '0.00056575',
      mode: 'UNITS',
    })
    const sale = await s.run(
      s.trade({
        fromAssetId: ibit,
        fromQuantity: '10',
        toAssetId: usd,
        toQuantity: '400',
        fee: '2',
        feeAssetId: usd,
      }),
    )
    expect(sale.result).toMatchObject({
      type: 'SELL',
      gross: '400',
      net: '398',
      valuations: {
        USD: { costReleased: '300', realized: '98', feeExpense: '0', realizedAfterFees: '98' },
      },
    })
    const buy = await s.run(
      s.trade({
        at: second,
        fromAssetId: usd,
        fromQuantity: '200',
        toAssetId: ibit,
        toQuantity: '5',
        fee: '1',
        feeAssetId: usd,
      }),
    )
    expect(buy.result).toMatchObject({ type: 'BUY', gross: '200', net: '201' })
    const after = await s.state()
    expect(after.report.positions.find((p) => p.assetId === ibit)).toMatchObject({
      quantity: '95',
      cost: '2901',
    })
    expect(after.report.positions.find((p) => p.assetId === usd)?.quantity).toBe('1197')
    expect(after.report.positions.find((p) => p.assetId === btc)?.quantity).toBe('1')
    expect(after.report.exposures.find((p) => p.assetId === btc)?.quantity).toBe('1.05374625')
    expect(after.report.totals.contributions).toBe('4100')
    expect(after.events.map((e) => e.type)).toEqual(['DEPOSIT', 'DEPOSIT', 'DEPOSIT', 'SELL', 'BUY'])
    expect(after.events.slice(-2).every((e) => e.metadata?.cashAssetId === usd && !e.feeAssetId)).toBe(
      true,
    )
  })

  it('converte caixa USD e BRL nos dois sentidos, com câmbio executado distinto da referência e replay offline', async () => {
    const s = await session()
    const usd = await s.asset('USD', 'Moeda fiduciária')
    const brl = await s.asset('BRL', 'Caixa', 'BRL')
    await s.deposit(usd, '100', '1')
    await s.deposit(brl, '1000', '1', 'BRL')
    await s.mark(usd, '1')
    await s.mark(brl, '1', start, 'BRL')
    const toBrl = await s.run(
      s.trade({
        fromAssetId: usd,
        fromQuantity: '20',
        toAssetId: brl,
        toQuantity: '114',
        fx: '5.25',
        feeAssetId: brl,
        fee: '2',
      }),
    )
    expect(toBrl.result).toMatchObject({
      type: 'FX_CONVERSION',
      fx: '5.25',
      executedFx: '5.7',
      valuations: {
        BRL: {
          gross: '114',
          net: '112',
          costReleased: '100',
          realized: '14',
          feeExpense: '2',
          realizedAfterFees: '12',
        },
      },
    })
    const toUsd = await s.run(
      s.trade({
        fromAssetId: brl,
        fromQuantity: '120',
        toAssetId: usd,
        toQuantity: '20',
        at: nextDay,
        fx: '5.26',
        feeAssetId: brl,
        fee: '2',
      }),
    )
    expect(toUsd.result).toMatchObject({
      type: 'FX_CONVERSION',
      currency: 'BRL',
      fx: '5.26',
      executedFx: '6',
      valuations: { BRL: { gross: '120', net: '118', costReleased: '122', realized: '0' } },
    })
    const after = await s.state('BRL')
    expect(after.report.positions.find((p) => p.assetId === usd)).toMatchObject({
      quantity: '100',
      cost: '520',
      realized: '14',
      net: '0',
    })
    expect(after.report.positions.find((p) => p.assetId === brl)).toMatchObject({
      quantity: '990',
      cost: '990',
      expenses: '2',
      net: '0',
    })
    expect(after.events.find((e) => e.id === toBrl.id)).toMatchObject({
      fx: '5.25',
      metadata: { executedFx: '5.7', exchangePriceSource: 'Montantes da execução informados' },
    })
    expect(after.report.history.map((row) => row.contributions)).toEqual(['1500', '1500', '1500'])
    expect(after.report.performance.twr).not.toBeNull()
    expect(after.report.performance.twr).toBe(after.report.performance.nominal)
    expect(after.report.performance.xirr).not.toBeNull()
    const externalFlows = await db.query(sql`SELECT transaction_id FROM cash_flows
      WHERE transaction_id IN (${toBrl.id},${toUsd.id})`)
    expect(externalFlows).toEqual([])
    expect(report(after, 'BRL')).toEqual(after.report)
  })

  it('congela a PTAX oficial da fixture sem substituir taxa ou montante da execução no replay', async () => {
    const s = await session()
    const usd = await s.asset('USD', 'Caixa')
    const brl = await s.asset('BRL', 'Caixa', 'BRL')
    await s.deposit(usd, '100', '1')
    const input = s.trade({
      fromAssetId: usd,
      fromQuantity: '10',
      toAssetId: brl,
      toQuantity: '56',
      fx: undefined,
      fxPolicy: 'exact',
      fxSide: 'buy',
    })
    const { id, result } = await s.run(input)
    expect(result).toMatchObject({
      executedFx: '5.6',
      fx: '5.4101',
      fxSource: 'BCB/PTAX',
      fxReference: {
        requestedDate: '2025-02-10',
        effectiveDate: '2025-02-10',
        side: 'buy',
        previous: false,
      },
      valuations: { BRL: { gross: '56', costReleased: '50', realized: '6' } },
    })
    fixtureFetch.mockClear()
    const after = await s.state('BRL')
    const stored = after.events.find((e) => e.id === id)
    expect(stored?.metadata?.executedFx).toBe('5.6')
    expect(JSON.parse(stored?.metadata?.fxReference ?? '{}')).toEqual(result.fxReference)
    expect(after.report.positions.find((p) => p.assetId === brl)).toMatchObject({
      quantity: '56',
      cost: '56',
    })
    expect(after.report).toEqual(report(after, 'BRL'))
    expect(fixtureFetch).not.toHaveBeenCalled()
  })

  it('preserva montantes de outras moedas, não fabrica equivalência e não chama a PTAX quando desativada', async () => {
    const s = await session()
    const eur = await s.asset('EUR', 'Moeda fiduciária', 'EUR')
    const jpy = await s.asset('JPY', 'Moeda fiduciária', 'JPY')
    const usd = await s.asset('USD', 'Caixa')
    await s.deposit(eur, '100', '1.1')
    fixtureFetch.mockClear()
    const ej = await s.run(
      s.trade({
        fromAssetId: eur,
        fromQuantity: '10',
        toAssetId: jpy,
        toQuantity: '1500',
        fx: undefined,
        fxPolicy: 'none',
      }),
    )
    expect(ej.result).toMatchObject({
      type: 'SWAP',
      gross: null,
      fx: null,
      exchangeRatio: '150',
      pricingPending: true,
    })
    const eu = await s.run(
      s.trade({
        at: second,
        fromAssetId: eur,
        fromQuantity: '10',
        toAssetId: usd,
        toQuantity: '11',
        fx: undefined,
        fxPolicy: 'none',
      }),
    )
    expect(eu.result).toMatchObject({
      type: 'SWAP',
      gross: '11',
      fx: null,
      valuations: { USD: { gross: '11', realized: '0' }, BRL: { gross: null, realized: null } },
    })
    const final = await s.state()
    expect(final.report.positions.find((p) => p.assetId === usd)?.quantity).toBe('11')
    expect(final.report.positions.find((p) => p.assetId === jpy)?.quantity).toBe('1500')
    expect(fixtureFetch).not.toHaveBeenCalled()
  })

  it('exige ativos próprios e distintos, impede saldo insuficiente e protege operações posteriores', async () => {
    const s = await session()
    const other = await session()
    const btc = await s.asset('BTC')
    const eth = await s.asset('ETH')
    const foreign = await other.asset('USDC')
    await s.deposit(btc, '1', '100')
    await s.deposit(eth, '1', '8')
    const defaultInput = s.trade({
      fromAssetId: btc,
      fromQuantity: '0.6',
      toAssetId: eth,
      toQuantity: '1',
    })
    await s.preview({ ...defaultInput, toAssetId: foreign }, 400)
    await s.preview({ ...defaultInput, toAssetId: btc }, 400)
    const insufficient = { ...defaultInput, feeAssetId: btc, fee: '0.5' }
    const missing = await s.preview(insufficient)
    expect(missing).toMatchObject({ canConfirm: false })
    await s.confirm(insufficient, missing.previewToken, 409)
    expect((await s.state()).events).toHaveLength(2)
    await s.run({ ...defaultInput, at: second })
    const retro = await s.preview(defaultInput)
    expect(retro.canConfirm).toBe(false)
    expect(retro.balances[0]).toMatchObject({ available: '1', after: '0.4', laterInsufficient: true })
    await s.confirm(defaultInput, retro.previewToken, 409)
    expect((await s.state()).events).toHaveLength(3)
  })

  it('não altera nem bloqueia conciliação por divergência preexistente não agravada', async () => {
    const s = await session()
    const btc = await s.asset('BTC')
    const eth = await s.asset('ETH')
    await s.deposit(btc, '1', '100')
    const deficit = await s.post('events', {
      accountId: s.accountId,
      at: start,
      assetId: eth,
      type: 'SELL',
      quantity: '3',
      gross: '30',
      fee: '0',
      currency: 'USD',
      fx: '5',
    })
    const exchanged = await s.run(
      s.trade({
        fromAssetId: btc,
        fromQuantity: '0.1',
        toAssetId: eth,
        toQuantity: '1',
        gross: '10',
        priceSource: 'Execução sintética',
      }),
    )
    expect(exchanged.result.balances[1]).toMatchObject({
      available: '-3',
      after: '-2',
      insufficient: false,
    })
    const after = await s.state()
    expect(after.report.issues).toContainEqual(
      expect.objectContaining({ assetId: eth, code: 'NEGATIVE_BALANCE' }),
    )
    expect(after.events.find((event) => event.id === deficit.id)).toMatchObject({
      type: 'SELL',
      quantity: '3',
    })
  })

  it('distingue instrumentos de mesmo ticker e bloqueia um único título cadastrado com outro ticker', async () => {
    const s = await session()
    const first = await s.asset('TOKEN', 'Criptomoeda', 'USD', 'Rede sintética A')
    const second = await s.asset('TOKEN', 'Criptomoeda', 'USD', 'Rede sintética B')
    const a = await s.asset('AAA', 'ETF', 'USD', 'Bolsa sintética A', { isin: 'ZZ0123456789' })
    const b = await s.asset('BBB', 'ETF', 'USD', 'Bolsa sintética B', { isin: 'ZZ0123456789' })
    await s.deposit(first, '2', '10')
    expect(
      (
        await s.run(
          s.trade({
            fromAssetId: first,
            fromQuantity: '1',
            toAssetId: second,
            toQuantity: '1',
          }),
        )
      ).result.type,
    ).toBe('SWAP')
    await s.preview(
      s.trade({
        fromAssetId: a,
        fromQuantity: '1',
        toAssetId: b,
        toQuantity: '1',
      }),
      400,
    )
  })

  it('revalida a prévia, confirma atomicamente, trata o reenvio concorrente e não recria após estorno', async () => {
    const s = await session()
    const btc = await s.asset('BTC')
    const eth = await s.asset('ETH')
    await s.deposit(btc, '2', '100')
    await s.mark(btc, '100')
    const input = s.trade({ fromAssetId: btc, fromQuantity: '0.5', toAssetId: eth, toQuantity: '1' })
    const stale = await s.preview(input)
    expect((await s.state()).events).toHaveLength(1)
    await s.mark(btc, '120')
    await s.confirm(input, stale.previewToken, 409)
    const { previewToken } = await s.preview(input)
    const dialect = new PgDialect()
    const scoped: Database = {
      ...db,
      transaction: (callback) =>
        db.transaction((query) =>
          callback((statement) => {
            if (dialect.sqlToQuery(statement).sql.includes('INSERT INTO exchange_confirmations'))
              throw new Error('Falha sintética após as partidas')
            return query(statement)
          }),
        ),
    }
    const failingApi = await createApi(scoped)
    const key = randomUUID()
    try {
      await s.confirm(input, previewToken, 500, key, failingApi)
    } finally {
      await failingApi.close()
    }
    expect((await s.state()).events).toHaveLength(1)
    const answers = await Promise.all([
      s.confirm(input, previewToken, 200, key),
      s.confirm(input, previewToken, 200, key),
    ])
    expect(answers.filter((row) => !row.duplicate)).toHaveLength(1)
    expect(answers[0].id).toBe(answers[1].id)
    await s.confirm({ ...input, fromQuantity: '0.4' }, previewToken, 409, key)
    const { id } = answers[0]
    await s.post('reverse', { id, reason: 'Estorno do teste de reenvio' })
    expect(await s.confirm(input, previewToken, 200, key)).toEqual({ id, duplicate: true })
    expect((await s.state()).events).toHaveLength(1)
    expect(await db.query(sql`SELECT COUNT(*)::text AS count FROM transactions WHERE id=${id}`)).toEqual(
      [{ count: '1' }],
    )
  })
})
