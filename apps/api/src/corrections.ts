import { type Event, eventSchema, executedFx } from '@carteira/domain'
import { sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { audit, authenticated } from './auth.ts'
import type { Database } from './db.ts'
import { append, reverseEvent } from './ledger.ts'
import { recordChanges } from './reconciliation.ts'
import { readData } from './repository.ts'
import { RequestError } from './security.ts'

const fields = eventSchema.shape
const changesSchema = z
  .strictObject({
    type: z.enum(['BUY', 'SELL']),
    at: fields.at,
    accountId: fields.accountId,
    assetId: fields.assetId,
    currency: fields.currency,
    quantity: fields.quantity,
    price: fields.price.nullable(),
    gross: fields.gross.nullable(),
    fx: fields.fx.nullable(),
    fee: fields.fee,
    feeAssetId: fields.feeAssetId.nullable(),
    feePrice: fields.feePrice.nullable(),
    toAccountId: fields.toAccountId,
    toAssetId: fields.toAssetId,
    toQuantity: fields.toQuantity,
    reportedQuantity: fields.reportedQuantity.nullable(),
    reportedAverage: fields.reportedAverage.nullable(),
    note: fields.note.nullable(),
    cashAssetId: z.uuid().nullable(),
  })
  .partial()

export const correctionSchema = z.strictObject({
  id: z.uuid(),
  reason: z.string().trim().min(1).max(1000),
  changes: changesSchema,
})

function correctedEvent(original: Event, changes: z.infer<typeof changesSchema>) {
  const { id: _id, source: _source, ...previous } = original
  const { cashAssetId, ...patch } = changes
  if (patch.type && !['BUY', 'SELL'].includes(previous.type))
    throw new RequestError(400, 'Só é possível alternar o tipo entre compra e venda.')
  const effective = Object.entries(patch).filter(
    ([key, value]) => (value ?? undefined) !== (previous[key as keyof typeof previous] ?? undefined),
  )
  const metadata = { ...previous.metadata }
  const cashChanged = cashAssetId !== undefined && (cashAssetId ?? undefined) !== metadata.cashAssetId
  if (!effective.length && !cashChanged) throw new RequestError(400, 'Nenhum campo foi alterado.')
  if (cashChanged) {
    if (cashAssetId) metadata.cashAssetId = cashAssetId
    else delete metadata.cashAssetId
  }
  const values = {
    ...previous,
    ...Object.fromEntries(effective.map(([key, value]) => [key, value ?? undefined])),
  }
  const changed = new Set(effective.map(([key]) => key))
  if (changed.has('at') && metadata.fxReference && patch.fx === undefined) values.fx = undefined
  if (changed.has('at') || patch.fx !== undefined) delete metadata.fxReference
  if (patch.fx !== undefined) {
    if (values.fx) metadata.fxSource = 'Informado na correção'
    else delete metadata.fxSource
  }
  // A evidência de uma estimativa anterior continua no original, não nos
  // montantes corrigidos que já não correspondem àquela estimativa.
  const contextChanged = ['at', 'assetId', 'toAssetId', 'currency', 'fx'].some((key) => changed.has(key))
  for (const key of Object.keys(metadata)) {
    if (
      key.startsWith('exchangePrice') &&
      (contextChanged ||
        ['gross', 'price', 'quantity', 'toQuantity', 'type'].some((k) => changed.has(k)))
    )
      delete metadata[key]
    if (
      key.startsWith('exchangeFee') &&
      (contextChanged || ['fee', 'feePrice', 'feeAssetId'].some((k) => changed.has(k)))
    )
      delete metadata[key]
  }
  const event = eventSchema.parse({ ...values, metadata })
  if (event.type === 'FX_CONVERSION') metadata.executedFx = executedFx(event)?.toFixed() ?? ''
  return { ...event, metadata: Object.keys(metadata).length ? metadata : undefined }
}

export function registerCorrections(api: FastifyInstance, db: Database) {
  api.post('/api/events/correct', (req) =>
    authenticated(db, req, async (query, user) => {
      const { id: originalId, reason, changes } = correctionSchema.parse(req.body)
      const data = await readData(query, user.id)
      const index = data.events.findIndex((event) => event.id === originalId)
      if (index === -1) throw new RequestError(404, 'Operação não encontrada ou já estornada.')
      const replacement = correctedEvent(data.events[index], changes)
      const [original] = await query<{ replaySeq: string }>(sql`
        SELECT COALESCE(replay_seq,seq)::text AS "replaySeq"
        FROM transactions WHERE user_id=${user.id} AND id=${originalId}`)
      await reverseEvent(query, user.id, originalId, reason)
      data.events.splice(index, 1)
      const { id } = await append(query, user.id, data, replacement, 'correction', null, {
        id: originalId,
        replaySeq: original.replaySeq,
      })
      const cause = { action: 'event.corrected', originalId, id }
      await audit(query, user.id, cause.action, { originalId, id, reason })
      await recordChanges(query, user.id, await readData(query, user.id), cause)
      return { id, originalId }
    }),
  )
}
