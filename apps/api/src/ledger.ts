import {
  cashValueError,
  type Data,
  type EventInput,
  isSettlementAsset,
  settlementCurrency,
  withCashUnits,
} from '@carteira/domain'
import { Decimal } from 'decimal.js'
import { sql } from 'drizzle-orm'
import { audit } from './auth.ts'
import type { Query } from './db.ts'
import { RequestError } from './security.ts'

const Amount = Decimal.clone({ precision: 100 })
type Pair = { leg: string; debit: string; credit: string; unit: string; amount: string }

// Contas de controle não simulam caixa sem vínculo explícito. Ação
// corporativa registra fator, não uma entrada de unidades fictícia.
export function postings(event: EventInput) {
  const pairs: Pair[] = []
  function post(leg: string, book: string, contra: string, unit: string, amount: Decimal) {
    if (amount.isZero()) return
    const [debit, credit] = amount.isPositive() ? [book, contra] : [contra, book]
    pairs.push({ leg, debit, credit, unit, amount: amount.abs().toFixed() })
  }
  const { assetId, accountId, type, currency, fee, feeAssetId } = event
  const cash = event.metadata?.cashAssetId
  const money = cash ?? currency
  const custody = `custody:${accountId}`
  const settlement = `settlement:${accountId}`
  const quantity = new Amount(event.quantity)
  const gross =
    event.gross !== undefined
      ? new Amount(event.gross)
      : event.price !== undefined
        ? quantity.abs().times(event.price)
        : null
  switch (type) {
    case 'TRANSFER':
      if (!event.toAccountId || event.toAccountId === accountId)
        throw new RequestError(400, 'Informe outra conta de destino.')
      post('transfer', `custody:${event.toAccountId}`, custody, assetId, quantity)
      break
    case 'OPTION_EXERCISE':
    case 'FX_CONVERSION':
    case 'SWAP':
      if (!event.toAssetId || !event.toQuantity || event.toAssetId === assetId)
        throw new RequestError(400, 'Informe outro ativo de destino e quantidade.')
      post('out', 'exchange', custody, assetId, quantity)
      post('in', custody, 'exchange', event.toAssetId, new Amount(event.toQuantity))
      if (type === 'OPTION_EXERCISE' && gross) post('exercise', 'exchange', settlement, currency, gross)
      break
    case 'SPLIT':
    case 'REVERSE_SPLIT':
    case 'CORPORATE_ACTION':
      post('factor', custody, 'issuer', `factor:${assetId}`, quantity)
      break
    case 'TAX':
    case 'FEE':
    case 'DIVIDEND':
    case 'INTEREST': {
      const amount = gross ?? quantity
      post('cash', settlement, type, money, type === 'FEE' || type === 'TAX' ? amount.neg() : amount)
      break
    }
    case 'SELL':
    case 'BUY':
      post('trade', custody, 'exchange', assetId, type === 'BUY' ? quantity : quantity.neg())
      if (gross) post('settlement', settlement, 'exchange', money, type === 'SELL' ? gross : gross.neg())
      break
    case 'OPTION_EXPIRATION':
    case 'WITHDRAWAL':
      post('out', type, custody, assetId, quantity)
      break
    default:
      post('in', custody, type, assetId, quantity)
  }
  if (fee) post('fee', 'fees', feeAssetId ? custody : settlement, feeAssetId ?? money, new Amount(fee))
  if (cash) {
    if (!gross && (type === 'BUY' || type === 'SELL'))
      throw new RequestError(400, 'O lançamento com caixa exige preço ou valor bruto.')
    const value = gross ?? quantity
    const signed = ['SELL', 'DIVIDEND', 'INTEREST'].includes(type) ? value : value.neg()
    const liquid = feeAssetId ? signed : signed.minus(fee ?? '0')
    post('cash-settlement', custody, settlement, cash, liquid)
  }
  return pairs
}

export function assertAsset(data: Data, id: string) {
  if (!data.assets.some((a) => a.id === id))
    throw new RequestError(400, 'Ativo não cadastrado nesta carteira.')
}
export function assertAccount(data: Data, id: string) {
  if (!data.accounts.some((a) => a.id === id))
    throw new RequestError(400, 'Conta não cadastrada nesta carteira.')
}
export function isDuplicate(data: Data, event: EventInput) {
  return (
    !!event.externalId &&
    data.events.some((e) => e.accountId === event.accountId && e.externalId === event.externalId)
  )
}
export async function reverseEvent(query: Query, userId: string, id: string, reason: string) {
  const [row] = await query<{ id: string }>(sql`INSERT INTO reversals(user_id,transaction_id,reason)
    SELECT user_id,id,${reason} FROM active_transactions WHERE user_id=${userId} AND id=${id}
    RETURNING transaction_id AS id`)
  if (!row) throw new RequestError(404, 'Operação não encontrada ou já estornada.')
  await audit(query, userId, 'event.reversed', row)
  return row
}
export async function append(
  query: Query,
  userId: string,
  data: Data,
  event: EventInput,
  source: string,
  batchId: string | null = null,
  correction?: { id: string; replaySeq: string },
) {
  assertAccount(data, event.accountId)
  assertAsset(data, event.assetId)
  if (event.toAccountId) assertAccount(data, event.toAccountId)
  if (event.toAssetId) assertAsset(data, event.toAssetId)
  if (event.feeAssetId) assertAsset(data, event.feeAssetId)
  const instrument = data.assets.find((a) => a.id === event.assetId)
  const payer = event.feeAssetId ? data.assets.find((a) => a.id === event.feeAssetId) : undefined
  const error = cashValueError(event, instrument, payer)
  if (error) throw new RequestError(400, error)
  event = withCashUnits(event, instrument, payer)
  if (event.type === 'FX_CONVERSION') {
    const from = settlementCurrency(instrument)
    const to = settlementCurrency(data.assets.find((asset) => asset.id === event.toAssetId))
    if (!from || !to || from === to || from !== event.currency)
      throw new RequestError(400, 'A conversão exige caixa USD e caixa BRL distintos.')
  }
  const cash = event.metadata?.cashAssetId
  if (cash !== undefined) {
    if (!['BUY', 'SELL', 'DIVIDEND', 'INTEREST', 'FEE', 'TAX'].includes(event.type))
      throw new RequestError(400, 'Tipo de operação incompatível com liquidação em caixa.')
    const cashAsset = data.assets.find((a) => a.id === cash)
    if (!cashAsset || cash === event.assetId || !isSettlementAsset(cashAsset, event.currency))
      throw new RequestError(400, 'Indique outro ativo da carteira como caixa, na moeda da operação.')
  }
  if (isDuplicate(data, event))
    throw new RequestError(409, 'Já existe uma operação com este identificador na conta.')
  const entries = postings(event)
  const [row] = await query<{ id: string }>(sql`INSERT INTO transactions(
      user_id,batch_id,source,payload,corrects_transaction_id,replay_seq)
    VALUES (${userId},${batchId},${source},${JSON.stringify(event)}::jsonb,
      ${correction?.id ?? null},${correction?.replaySeq ?? null}) RETURNING id`)
  if (entries.length) {
    const values = entries.map(
      (e) => sql`(${userId},${row.id},${e.leg},${e.debit},${e.credit},${e.unit},${e.amount})`,
    )
    await query(sql`INSERT INTO ledger_pairs(user_id,transaction_id,leg,debit,credit,unit,amount)
      VALUES ${sql.join(values, sql`, `)}`)
  }
  data.events.push({ ...event, id: row.id, source })
  await audit(query, userId, 'event.created', { id: row.id, batchId })
  return row
}
