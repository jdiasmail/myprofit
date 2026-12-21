import { convertReference, type EventInput } from '@carteira/domain'
import { sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { audit, authenticated } from './auth.ts'
import type { Database, Query } from './db.ts'
import { fxPolicy, fxSide, type Ptax, type PtaxReference, ptaxHistoryQuery, ptaxQuery } from './ptax.ts'
import { recordChanges } from './reconciliation.ts'
import { readData } from './repository.ts'
import { digest, RequestError } from './security.ts'

export const backfillSchema = z
  .strictObject({
    policy: fxPolicy,
    side: fxSide.optional(),
    limit: z.number().int().min(1).max(100).default(50),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
  })
  .refine(({ from, to }) => !from || !to || from <= to, 'O período deve ser crescente.')
export const backfillConfirmSchema = backfillSchema.safeExtend({
  token: z.string().regex(/^[a-f0-9]{64}$/),
})
type Options = z.infer<typeof backfillSchema>
type Candidate = { eventId: string; at: string }
type Resolved = Candidate & { reference: PtaxReference }

async function candidates(query: Query, userId: string, { from, to, limit }: Options) {
  const day = sql`((t.payload->>'at')::timestamptz AT TIME ZONE 'America/Sao_Paulo')::date`
  const start = from ? sql`AND ${day} >= ${from}::date` : sql``
  const end = to ? sql`AND ${day} <= ${to}::date` : sql``
  return query<Candidate>(sql`SELECT t.id AS "eventId",t.payload->>'at' AS at
    FROM active_transactions t
    LEFT JOIN transaction_fx_references r ON r.user_id=t.user_id AND r.transaction_id=t.id
    WHERE t.user_id=${userId} AND r.transaction_id IS NULL AND NOT (t.payload ? 'fx')
      ${start} ${end}
      AND (t.payload ? 'feePrice' OR t.payload->>'type' IN ('FX_CONVERSION','DEPOSIT','WITHDRAWAL','FEE','DIVIDEND','INTEREST','TAX')
        OR (t.payload->>'type' IN ('BUY','SELL','SWAP','STAKING_REWARD','AIRDROP','ADJUSTMENT','OPTION_EXERCISE','OPENING_BALANCE')
            AND (t.payload ?| ARRAY['price','gross'])))
    ORDER BY t.seq LIMIT ${limit}`)
}

async function backfill(query: Query, userId: string, options: Options, ptax: Ptax, refresh: boolean) {
  const rows = await candidates(query, userId, options)
  if (refresh)
    await ptax.preload(
      rows.map(({ at }) => at),
      options.policy,
      query,
    )
  const references = await ptax.resolveMany(
    rows.map(({ at }) => at),
    options.policy,
    options.side,
    query,
  )
  const items: Resolved[] = rows.flatMap((row) => {
    const reference = references.get(row.at)
    return reference ? [{ ...row, reference }] : []
  })
  return {
    items,
    pending: rows.length - items.length,
    token: digest(
      JSON.stringify([
        userId,
        options.policy,
        options.side,
        options.limit,
        options.from,
        options.to,
        items,
      ]),
    ),
  }
}

export async function attachPtax(
  event: EventInput,
  ptax: Ptax,
  options: { fxPolicy?: z.infer<typeof fxPolicy>; fxSide?: z.infer<typeof fxSide> },
  query: Query,
): Promise<EventInput> {
  if (event.fx || !options.fxPolicy) return event
  const value = await ptax.resolve(event.at, options.fxPolicy, options.fxSide, query)
  return value ? { ...event, fx: value.fx, metadata: { ...event.metadata, ...value.metadata } } : event
}

export function registerPtax(api: FastifyInstance, db: Database, ptax: Ptax) {
  api.get('/api/ptax', async (req) => {
    await authenticated(db, req, async () => undefined)
    const { amount, from, ...input } = ptaxQuery.parse(req.query)
    const result = await ptax.lookup(input)
    return amount && from
      ? { ...result, conversion: convertReference(amount, from, result.reference?.brlPerUsd) }
      : result
  })
  api.get('/api/ptax/history', async (req) => {
    await authenticated(db, req, async () => undefined)
    return ptax.history(ptaxHistoryQuery.parse(req.query))
  })
  api.post('/api/ptax/backfill/preview', (req) =>
    authenticated(db, req, (query, user) =>
      backfill(query, user.id, backfillSchema.parse(req.body), ptax, true),
    ),
  )
  api.post('/api/ptax/backfill/confirm', (req) =>
    authenticated(db, req, async (query, user) => {
      const { token, ...options } = backfillConfirmSchema.parse(req.body)
      const result = await backfill(query, user.id, options, ptax, false)
      if (result.token !== token)
        throw new RequestError(409, 'A prévia mudou. Revise e confirme novamente.')
      if (!result.items.length) return { applied: 0 }
      const values = result.items.map(
        ({ eventId, reference }) =>
          sql`(${user.id}::uuid,${eventId}::uuid,${JSON.stringify(reference)}::jsonb)`,
      )
      await query(sql`INSERT INTO transaction_fx_references(user_id,transaction_id,reference)
        VALUES ${sql.join(values, sql`, `)}`)
      await audit(query, user.id, 'ptax.backfill', {
        eventIds: result.items.map((item) => item.eventId),
      })
      await recordChanges(query, user.id, await readData(query, user.id), { action: 'ptax.backfill' })
      return { applied: result.items.length }
    }),
  )
}
