import {
  asOf,
  type Base,
  type Data,
  type EventInput,
  ExchangeError,
  type ExchangeInput,
  eventSchema,
  exchangeEvent,
  exchangeRatio,
  exchangeValuation,
  type PtaxReference,
  report,
  subtractValues,
  type Trade,
  valueSum,
  worsensBalance,
} from '@carteira/domain'
import { sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { authenticated } from './auth.ts'
import type { Database, Query } from './db.ts'
import { append, assertAccount, assertAsset } from './ledger.ts'
import { recordChanges } from './reconciliation.ts'
import { readData } from './repository.ts'
import { digest, RequestError } from './security.ts'

const amount = z.string().regex(/^\d{1,24}(?:\.\d{1,24})?$/, 'Use um valor decimal com ponto')
const positive = amount.regex(/[1-9]/, 'Deve ser positivo')
const source = z.string().trim().min(1).max(160)

export const exchangeSchema = z
  .strictObject({
    accountId: z.uuid(),
    at: z.iso.datetime({ offset: true }).transform((date) => new Date(date).toISOString()),
    fromAssetId: z.uuid(),
    fromQuantity: positive,
    toAssetId: z.uuid(),
    toQuantity: positive,
    currency: z.enum(['USD', 'BRL']),
    gross: amount.optional(),
    priceSource: source.optional(),
    fee: amount.nullish(),
    feeAssetId: z.uuid().optional(),
    feePrice: amount.optional(),
    feePriceSource: source.optional(),
    fx: positive.optional(),
    fxPolicy: z.enum(['none', 'exact', 'previous']).optional(),
    fxSide: z.enum(['buy', 'sell']).optional(),
  })
  .superRefine((row, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: 'custom', message })
    if (row.fromAssetId === row.toAssetId) issue('Escolha instrumentos distintos.')
    if (Boolean(row.gross) !== Boolean(row.priceSource))
      issue('Informe juntos o valor justo bruto e sua fonte.')
    if (Boolean(row.feePrice) !== Boolean(row.feePriceSource))
      issue('Informe juntas a cotação unitária da taxa e sua fonte.')
    const hasFee = /[1-9]/.test(row.fee ?? '')
    if (hasFee && !row.feeAssetId) issue('Informe o ativo em que a taxa foi paga.')
    if (row.feePrice !== undefined && (!row.feeAssetId || !hasFee))
      issue('Só informe a cotação unitária quando houver taxa em ativo.')
  })

export const exchangeConfirmSchema = z.strictObject({
  trade: exchangeSchema,
  previewToken: z.string().regex(/^[a-f0-9]{64}$/),
  idempotencyKey: z.uuid(),
})

export type ExchangeFxResolver = (
  at: string,
  policy: 'exact' | 'previous',
  query: Query,
  side?: 'buy' | 'sell',
) => Promise<{ fx: string; metadata: Record<string, string> } | null>

const simulatedId = 'exchange-preview'

function adding(data: Data, event: EventInput): Data {
  return { ...data, events: [...data.events, { ...event, id: simulatedId, source: 'exchange' }] }
}

function futureDeficits(data: Data, event: EventInput, assetIds: Set<string>) {
  if (!data.events.some((existing) => existing.at > event.at)) return new Set<string>()
  const tracks = (row: Trade) =>
    row.at > event.at && row.accountId === event.accountId && assetIds.has(row.assetId)
  const key = (row: Trade) => JSON.stringify([row.eventId, row.assetId, row.accountId])
  const baseline = new Map(
    report(data, 'USD', '0', true)
      .trades.filter(tracks)
      .map((row) => [key(row), row.quantity]),
  )
  return new Set(
    report(adding(data, event), 'USD', '0', true)
      .trades.filter((row) => tracks(row) && worsensBalance(row.quantity, baseline.get(key(row)) ?? '0'))
      .map((row) => row.assetId),
  )
}

