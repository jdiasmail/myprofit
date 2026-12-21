import {
  cashValueError,
  type Data,
  type EventInput,
  eventSchema,
  isSettlementAsset,
  withCashUnits,
} from '@carteira/domain'
import { parse } from 'csv-parse/sync'
import { Decimal } from 'decimal.js'
import { unzipSync } from 'fflate'
import readXlsxFile from 'read-excel-file/node'
import { z } from 'zod'
import { RequestError } from './security.ts'

const assetFields = ['assetId', 'toAssetId', 'feeAssetId', 'cashAssetId'] as const
type AssetField = (typeof assetFields)[number]
const privateId = z.string().min(1).max(128)

export const importSchema = z.strictObject({
  filename: z.string().min(1).max(256),
  content: z.string().min(1).max(7000000),
  accountId: z.string().min(1),
  assetId: z.string().min(1).optional(),
  mapping: z.record(z.string().max(64), z.string().max(128)).optional(),
  adapter: z.string().max(100).optional(),
  assetOverrides: z
    .record(z.string().regex(/^[1-9]\d{0,3}$/), z.partialRecord(z.enum(assetFields), privateId))
    .optional(),
})
export type ImportInput = z.infer<typeof importSchema>
export type ImportRow = {
  line: number
  event?: EventInput
  error?: string
  duplicate?: boolean
  assetIssue?: { symbol: string; field: AssetField }
}
type Row = Record<string, string>
type Headers = Record<string, string[]>
const common: Headers = {
  at: [
    'data',
    'date',
    'datahora',
    'data da operação',
    'trade date',
    'timestamp',
    'time',
    'datetime',
    'data do negócio',
  ],
  ticker: ['symbol', 'ativo', 'asset', 'moeda base', 'código', 'papel', 'produto'],
  type: [
    'operação',
    'operação c/v',
    'tipo',
    'tipo de operação',
    'natureza',
    'transaction type',
    'side',
    'buy/sell',
    'c/v',
  ],
  quantity: ['quantidade', 'qtd', 'qty', 'amount', 'volume', 'quant.', 'executed qty'],
  currency: ['moeda', 'currency primary', 'currencyprimary', 'quote currency', 'moeda de negociação'],
  price: [
    'preço',
    'preço unitário',
    'preco medio',
    'unit price',
    'trade price',
    'tradeprice',
    'preco unit',
    'spot price at transaction',
  ],
  fee: ['taxa', 'taxas', 'comissão', 'commission', 'corretagem', 'custos', 'fees'],
  gross: ['valor bruto', 'subtotal', 'gross amount'],
  fx: ['câmbio', 'dolar', 'usdbrl'],
  externalId: ['id', 'order id', 'trade id', 'exec id', 'id da operação'],
  note: ['observação', 'notes'],
  toAssetId: ['destino', 'receive asset'],
  toQuantity: ['quantidade destino', 'receive quantity'],
  feeAssetId: ['fee coin', 'fee asset', 'moeda da taxa'],
  feePrice: ['preço da taxa'],
  reportedQuantity: ['saldo após operação'],
  reportedAverage: ['médio após operação'],
}
// Profiles describe tabular trade exports only. Never equate stablecoins and USD.
const profiles: Record<string, Headers> = {
  myprofit: {
    at: ['data pregão', 'data negociação'],
    ticker: ['codigo ativo', 'código negociação'],
    type: ['movimentação', 'negócio'],
    fee: ['taxa operacional'],
  },
  interactivebrokers: {
    at: ['date/time', 'tradedate'],
    externalId: ['ibexecid', 'tradeid'],
    fee: ['ibcommission'],
    feeAssetId: ['ibcommissioncurrency'],
  },
  binance: {
    at: ['date(utc)', 'time(utc)'],
    ticker: ['base asset', 'pair'],
    quantity: ['executed', 'executed amount'],
    type: ['operation'],
  },
  coinbase: {
    quantity: ['quantity transacted'],
    price: ['price at transaction'],
    currency: ['price currency', 'spot price currency'],
    fee: ['fees and/or spread', 'fees and/or spread (usd)'],
  },
  bybit: {
    ticker: ['contracts', 'trading pair'],
    quantity: ['filled qty', 'exec qty'],
    price: ['filled price', 'exec price'],
    at: ['transaction time', 'filled time(utc)'],
    fee: ['trading fee', 'exec fee'],
  },
}
const clean = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
function formatDate(s: string) {
  const dated = s
    .replace(/^(\d\d)\/(\d\d)\/(\d{4})/, '$3-$2-$1')
    .replace(/^(\d{4})(\d\d)(\d\d)/, '$1-$2-$3')
    .replace(/[ ;](?=\d\d:?\d\d)/, 'T')
    .replace(/T(\d\d)(\d\d)(\d\d)/, 'T$1:$2:$3')
    .replace(/ UTC$/, 'Z')
  if (/^\d{4}-\d\d-\d\d$/.test(dated)) return `${dated}T00:00:00Z`
  if (/T\d\d:\d\d(:\d\d(\.\d+)?)?$/.test(dated)) return `${dated}Z`
  return dated
}
function decimal(input: string) {
  let s = input.replace(/^(R\$|US\$|\$)\s*/i, '').trim()
  if (s.includes(',') && s.lastIndexOf(',') > s.lastIndexOf('.'))
    s = s.replaceAll('.', '').replace(',', '.')
  else if (/^\d{1,3}(,\d{3})+\.\d+$/.test(s)) s = s.replaceAll(',', '')
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(s)) throw Error(`Decimal inválido: ${input.slice(0, 60)}`)
  return new Decimal(s).toFixed()
}
class ImportAssetError extends Error {
  readonly issue: NonNullable<ImportRow['assetIssue']>
  constructor(value: string, field: AssetField) {
    const symbol = value.slice(0, 80)
    super(`Ativo não cadastrado ou ambíguo: ${symbol}`)
    this.issue = { symbol, field }
  }
}

