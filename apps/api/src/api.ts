import {
  accountSchema,
  asOf,
  assetSchema,
  type DemoPortfolio,
  demo,
  demoPortfolios,
  eventSchema,
  holdingSchema,
  priceSchema,
  report,
  settlementCurrency,
} from '@carteira/domain'
import cookie from '@fastify/cookie'
import rateLimit from '@fastify/rate-limit'
import { sql } from 'drizzle-orm'
import Fastify, { LogController } from 'fastify'
import { z } from 'zod'
import { audit, authenticated, credentials, registerAuth } from './auth.ts'
import { catalogLinkSchema, catalogSearchSchema, registerCatalog } from './catalog.ts'
import { asDate } from './catalog-download.ts'
import { registerQuoteRefresh } from './catalog-quotes.ts'
import { closeQuery, coverage, registerCloseSync, syncRequest } from './close-sync.ts'
import { correctionSchema, registerCorrections } from './corrections.ts'
import type { Database } from './db.ts'
import { evolutionQuery, registerEvolution } from './evolution.ts'
import { exchangeConfirmSchema, exchangeSchema, registerExchanges } from './exchanges.ts'
import { importSchema, preview } from './imports.ts'
import { append, assertAccount, assertAsset, isDuplicate, reverseEvent } from './ledger.ts'
import { createPtax, fxOptions, type Ptax, ptaxHistoryQuery, ptaxQuery } from './ptax.ts'
import { attachPtax, backfillConfirmSchema, backfillSchema, registerPtax } from './ptax-routes.ts'
import { recordChanges } from './reconciliation.ts'
import { exportHistory, readData } from './repository.ts'
import { digest, RequestError } from './security.ts'
import { registerTax } from './tax.ts'
import { taxConfirmSchema, taxPreviewSchema, taxQuery, taxViewSchema } from './tax-schema.ts'
import { currencyView } from './valuation.ts'

const reverseSchema = z.strictObject({ id: z.uuid(), reason: z.string().trim().min(1).max(1000) })
const renameAccountSchema = accountSchema.pick({ name: true }).extend({ id: z.uuid() })
const querySchema = z.object({
  base: z.enum(['USD', 'BRL']).default('USD'),
  riskFree: z
    .string()
    .regex(/^-?\d{1,2}(?:\.\d{1,12})?$/)
    .default('0'),
  through: z.iso.datetime({ offset: true }).optional(),
})
const demoIds = Object.keys(demoPortfolios) as DemoPortfolio[]
const demoQuery = querySchema.pick({ base: true }).extend({ portfolio: z.enum(demoIds).optional() })
const eventRequestSchema = eventSchema.safeExtend(fxOptions)
const priceRequestSchema = priceSchema.extend({
  closeConfirmation: z
    .strictObject({ assetId: z.uuid(), date: z.iso.date(), confirmed: z.literal(true) })
    .optional(),
  ...fxOptions,
  price: priceSchema.shape.price.optional().describe('Opcional apenas para caixa na própria moeda (1).'),
})
const importPreviewSchema = importSchema.extend(fxOptions)
const importConfirmSchema = importPreviewSchema.extend({
  fxToken: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
})

const endpoints: Record<string, z.ZodType | undefined> = {
  register: credentials,
  login: credentials,
  logout: z.strictObject({}),
  state: undefined,
  evolution: undefined,
  'quotes/refresh': z.strictObject({}),
  closes: undefined,
  'closes/sync': syncRequest,
  tax: undefined,
  'tax/preview': taxPreviewSchema,
  'tax/confirm': taxConfirmSchema,
  reconciliation: undefined,
  demo: undefined,
  health: undefined,
  export: undefined,
  accounts: accountSchema,
  'accounts/rename': renameAccountSchema,
  assets: assetSchema,
  events: eventRequestSchema,
  'events/correct': correctionSchema,
  prices: priceRequestSchema,
  catalog: undefined,
  'catalog/coverage': undefined,
  'catalog/{id}': undefined,
  'catalog/link': catalogLinkSchema,
  'catalog/quote': catalogLinkSchema,
  'exchanges/preview': exchangeSchema,
  'exchanges/confirm': exchangeConfirmSchema,
  ptax: undefined,
  'ptax/history': undefined,
  'ptax/backfill/preview': backfillSchema,
  'ptax/backfill/confirm': backfillConfirmSchema,
  holdings: holdingSchema,
  reverse: reverseSchema,
  'imports/preview': importPreviewSchema,
  'imports/confirm': importConfirmSchema,
}

