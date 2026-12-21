import { sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { audit, authenticated } from './auth.ts'
import type { Database, Query } from './db.ts'
import { RequestError } from './security.ts'

export const catalogKinds = [
  'Ação brasileira',
  'Ação internacional',
  'ETF',
  'BDR',
  'ADR',
  'FII',
  'Criptomoeda',
  'Stablecoin',
  'Título público',
  'Renda fixa',
  'Opção',
  'Moeda fiduciária',
  'Caixa',
  'Outro',
] as const
export type CatalogKind = (typeof catalogKinds)[number]
export const catalogTarget = 200

const code = z.string().trim().min(1).max(40)
const catalogId = z.string().min(1).max(240)
export const catalogSearchSchema = z.strictObject({
  q: z.string().trim().max(160).default(''),
  kind: z.enum(catalogKinds).optional(),
  market: z.string().trim().min(1).max(160).optional(),
  currency: code.toUpperCase().optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  includeInactive: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
})
export const catalogLinkSchema = z.strictObject({ id: catalogId })
const catalogPathSchema = z.strictObject({ id: catalogId })

const catalogProjection = sql`
  i.id,i.ticker,i.name,i.kind,i.currency,i.market,i.identifiers,i.status,i.source,i.rank,
  i.reference_date::text AS "referenceDate",i.collected_at AS "collectedAt",
  i.ranking_value AS "rankingValue",a.id AS "assetId"
`

type CatalogRecord = {
  id: string
  ticker: string
  name: string
  kind: CatalogKind
  currency: string
  market: string
  identifiers: Record<string, string>
  status: 'ACTIVE' | 'OUT_OF_RANKING'
  source: string
  rank: number | null
  referenceDate: string
  collectedAt: Date
  rankingValue: string | null
  assetId: string | null
}

export async function searchCatalog(
  query: Query,
  userId: string,
  input: z.output<typeof catalogSearchSchema>,
) {
  const { q, kind, market, currency, page, limit, includeInactive } = input
  const term = q.toLowerCase()
  const symbol = term.replace(/^([a-z]+)-([a-z])$/, '$1.$2')
  const sort = sql`priority, rank NULLS LAST, ticker COLLATE "C", id COLLATE "C"`
  const [result] = await query<{ items: CatalogRecord[]; total: number }>(sql`
    WITH candidates AS (
      SELECT ${catalogProjection}, CASE
        WHEN ${!term} THEN 0
        WHEN lower(i.ticker)=${term} OR lower(i.id)=${term}
          OR (i.market='BVMF' AND lower(i.ticker)||'.sa'=${term})
          OR (i.id LIKE 'us:%' AND lower(i.ticker)=${symbol}) THEN 0
        WHEN EXISTS (SELECT 1 FROM jsonb_each_text(i.identifiers) WHERE lower(value)=${term}) THEN 1
        WHEN starts_with(lower(i.ticker),${term}) THEN 2
        ELSE 3
      END AS priority
      FROM catalog_instruments i
      LEFT JOIN assets a ON a.catalog_id=i.id AND a.user_id=${userId}
      WHERE (${includeInactive} OR i.status='ACTIVE'
        OR (${Boolean(term || market || kind || currency)} AND i.directory IS NOT NULL))
        AND (${kind ?? null}::text IS NULL OR i.kind=${kind ?? null})
        AND (${market ?? null}::text IS NULL OR lower(i.market)=lower(${market ?? null}::text))
        AND (${currency ?? null}::text IS NULL OR i.currency=${currency ?? null})
        AND (${!term}
          OR strpos(lower(i.ticker),${term})>0
          OR (i.market='BVMF' AND lower(i.ticker)||'.sa'=${term})
          OR (i.id LIKE 'us:%' AND lower(i.ticker)=${symbol})
          OR strpos(lower(i.name),${term})>0
          OR strpos(lower(i.id),${term})>0
          OR EXISTS (SELECT 1 FROM jsonb_each_text(i.identifiers) WHERE strpos(lower(value),${term})>0))
    )
    SELECT count(*)::int AS total, (
      SELECT COALESCE(jsonb_agg(to_jsonb(selected)-'priority' ORDER BY ${sort}), '[]'::jsonb)
      FROM (SELECT * FROM candidates ORDER BY ${sort} LIMIT ${limit} OFFSET ${(page - 1) * limit}) selected
    ) AS items FROM candidates
  `)
  return { ...result, page, limit }
}

export function registerCatalog(
  api: FastifyInstance,
  db: Database,
  loadQuote?: (id: string) => Promise<void>,
) {
  api.get('/api/catalog', (req) =>
    authenticated(db, req, (query, user) =>
      searchCatalog(query, user.id, catalogSearchSchema.parse(req.query)),
    ),
  )
  api.get('/api/catalog/coverage', (req) =>
    authenticated(db, req, async (query) => {
      const rows = await query<{ kind: string; count: number; status: string }>(sql`
        WITH totals AS (
          SELECT kind, (count(*) FILTER (WHERE status='ACTIVE'))::int AS count,
            count(*)::int AS searchable,max(collected_at) AS last_collection
          FROM catalog_instruments WHERE status='ACTIVE' OR directory IS NOT NULL GROUP BY kind
        )
        SELECT kind,source,market,metric,"window",tie_break AS "tieBreak",status,reason,eligible,
          coalesce(t.count,0) AS count,coalesce(t.searchable,0) AS searchable,
          reference_date::text AS "referenceDate",collected_at AS "collectedAt"
        FROM catalog_coverage c LEFT JOIN totals t USING(kind)
        UNION ALL
        SELECT kind,NULL,NULL,NULL,NULL,NULL,'SOURCE_LIMITED','Somente referências essenciais; sem ranking carregado.',
          t.count,t.count,t.searchable,NULL,t.last_collection
        FROM totals t WHERE NOT EXISTS (SELECT 1 FROM catalog_coverage c WHERE c.kind=t.kind)
      `)
      return {
        target: catalogTarget,
        items: catalogKinds.map(
          (kind) =>
            rows.find((row) => row.kind === kind) ?? {
              kind,
              status: 'UNAVAILABLE',
              count: 0,
              searchable: 0,
              reason: 'Ainda não há uma carga válida para esta classe.',
            },
        ),
      }
    }),
  )
  api.get('/api/catalog/:id', (req) =>
    authenticated(db, req, async (query, user) => {
      const { id } = catalogPathSchema.parse(req.params)
      const [item] = await query<CatalogRecord>(sql`
        SELECT ${catalogProjection} FROM catalog_instruments i
        LEFT JOIN assets a ON a.catalog_id=i.id AND a.user_id=${user.id} WHERE i.id=${id}
      `)
      if (!item) throw new RequestError(404, 'Instrumento não encontrado no catálogo.')
      return item
    }),
  )
  api.post('/api/catalog/quote', async (req) => {
    const { id } = catalogLinkSchema.parse(req.body)
    const [instrument] = await authenticated(db, req, (query) =>
      query(sql`
      SELECT id FROM catalog_instruments WHERE id=${id}
    `),
    )
    if (!instrument) throw new RequestError(404, 'Instrumento não encontrado no catálogo.')
    // A rede fica fora da transação e da trava da carteira.
    await loadQuote?.(id)
    const [quote] = await db.query(sql`
      SELECT usd::text,brl::text,quoted_at AS at,source FROM catalog_market_quotes
      WHERE catalog_id=${id} AND quoted_at<=now()
    `)
    return { quote: quote ?? null }
  })
  api.post('/api/catalog/link', async (req) => {
    const { id } = catalogLinkSchema.parse(req.body)
    const linked = await authenticated(db, req, (query, user) => linkCatalogAsset(query, user.id, id))
    await loadQuote?.(id)
    return linked
  })
}

// Usar dentro da transação que já bloqueou o proprietário.
export async function linkCatalogAsset(query: Query, userId: string, id: string) {
  await query(sql`UPDATE catalog_instruments SET track_quotes=true WHERE id=${id} AND NOT track_quotes`)
  const [matched] = await query<{ id: string }>(
    sql`SELECT id FROM assets WHERE user_id=${userId} AND catalog_id=${id}`,
  )
  if (matched) return { id: matched.id, created: false }
  const [saved] = await query<{ id: string }>(sql`
        INSERT INTO assets(user_id,ticker,name,kind,currency,market,identifiers,catalog_id)
        SELECT ${userId},ticker,name,kind,currency,market,identifiers,id
        FROM catalog_instruments WHERE id=${id} RETURNING id
      `)
  if (!saved) throw new RequestError(404, 'Instrumento não encontrado no catálogo.')
  await audit(query, userId, 'asset.catalog_linked', { id: saved.id, catalogId: id })
  return { id: saved.id, created: true }
}