function resolveAsset(value: string, field: AssetField, data: Data, override?: string) {
  const id = data.assets.find((a) => a.id === (override ?? value))
  if (id) return id
  if (override) throw new ImportAssetError(value, field)
  const normalized = value.toUpperCase()
  const matches = data.assets.filter(
    (a) =>
      a.ticker.toUpperCase() === normalized ||
      Object.values(a.identifiers ?? {}).some((id) => id.toUpperCase() === normalized),
  )
  if (matches.length !== 1) throw new ImportAssetError(value, field)
  return matches[0]
}
function normalize(row: Row, input: ImportInput, data: Data, line: number) {
  const alias = clean(input.adapter ?? '')
  const name =
    alias.includes('interactivebrokers') || alias.startsWith('ibkr') || alias === 'flexquery'
      ? 'interactivebrokers'
      : alias
  const profile = profiles[name] ?? {}
  function field(key: string) {
    const choices = input.mapping?.[key]
      ? [input.mapping[key]]
      : [key, ...(profile[key] ?? []), ...(common[key] ?? [])]
    for (const h of choices) {
      const value = row[clean(h)]
      if (value) return value
    }
    return undefined
  }
  const side = field('type') ?? ''
  const types: Row = {
    compra: 'BUY',
    c: 'BUY',
    b: 'BUY',
    v: 'SELL',
    venda: 'SELL',
    s: 'SELL',
    dividendo: 'DIVIDEND',
    dividendos: 'DIVIDEND',
    deposito: 'DEPOSIT',
    saque: 'WITHDRAWAL',
    juros: 'INTEREST',
    permuta: 'SWAP',
    transferencia: 'TRANSFER',
    comprar: 'BUY',
    vender: 'SELL',
  }
  const type = types[clean(side)] ?? side.toUpperCase()
  let symbol = field('assetId') ?? field('ticker') ?? input.assetId ?? ''
  let currency = field('currency')
  if (name === 'binance' || name === 'bybit') {
    const pair = symbol.match(/^(.+?)[/-]?(USD|BRL|USDT|USDC)$/i)
    if (pair) {
      symbol = pair[1]
      currency ??= pair[2]
    }
  }
  const override = input.assetOverrides?.[line]
  const asset = resolveAsset(symbol, 'assetId', data, override?.assetId)
  currency = (currency ?? asset.currency).toUpperCase()
  let rawQty = field('quantity') ?? ''
  if (name === 'binance' && rawQty.toUpperCase().endsWith(asset.ticker.toUpperCase()))
    rawQty = rawQty.slice(0, -asset.ticker.length).trim()
  let quantity = decimal(rawQty)
  if (type === 'SELL' && name === 'interactivebrokers') quantity = new Decimal(quantity).abs().toFixed()
  const candidate: Row = {
    type,
    at: formatDate(field('at') ?? ''),
    quantity,
    assetId: asset.id,
    currency,
    accountId: input.accountId,
  }
  for (const key of [
    'price',
    'gross',
    'fx',
    'fee',
    'feePrice',
    'toQuantity',
    'reportedQuantity',
    'reportedAverage',
  ]) {
    const v = field(key)
    if (!v) continue
    const value = decimal(v)
    candidate[key] =
      key === 'fee' && name === 'interactivebrokers' ? new Decimal(value).abs().toFixed() : value
  }
  for (const key of assetFields.slice(1)) {
    const v = field(key)
    if (v && !(key === 'feeAssetId' && v.toUpperCase() === currency))
      candidate[key] = resolveAsset(v, key, data, override?.[key]).id
  }
  for (const key of ['externalId', 'note', 'toAccountId']) {
    const v = field(key)
    if (v) candidate[key] = v
  }
  if (candidate.toAccountId && !data.accounts.some((a) => a.id === candidate.toAccountId))
    throw Error('Conta de destino inválida')
  return candidate
}
function validate(candidate: Row, data: Data) {
  const cash = candidate.cashAssetId
  const { cashAssetId: _, ...input } = candidate
  if (
    cash &&
    !data.assets.some(
      (a) => a.id === cash && a.id !== input.assetId && isSettlementAsset(a, input.currency),
    )
  )
    throw Error('Caixa incompatível com a moeda ou ativo da operação')
  const result = eventSchema.safeParse(cash ? { ...input, metadata: { cashAssetId: cash } } : input)
  if (!result.success)
    throw Error(result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '))
  const instrument = data.assets.find((a) => a.id === result.data.assetId)
  const payer = result.data.feeAssetId
    ? data.assets.find((a) => a.id === result.data.feeAssetId)
    : undefined
  const error = cashValueError(result.data, instrument, payer)
  if (error) throw Error(error)
  return withCashUnits(result.data, instrument, payer)
}

// Two signed lines may represent one exchange. Join only with an explicit, common
// transaction ID. Do not infer a match from the amount or timestamp alone.
function combineSwap(legs: Row[]) {
  const out = legs.find((leg) => new Decimal(leg.quantity).lt(0))
  const incoming = legs.find((leg) => new Decimal(leg.quantity).gt(0))
  if (
    legs.length !== 2 ||
    !out ||
    !incoming ||
    out.at !== incoming.at ||
    out.currency !== incoming.currency
  )
    throw Error('Permuta exige uma saída e uma entrada na mesma data e moeda.')
  const merged: Row = {
    ...out,
    quantity: new Decimal(out.quantity).abs().toFixed(),
    toAssetId: incoming.assetId,
    toQuantity: incoming.quantity,
  }
  for (const key of ['fee', 'feeAssetId', 'feePrice', 'fx']) {
    if (!incoming[key] || (key === 'fee' && incoming[key] === '0')) continue
    if (out[key] && out[key] !== '0' && out[key] !== incoming[key])
      throw Error(`Dados divergentes nas pontas da permuta: ${key}`)
    merged[key] = incoming[key]
  }
  const precise = Decimal.clone({ precision: 60 })
  const fair =
    incoming.gross ??
    (incoming.price ? new precise(incoming.quantity).mul(incoming.price).toFixed() : undefined)
  if (fair && merged.gross && !new precise(fair).eq(merged.gross))
    throw Error('Valores brutos divergentes na permuta')
  if (fair) merged.gross = fair
  return merged
}
function asRow(headers: string[], values: unknown[]) {
  if (headers.length !== values.length) throw Error('Número de colunas divergente')
  return Object.fromEntries(
    headers.map((k, i) => {
      const v = values[i]
      if (typeof v === 'number' && !Number.isSafeInteger(v))
        throw Error('Envie decimais do JSON como strings para preservar precisão.')
      return [clean(k), v instanceof Date ? v.toISOString() : String(v ?? '').trim()]
    }),
  )
}
async function parseRows(input: ImportInput): Promise<Row[]> {
  const text = input.content.trim().replace(/^\uFEFF/, '')
  if (text.startsWith('[')) {
    const rows = z
      .array(z.record(z.string(), z.union([z.string(), z.number(), z.null()])))
      .parse(JSON.parse(text))
    return rows.map((r) => asRow(Object.keys(r), Object.values(r)))
  }
  let table: unknown[][]
  if (/\.xlsx$/i.test(input.filename) || text.startsWith('UEsDB')) {
    const bytes = Buffer.from(text, 'base64')
    let size = 0,
      count = 0
    unzipSync(bytes, {
      filter: (f) => {
        size += f.originalSize
        if (++count > 500 || size > 16000000) throw Error('Planilha muito grande')
        return false
      },
    })
    table = await readXlsxFile(bytes, { parseNumber: (n: string) => n })
  } else {
    const lines = text.split(/\r?\n/)
    const header = lines[0]
    if (header.includes('|')) {
      table = lines
        .filter((line) => line.trim() && !/^\s*\|?[\s:|-]+$/.test(line))
        .map((line) =>
          line
            .trim()
            .replace(/^\||\|$/g, '')
            .split('|')
            .map((c) => c.trim()),
        )
    } else {
      const delimiter = header.includes('\t') ? '\t' : header.includes(';') ? ';' : ','
      table = parse(text, {
        bom: true,
        delimiter,
        trim: true,
        skip_empty_lines: true,
        max_record_size: 64000,
      })
    }
  }
  const keys = table.shift()?.map((k) => String(k ?? '').trim()) ?? []
  if (!keys.length || keys.length > 128 || new Set(keys.map(clean)).size !== keys.length)
    throw Error('Cabeçalhos ausentes ou duplicados')
  return table.map((row) => asRow(keys, row))
}
export async function preview(input: ImportInput, data: Data): Promise<{ rows: ImportRow[] }> {
  let rows: Row[]
  try {
    rows = await parseRows(input)
  } catch {
    throw new RequestError(
      400,
      'Confira o formato, os cabeçalhos e as colunas. Use strings para decimais JSON e uma planilha XLSX de até 16 MB descompactada.',
    )
  }
  if (!rows.length || rows.length > 5000)
    throw new RequestError(400, 'Importe entre 1 e 5.000 linhas por lote.')
  const seen = new Map<string, string>()
  const byId = new Map(data.assets.map((a) => [a.id, a]))
  function key(raw: EventInput) {
    const e = withCashUnits(
      raw,
      byId.get(raw.assetId),
      raw.feeAssetId ? byId.get(raw.feeAssetId) : undefined,
    )
    return JSON.stringify([
      e.accountId,
      e.assetId,
      e.at,
      e.type,
      e.quantity,
      e.price,
      e.gross,
      e.currency,
      e.fee && !new Decimal(e.fee).isZero() ? e.fee : '0',
      e.feeAssetId,
      e.feePrice,
      e.toAssetId,
      e.toQuantity,
      e.toAccountId,
      e.metadata?.fxReference ? undefined : e.fx,
      e.metadata?.cashAssetId,
    ])
  }
  function remember(e: EventInput) {
    const signature = key(e)
    const id = e.externalId ? JSON.stringify([e.accountId, e.externalId]) : signature
    const prev = seen.get(id)
    if (prev && prev !== signature)
      throw Error('ID externo repetido com valores diferentes. Confira as execuções.')
    seen.set(id, signature)
    return prev !== undefined
  }
  for (const e of data.events) remember(e)
  const swaps = new Map<string, number[]>()
  const output: ImportRow[] = rows.map((_, i) => ({ line: i + 1 }))
  const candidates = rows.map((row, i) => {
    try {
      const item = normalize(row, input, data, i + 1)
      if (item.type === 'SWAP' && item.externalId && !item.toAssetId) {
        const group = swaps.get(item.externalId) ?? []
        group.push(i)
        swaps.set(item.externalId, group)
      }
      return item
    } catch (err) {
      output[i].error = err instanceof Error ? err.message : 'Linha inválida'
      if (err instanceof ImportAssetError) output[i].assetIssue = err.issue
      return {} as Row
    }
  })
  for (const [i, item] of candidates.entries()) {
    const row = output[i]
    if (row.error || row.duplicate) continue
    try {
      const legs = item.type === 'SWAP' && !item.toAssetId ? swaps.get(item.externalId) : undefined
      const merged = legs ? combineSwap(legs.map((n) => candidates[n])) : item
      row.event = validate(merged, data)
      row.duplicate = remember(row.event)
      if (legs) output[legs[1]].duplicate = true
    } catch (err) {
      row.error = err instanceof Error ? err.message : 'Linha inválida'
    }
  }
  return { rows: output }
}