const queryFields: Record<string, z.ZodObject> = {
  demo: demoQuery,
  tax: taxQuery,
  evolution: evolutionQuery,
  closes: closeQuery,
  catalog: catalogSearchSchema,
  ptax: ptaxQuery,
  'ptax/history': ptaxHistoryQuery,
}
const descriptions: Record<string, string> = {
  'quotes/refresh': 'Atualiza preços públicos e resume apenas os vínculos da sessão.',
  closes: 'Cobertura dos fechamentos por ativo vinculado; assetId e page abrem o histórico diário.',
  'closes/sync': 'Enfileira a recuperação das lacunas da carteira autenticada.',
  evolution:
    'Evolução de até 36 meses (from e to em AAAA-MM), no fuso de Brasília. Retorna rows com fechamentos, comparadores, operações e proventos registrados, e estimates separadas por data ex. Valores decimais em texto e razões em frações; null indica indisponibilidade.',
  state:
    'Projeção na moeda selecionada. displayFx contém PTAX por instante apenas para exibição; eventos e preços originais permanecem intactos. resultRatio e unrealizedRatio são frações decimais ou null. Base do acumulado: grossInputs no total, historicalCost por ativo/conta. Base em aberto: openCost no total e cost por posição.',
  tax: 'Apuração fiscal privada recalculada dos eventos efetivos. Com revision, consulta somente a versão imutável indicada do ano, sem recalcular.',
  'tax/preview':
    'Valida complementos e simula o replay fiscal sem gravar. Envie a revisão atual (0 se não houver). Retorna memória, diferenças e token.',
  'tax/confirm':
    'Confirma a prévia de forma idempotente, com motivo e revisão. Retorna 409 se os dados mudaram. Não transmite declaração nem gera pagamentos.',
  events:
    'Caixa ou moeda fiduciária USD/BRL na própria moeda dispensa o preço unitário e o bruto: cada unidade vale 1. O câmbio é independente.',
  prices:
    'Para caixa USD/BRL na própria moeda, preço sempre 1. A cotação manual só é necessária para informar o câmbio da avaliação em outra moeda.',
  'accounts/rename': 'Altera apenas o nome de uma conta própria, sem mudar seu histórico.',
  'events/correct': 'Estorna a operação original e registra sua correção em uma única transação.',
  catalog: 'Busca paginada global; ativo vinculado é privado e não tem saldo implícito.',
  'catalog/coverage': 'Cobertura efetiva, universo elegível, ranking e lacunas de fonte por classe.',
  'catalog/{id}': 'Detalhes, inclusive para instrumentos que deixaram o ranking.',
  'catalog/link': 'Vincula o instrumento à carteira sem criar posições. Reenvio devolve o mesmo ativo.',
  'catalog/quote': 'Consulta o preço de mercado por ID do catálogo, sem criar vínculo ou operação.',
  'exchanges/preview': 'Simula compra, venda, permuta ou conversão; não grava eventos.',
  'exchanges/confirm': 'Confirma a prévia com revalidação e chave de idempotência.',
  ptax: 'Fechamento publicado USD/BRL. Sem data, última publicada; data/instante usam exact por padrão. Conversão opcional por amount e from.',
  'ptax/history': 'Fechamentos oficiais no intervalo inclusivo de até 366 dias.',
  'ptax/backfill/preview': 'Simula referências para eventos sem FX, sem editar histórico.',
  'ptax/backfill/confirm': 'Anexa referências imutáveis com o token da prévia.',
}