async function previewExchange(
  query: Query,
  data: Data,
  userId: string,
  input: ExchangeInput,
  fxResolver?: ExchangeFxResolver,
) {
  assertAccount(data, input.accountId)
  assertAsset(data, input.fromAssetId)
  assertAsset(data, input.toAssetId)
  if (input.feeAssetId) assertAsset(data, input.feeAssetId)
  if (Date.parse(input.at) > Date.now())
    throw new RequestError(400, 'A data efetiva da troca não pode estar no futuro.')
  const reference =
    input.fx || input.fxPolicy === 'none'
      ? null
      : await fxResolver?.(input.at, input.fxPolicy ?? 'exact', query, input.fxSide)
  let event: EventInput
  try {
    event = eventSchema.parse(exchangeEvent(data, input, reference ?? null))
  } catch (error) {
    if (error instanceof ExchangeError) throw new RequestError(400, error.message)
    throw error
  }

  const before = asOf(data, event.at)
  const after = adding(before, event)
  const original = report(before, 'USD', '0', true)
  const usd = report(after, 'USD', '0', true)
  const brl = report(after, 'BRL', '0', true)
  const assetIds = new Set([input.fromAssetId, input.toAssetId])
  if (input.feeAssetId) assetIds.add(input.feeAssetId)
  const laterDeficits = futureDeficits(data, event, assetIds)
  const balances = Array.from(assetIds, (assetId) => {
    const matches = (row: { accountId?: string; assetId: string }) =>
      row.accountId === event.accountId && row.assetId === assetId
    const available = original.byAccount.find(matches)?.quantity ?? '0'
    const remaining = usd.byAccount.find(matches)?.quantity ?? available
    const laterInsufficient = laterDeficits.has(assetId)
    return {
      assetId,
      available,
      after: remaining,
      insufficient: worsensBalance(remaining, available) || laterInsufficient,
      laterInsufficient,
    }
  })
  const payer = data.assets.find((asset) => asset.id === event.feeAssetId)
  const valuations = {
    USD: valueIn('USD', usd.trades),
    BRL: valueIn('BRL', brl.trades),
  }
  function valueIn(base: Base, trades: Trade[]) {
    const legs = trades.filter((row) => row.eventId === simulatedId)
    const debit = legs.find((row) => row.assetId === input.fromAssetId)
    const amounts = exchangeValuation(event, payer, base)
    const realized = valueSum(
      legs.map((row) => (row.eventRealized === undefined ? '0' : row.eventRealized)),
    )
    return {
      ...amounts,
      costReleased: debit?.releasedCost ?? null,
      realized,
      realizedAfterFees: subtractValues(realized, amounts.feeExpense),
    }
  }
  const value = valuations[event.currency]
  const warnings: string[] = []
  if (value.gross === null)
    warnings.push('Valor justo indisponível. A troca fica com precificação pendente.')
  if (value.fee === null)
    warnings.push('Falta cotação do ativo da taxa. O efeito financeiro da taxa fica pendente.')
  if (!event.fx && event.type !== 'FX_CONVERSION')
    warnings.push('Sem câmbio histórico aplicável. Os valores que dependem dele ficam pendentes.')
  if (!event.fx && event.type === 'FX_CONVERSION' && input.fxPolicy !== 'none')
    warnings.push('Sem PTAX de referência aplicável. Os montantes executados foram preservados.')
  if (
    event.metadata?.exchangePriceQuality === 'ESTIMATED' ||
    event.metadata?.exchangeFeeQuality === 'ESTIMATED'
  )
    warnings.push('A origem do valor justo ou da taxa é uma cotação estimada.')
  if (balances.some((row) => row.insufficient))
    warnings.push('Saldo insuficiente para a quantidade ou taxa na conta selecionada.')
  if (laterDeficits.size)
    warnings.push('A troca retroativa também causaria ou agravaria um déficit em operações posteriores.')

  const fxReference: PtaxReference | null = event.metadata?.fxReference
    ? JSON.parse(event.metadata.fxReference)
    : null
  if (fxReference?.previous)
    warnings.push(
      `A política selecionada usa a PTAX de ${fxReference.effectiveDate} para ${fxReference.requestedDate}.`,
    )
  const fxSource = event.metadata?.fxSource ?? fxReference?.source ?? null
  const response = {
    type: event.type,
    canConfirm: !balances.some((row) => row.insufficient),
    warnings,
    pricingPending: Object.values(valuations).some((row) => row.pricingPending),
    exchangeRatio: exchangeRatio(input),
    currency: event.currency,
    gross: value.gross,
    net: value.net,
    feeValue: value.fee,
    source: event.metadata?.exchangePriceSource ?? null,
    priceAt: event.metadata?.exchangePriceAt ?? null,
    priceQuality: event.metadata?.exchangePriceQuality ?? null,
    feeSource: event.metadata?.exchangeFeeSource ?? null,
    feePriceAt: event.metadata?.exchangeFeeAt ?? null,
    feePriceQuality: event.metadata?.exchangeFeeQuality ?? null,
    executedFx: event.metadata?.executedFx ?? null,
    fx: event.fx ?? null,
    fxSource,
    fxReference,
    valuations,
    balances,
  }
  // Nova coleta da mesma série não invalida uma prévia que já exibia os mesmos valores e boletim.
  const comparableReference = fxReference ? { ...fxReference, collectedAt: null } : null
  const previewToken = digest(
    JSON.stringify({
      userId,
      input,
      preview: { ...response, fxReference: comparableReference },
    }),
  )
  return { event, response: { ...response, previewToken } }
}

export function registerExchanges(api: FastifyInstance, db: Database, fxResolver?: ExchangeFxResolver) {
  api.post('/api/exchanges/preview', (req) =>
    authenticated(db, req, async (query, user) => {
      const trade = exchangeSchema.parse(req.body)
      const data = await readData(query, user.id)
      return (await previewExchange(query, data, user.id, trade, fxResolver)).response
    }),
  )
  api.post('/api/exchanges/confirm', (req) =>
    authenticated(db, req, async (query, user) => {
      const { trade, previewToken, idempotencyKey } = exchangeConfirmSchema.parse(req.body)
      const fingerprint = digest(JSON.stringify(trade))
      const [existing] = await query<{ transactionId: string; fingerprint: string }>(
        sql`SELECT transaction_id AS "transactionId", request_fingerprint AS fingerprint
        FROM exchange_confirmations WHERE user_id=${user.id} AND idempotency_key=${idempotencyKey}`,
      )
      if (existing) {
        if (existing.fingerprint !== fingerprint)
          throw new RequestError(409, 'A chave de confirmação já foi usada para outra operação.')
        return { id: existing.transactionId, duplicate: true }
      }
      const data = await readData(query, user.id)
      const { event, response } = await previewExchange(query, data, user.id, trade, fxResolver)
      if (!response.canConfirm)
        throw new RequestError(
          409,
          response.warnings.find((w) => w.startsWith('Saldo')) ??
            'Saldo insuficiente para confirmar a operação.',
        )
      if (response.previewToken !== previewToken)
        throw new RequestError(
          409,
          'A prévia está desatualizada. Revise os novos valores e confirme novamente.',
        )
      const row = await append(query, user.id, data, event, 'exchange')
      await query(sql`INSERT INTO exchange_confirmations(user_id,idempotency_key,request_fingerprint,transaction_id)
        VALUES (${user.id},${idempotencyKey},${fingerprint},${row.id})`)
      await recordChanges(query, user.id, data, { action: 'event.created', ...row })
      return { ...row, duplicate: false }
    }),
  )
}
