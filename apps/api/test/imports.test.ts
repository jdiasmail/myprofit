import { strToU8, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { ledger } from '../../../packages/domain/test/fixtures.ts'
import { type ImportInput, preview } from '../src/imports.ts'

async function read(content: string, extra: Partial<ImportInput> = {}) {
  return (await preview({ accountId: 'cb', filename: 'bolsa.csv', content, ...extra }, ledger([]))).rows
}
it.each([
  [
    'MyProfit',
    'Data Pregão;Movimentação;Código Ativo;Quantidade;Preço Unitário;Taxa Operacional\n01/01/2025;Compra;BTC;0,12345678;45.000,00;0,25',
  ],
  [
    'Interactive Brokers Flex Query',
    'Date/Time,Buy/Sell,Symbol,Quantity,TradePrice,IBCommission,CurrencyPrimary\n20250101;000000,BUY,BTC,0.12345678,45000,-0.25,USD',
  ],
  [
    'Binance',
    'Date(UTC),Side,Pair,Executed,Price,Fee\n2025-01-01 00:00:00,BUY,BTCUSD,0.12345678BTC,45000,0.25',
  ],
  [
    'Coinbase',
    'Timestamp,Transaction Type,Asset,Quantity Transacted,Price at Transaction,Fees and/or Spread,Price Currency\n2025-01-01T00:00:00Z,Buy,BTC,0.12345678,$45000,$0.25,USD',
  ],
  [
    'Bybit',
    'Filled Time(UTC),Side,Trading Pair,Filled Qty,Filled Price,Trading Fee\n2025-01-01 00:00:00,Buy,BTC/USD,0.12345678,45000,0.25',
  ],
  [
    '',
    '|at|type|ticker|quantity|price|fee|\n|--|--|--|--|--|--|\n|2025-01-01|BUY|BTC|0.12345678|45000|0.25|',
  ],
  ['', 'at\ttype\tticker\tquantity\tprice\tfee\n2025-01-01\tBUY\tBTC\t0.12345678\t45000\t0.25'],
])('interpreta cabeçalhos tabulares: %s', async (adapter, content) => {
  expect(await read(content, { adapter })).toMatchObject([
    {
      event: {
        at: '2025-01-01T00:00:00.000Z',
        type: 'BUY',
        assetId: 'btc',
        quantity: '0.12345678',
        price: '45000',
        fee: '0.25',
        currency: 'USD',
      },
    },
  ])
})
it('preserva células decimais em XLSX', async () => {
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  const xml = (body: string) => strToU8(`<?xml version="1.0" encoding="UTF-8"?>${body}`)
  const rows = [
    ['at', 'type', 'ticker', 'quantity'],
    ['2025-01-01', 'BUY', 'BTC', '0.123456789012345678'],
  ]
  const sheet = rows
    .map(
      (row, i) =>
        `<row r="${i + 1}">${row.map((v, j) => `<c r="${'ABCD'[j]}${i + 1}" t="${i === 1 && j === 3 ? 'n' : 'str'}"><v>${v}</v></c>`).join('')}</row>`,
    )
    .join('')
  const file = zipSync({
    'xl/workbook.xml': xml(
      `<workbook xmlns="${ns}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ),
    'xl/_rels/workbook.xml.rels': xml(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    ),
    'xl/worksheets/sheet1.xml': xml(
      `<worksheet xmlns="${ns}"><dimension ref="A1:D2"/><sheetData>${sheet}</sheetData></worksheet>`,
    ),
  })
  expect(await read(Buffer.from(file).toString('base64'), { filename: 'teste.xlsx' })).toMatchObject([
    { event: { quantity: '0.123456789012345678' } },
  ])
})
it('mapeamento manual e duplicatas exatas; ID externo conflitante bloqueia o lote', async () => {
  const rows = await read(
    'dia,type,ticker,lotes,externalId\n2025-01-01,BUY,BTC,1,abc\n2025-01-01,BUY,BTC,1,abc\n2025-01-01,BUY,BTC,2,abc',
    { mapping: { at: 'dia', quantity: 'lotes' } },
  )
  expect(rows).toMatchObject([
    { duplicate: false },
    { duplicate: true },
    { error: expect.stringMatching(/ID externo/) },
  ])
})
it('agrega só as duas pernas assinadas de uma mesma permuta', async () => {
  const rows = await read(
    'at,type,ticker,quantity,externalId,price\n2025-01-01,SWAP,SOL,5,trade,10\n2025-01-01,SWAP,BTC,-0.01,trade,5000',
  )
  expect(rows).toMatchObject([
    {
      event: {
        type: 'SWAP',
        assetId: 'btc',
        quantity: '0.01',
        toAssetId: 'sol',
        toQuantity: '5',
        gross: '50',
      },
    },
    { duplicate: true },
  ])
})
it('não converte USDT implicitamente e não permite ticker ambíguo', async () => {
  const rows = await read('at,type,pair,quantity,price\n2025-01-01,BUY,BTCUSDT,0.2,100', {
    adapter: 'Binance',
  })
  expect(rows[0].error).toBeTruthy()
  const data = ledger([])
  data.assets.push({ ...data.assets[0], id: 'another', market: 'Global' })
  const result = await preview(
    { accountId: 'cb', filename: 't.csv', content: 'at,type,ticker,quantity\n2025-01-01,BUY,BTC,2' },
    data,
  )
  expect(result.rows[0].error).toContain('ambíguo')
})

it('resolve identificação ambígua por linha, preservando mercado e recusando ID alheio', async () => {
  const data = ledger([])
  data.assets.push({
    ...data.assets[0],
    id: 'test-other',
    market: 'Mercado sintético',
    identifiers: { TEST: 'fixture-123' },
  })
  const input = {
    accountId: 'cb',
    filename: 'fixture.csv',
    content:
      'at,type,ticker,quantity,price,externalId\n2025-01-01,BUY,BTC,2,100,fixture-a\n2025-01-02,BUY,fixture-123,1,100,fixture-b',
  }
  expect((await preview(input, data)).rows).toMatchObject([
    { assetIssue: { symbol: 'BTC', field: 'assetId' } },
    { event: { assetId: 'test-other' } },
  ])
  expect(
    (await preview({ ...input, assetOverrides: { 1: { assetId: 'btc' } } }, data)).rows,
  ).toMatchObject([
    { event: { assetId: 'btc' }, duplicate: false },
    { event: { assetId: 'test-other' }, duplicate: false },
  ])
  expect(
    (await preview({ ...input, assetOverrides: { 1: { assetId: 'private-foreign-id' } } }, data))
      .rows[0],
  ).toMatchObject({
    assetIssue: { symbol: 'BTC', field: 'assetId' },
  })
})