function openApiDocument() {
  const paths = Object.fromEntries(
    Object.entries(endpoints).map(([name, body]) => {
      const getQuery = queryFields[name]
      const schema = getQuery ? z.toJSONSchema(getQuery, { io: 'input' }) : undefined
      const operation = {
        ...(descriptions[name] && { description: descriptions[name] }),
        ...(schema && {
          parameters: Object.entries(schema.properties ?? {}).map(([key, shape]) => ({
            name: key,
            in: 'query',
            required: schema.required?.includes(key) ?? false,
            schema: shape,
          })),
        }),
        ...(name === 'catalog/{id}' && {
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        }),
        security: ['register', 'login', 'demo', 'health'].includes(name) ? [] : [{ session: [] }],
        ...(body
          ? {
              requestBody: {
                required: true,
                content: { 'application/json': { schema: z.toJSONSchema(body, { io: 'input' }) } },
              },
            }
          : {}),
        ...(['state', 'reconciliation'].includes(name)
          ? {
              parameters: [
                {
                  name: 'base',
                  in: 'query',
                  schema: { type: 'string', enum: ['USD', 'BRL'], default: 'USD' },
                },
                ...(name === 'state'
                  ? [
                      {
                        name: 'through',
                        in: 'query',
                        schema: { type: 'string', format: 'date-time' },
                        description: 'Instante de corte inclusivo',
                      },
                      {
                        name: 'riskFree',
                        in: 'query',
                        schema: { type: 'string', default: '0' },
                        description: 'Taxa anual em fração para o Sharpe',
                      },
                    ]
                  : []),
              ],
            }
          : {}),
        responses: {
          200: {
            description: 'Sucesso',
            ...(name === 'tax' || name.startsWith('tax/')
              ? {
                  content: { 'application/json': { schema: { $ref: '#/components/schemas/TaxView' } } },
                }
              : {}),
          },
          default: {
            description: 'Falha',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { error: { type: 'string' } } },
              },
            },
          },
        },
      }
      return [`/api/${name}`, { [body ? 'post' : 'get']: operation }]
    }),
  )
  return {
    openapi: '3.1.0',
    info: { title: 'Vértice', version: '1.2.0' },
    paths,
    components: {
      schemas: { TaxView: z.toJSONSchema(taxViewSchema) },
      securitySchemes: { session: { type: 'apiKey', in: 'cookie', name: 'carteira_session' } },
    },
  }
}

export async function createApi(
  db: Database,
  options: {
    origin?: string
    logging?: boolean
    ptax?: Parameters<typeof createPtax>[1]
    ptaxService?: Ptax
    quoteFetch?: typeof fetch
    autoSync?: boolean
    historyFetch?: typeof fetch
    historyNow?: () => Date
    coinGeckoKey?: string
    loadQuote?: (id: string) => Promise<void>
  } = {},
) {
  const api = Fastify({
    logger: options.logging ?? false,
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 8 * 1024 * 1024,
  })
  const allowed = new Set(
    options.origin
      ? [new URL(options.origin).origin]
      : ['http://localhost:3000', 'http://127.0.0.1:3000'],
  )
  if (options.origin) {
    const local = new URL(options.origin)
    if (local.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(local.hostname)) {
      local.hostname = local.hostname === 'localhost' ? '127.0.0.1' : 'localhost'
      allowed.add(local.origin)
    }
  }
  await api.register(cookie)
  await api.register(rateLimit, { max: 180, timeWindow: '1 minute' })
  api.addHook('onRequest', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store').header('X-Content-Type-Options', 'nosniff')
    if (req.method === 'POST') {
      const { origin, 'sec-fetch-site': site, 'content-type': mime } = req.headers
      if (site === 'cross-site' || (origin !== undefined && !allowed.has(origin)))
        throw new RequestError(403, 'Origem não autorizada.')
      if (mime?.split(';')[0]?.trim().toLowerCase() !== 'application/json')
        throw new RequestError(415, 'Envie application/json.')
    }
  })
  api.addHook('onResponse', async (req, reply) => {
    req.log.info(
      { route: req.routeOptions.url, status: reply.statusCode, duration: reply.elapsedTime },
      'http',
    )
  })
  api.setErrorHandler((error, req, reply) => {
    if (error instanceof RequestError) return reply.code(error.statusCode).send({ error: error.message })
    if (error instanceof z.ZodError) {
      const issue = error.issues[0]
      return reply
        .code(400)
        .send({ error: [issue?.path.join('.'), issue?.message].filter(Boolean).join(': ') })
    }
    const failure = error as { statusCode?: number; cause?: { code?: string } }
    if (failure.cause?.code === '23505')
      return reply.code(409).send({ error: 'Registro já cadastrado.' })
    if (failure.statusCode === 429)
      return reply
        .code(429)
        .send({ error: 'Limite de requisições excedido. Tente novamente mais tarde.' })
    if (failure.statusCode && failure.statusCode >= 400 && failure.statusCode < 500)
      return reply.code(failure.statusCode).send({ error: 'Requisição inválida ou muito grande.' })
    // Erros do driver podem incluir parâmetros, credenciais e o histórico inteiro.
    req.log.error({ route: req.routeOptions.url, code: failure.cause?.code }, 'Falha interna')
    return reply.code(500).send({ error: 'Não foi possível processar a solicitação.' })
  })
  const ptax = options.ptaxService ?? createPtax(db.query, options.ptax)
  registerAuth(api, db, options.origin?.startsWith('https://') ?? false)
  registerPtax(api, db, ptax)
  registerCatalog(api, db, options.loadQuote)
  registerCorrections(api, db)
  registerTax(api, db)
  const refreshFx = Boolean(options.ptaxService || options.ptax?.fetch)
  registerCloseSync(api, db, options)
  registerQuoteRefresh(api, db, options.quoteFetch, options.coinGeckoKey)
  registerEvolution(api, db, ptax, { ...options, refreshFx })
  registerExchanges(api, db, (at, policy, query, side) => ptax.resolve(at, policy, side, query))
  api.get('/api/health', async () => {
    await db.query(sql`SELECT 1`)
    return { ok: true }
  })
  api.get('/api/openapi.json', async () => openApiDocument())
  api.get('/api/demo', async (req, reply) => {
    const { base, portfolio } = demoQuery.parse(req.query)
    reply.header('Cache-Control', 'no-store')
    return demo(base, portfolio ?? demoIds[Math.floor(Math.random() * demoIds.length)])
  })
  api.get('/api/state', async (req) => {
    const { base, riskFree, through } = querySchema.parse(req.query)
    const { data, email } = await authenticated(db, req, async (query, user) => {
      const full = await readData(query, user.id)
      return { data: through ? asOf(full, through) : full, email: user.email }
    })
    const { projected, latest } = await currencyView(data, base, ptax, refreshFx, through)
    return { ...projected, email, ptax: latest, report: report(projected, base, riskFree) }
  })
  api.get('/api/reconciliation', (req) =>
    authenticated(db, req, async (query, user) => {
      const { base } = querySchema.parse(req.query)
      const history =
        await query(sql`SELECT seq,issue_key AS "issueKey",status,details,cause,methodology,recorded_at AS "recordedAt"
        FROM reconciliation_issues WHERE user_id=${user.id} AND base=${base} ORDER BY seq`)
      return { base, history }
    }),
  )
  api.get('/api/export', (req, reply) =>
    authenticated(db, req, async (query, user) => {
      await audit(query, user.id, 'data.exported')
      const data = await readData(query, user.id)
      reply.header('Content-Disposition', 'attachment; filename="vertice.json"')
      return { user, ...data, report: report(data, 'USD'), history: await exportHistory(query, user.id) }
    }),
  )
  api.post('/api/assets', (req) =>
    authenticated(db, req, async (query, user) => {
      const asset = assetSchema.parse(req.body)
      const [row] =
        await query(sql`INSERT INTO assets(user_id,ticker,name,kind,currency,market,identifiers)
      VALUES (${user.id},${asset.ticker},${asset.name},${asset.kind},${asset.currency},${asset.market},${JSON.stringify(asset.identifiers ?? {})}::jsonb)
      RETURNING id`)
      await audit(query, user.id, 'asset.created', row)
      return row
    }),
  )
  api.post('/api/accounts', (req) =>
    authenticated(db, req, async (query, user) => {
      const { name, broker } = accountSchema.parse(req.body)
      await query(
        sql`INSERT INTO brokers(user_id,name) VALUES (${user.id},${broker}) ON CONFLICT DO NOTHING`,
      )
      const [row] = await query(sql`INSERT INTO accounts(user_id,broker_id,name)
      SELECT user_id,id,${name} FROM brokers WHERE user_id=${user.id} AND name=${broker} RETURNING id`)
      await audit(query, user.id, 'account.created', row)
      return row
    }),
  )
  api.post('/api/accounts/rename', (req) =>
    authenticated(db, req, async (query, user) => {
      const { id, name } = renameAccountSchema.parse(req.body)
      const [row] = await query(sql`UPDATE accounts SET name=${name}
        WHERE user_id=${user.id} AND id=${id} RETURNING id,name`)
      if (!row) throw new RequestError(404, 'Conta não encontrada.')
      return row
    }),
  )
  api.post('/api/events', (req) =>
    authenticated(db, req, async (query, user) => {
      const { fxPolicy, fxSide, ...event } = eventRequestSchema.parse(req.body)
      if (event.type === 'FX_CONVERSION')
        throw new RequestError(400, 'Use Trocar / Converter para conversões de caixa.')
      if (event.metadata?.fxReference !== undefined)
        throw new RequestError(400, 'A referência PTAX é atribuída pelo servidor.')
      const data = await readData(query, user.id)
      assertAccount(data, event.accountId)
      assertAsset(data, event.assetId)
      const valued = await attachPtax(event, ptax, { fxPolicy, fxSide }, query)
      const row = await append(query, user.id, data, valued, 'manual')
      await recordChanges(query, user.id, data, { action: 'event.created', ...row })
      return row
    }),
  )
  api.post('/api/prices', (req) =>
    authenticated(db, req, async (query, user) => {
      const { fxPolicy, fxSide, closeConfirmation, ...draft } = priceRequestSchema.parse(req.body)
      const data = await readData(query, user.id)
      assertAsset(data, draft.assetId)
      if (closeConfirmation) {
        const { date, assetId } = closeConfirmation
        if (
          assetId !== draft.assetId ||
          draft.kind === 'NAV' ||
          asDate(new Date(draft.at), 'America/Sao_Paulo') !== date
        )
          throw new RequestError(400, 'Confira o ativo, o tipo e o dia da cotação em Brasília.')
        const targets = await coverage(query, options.historyNow?.() ?? new Date(), user.id)
        const target = targets.find((t) => t.assetId === assetId)
        if (!target || (!target.missing.includes(date) && !target.conflicts.includes(date)))
          throw new RequestError(409, 'A pendência mudou. Confira novamente o histórico.')
      }
      const nominal =
        settlementCurrency(data.assets.find((a) => a.id === draft.assetId)) === draft.currency
      const input = priceSchema.parse(
        nominal && draft.price === undefined ? { ...draft, price: '1' } : draft,
      )
      if (nominal && !/^0*1(?:\.0+)?$/.test(input.price))
        throw new RequestError(400, 'A cotação do caixa na própria moeda é sempre 1.')
      const lookup =
        fxPolicy && !input.fx
          ? await ptax.lookup({ at: input.at, policy: fxPolicy, side: fxSide }, query)
          : null
      const price = lookup?.reference
        ? { ...input, fx: lookup.reference.brlPerUsd, fxReference: lookup.reference }
        : input
      const [row] = await query(sql`INSERT INTO market_prices(user_id,asset_id,payload) VALUES
      (${user.id},${price.assetId},${JSON.stringify(price)}::jsonb) RETURNING seq`)
      await audit(query, user.id, 'price.created', {
        ...row,
        ...(closeConfirmation && { closeConfirmation }),
      })
      data.prices.push(price)
      await recordChanges(query, user.id, data, { action: 'price.created', ...row })
      return row
    }),
  )
  api.post('/api/holdings', (req) =>
    authenticated(db, req, async (query, user) => {
      const holding = holdingSchema.parse(req.body)
      const data = await readData(query, user.id)
      assertAsset(data, holding.fundId)
      assertAsset(data, holding.underlyingId)
      const [row] =
        await query(sql`INSERT INTO fund_holdings(user_id,fund_id,underlying_id,payload) VALUES
      (${user.id},${holding.fundId},${holding.underlyingId},${JSON.stringify(holding)}::jsonb) RETURNING seq`)
      await audit(query, user.id, 'holding.created', row)
      data.holdings.push(holding)
      await recordChanges(query, user.id, data, { action: 'holding.created', ...row })
      return row
    }),
  )
  api.post('/api/reverse', (req) =>
    authenticated(db, req, async (query, user) => {
      const { id, reason } = reverseSchema.parse(req.body)
      const row = await reverseEvent(query, user.id, id, reason)
      await recordChanges(query, user.id, await readData(query, user.id), {
        action: 'event.reversed',
        ...row,
      })
      return row
    }),
  )
  for (const action of ['preview', 'confirm'] as const) {
    api.post(`/api/imports/${action}`, (req) =>
      authenticated(db, req, async (query, user) => {
        const { fxToken, fxPolicy, fxSide, ...input } = importConfirmSchema.parse(req.body)
        const data = await readData(query, user.id)
        assertAccount(data, input.accountId)
        if (input.assetId) assertAsset(data, input.assetId)
        const fingerprint = digest(input.content)
        const [batch] = await query(sql`SELECT id FROM import_batches WHERE user_id=${user.id}
        AND account_id=${input.accountId} AND fingerprint=${fingerprint}`)
        if (batch && action === 'confirm') return { id: batch.id, imported: 0, duplicate: true }
        const { rows } = await preview(input, data)
        for (const row of rows) {
          if (batch || (row.event && isDuplicate(data, row.event))) row.duplicate = true
        }
        let previewFxToken: string | undefined
        if (fxPolicy) {
          const pending = rows.flatMap((row) =>
            row.event && !row.event.fx && !row.duplicate ? [row.event.at] : [],
          )
          if (action === 'preview') await ptax.preload(pending, fxPolicy, query)
          const references = await ptax.resolveMany(pending, fxPolicy, fxSide, query)
          for (const row of rows) {
            if (!row.event || row.event.fx || row.duplicate) continue
            const reference = references.get(row.event.at)
            if (reference)
              row.event = {
                ...row.event,
                fx: reference.brlPerUsd,
                metadata: { ...row.event.metadata, fxReference: JSON.stringify(reference) },
              }
          }
          previewFxToken = digest(JSON.stringify([user.id, fingerprint, input, fxPolicy, fxSide, rows]))
          if (action === 'confirm' && previewFxToken !== fxToken)
            throw new RequestError(409, 'A prévia da importação mudou. Confira antes de confirmar.')
        }
        if (action === 'preview') return { rows, fxToken: previewFxToken }
        if (!rows.length || rows.some((r) => r.error || (!r.event && !r.duplicate)))
          throw new RequestError(400, 'Corrija as linhas inválidas antes de confirmar.')
        const [created] = await query<{
          id: string
        }>(sql`INSERT INTO import_batches(user_id,account_id,fingerprint,original)
        VALUES (${user.id},${input.accountId},${fingerprint},${JSON.stringify({ ...input, fxPolicy, fxSide })}::jsonb) RETURNING id`)
        let imported = 0
        for (const row of rows) {
          let transactionId: string | null = null
          if (!row.duplicate) {
            const event = eventSchema.parse(row.event)
            if (event.accountId !== input.accountId)
              throw new RequestError(400, 'Conta divergente no lote.')
            if (isDuplicate(data, event)) row.duplicate = true
            else {
              const added = await append(
                query,
                user.id,
                data,
                event,
                input.adapter ?? 'import',
                created.id,
              )
              transactionId = added.id
              imported++
            }
          }
          await query(sql`INSERT INTO import_rows(user_id,batch_id,line,normalized,transaction_id) VALUES
          (${user.id},${created.id},${row.line},${JSON.stringify(row)}::jsonb,${transactionId})`)
        }
        await audit(query, user.id, 'import.confirmed', { id: created.id, imported })
        if (imported)
          await recordChanges(query, user.id, data, { action: 'import.confirmed', id: created.id })
        return { id: created.id, imported, skipped: rows.length - imported }
      }),
    )
  }
  return api
}
