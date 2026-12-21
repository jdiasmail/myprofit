import {
  type TaxPreview,
  type TaxReport,
  type TaxSettings,
  type TaxView,
  taxReport,
} from '@carteira/domain'
import { sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { audit, authenticated } from './auth.ts'
import type { Database, Query } from './db.ts'
import { readLedger } from './repository.ts'
import { digest, RequestError } from './security.ts'
import { taxConfirmSchema, taxPreviewSchema, taxQuery, validateReferences } from './tax-schema.ts'

type Revision = {
  revision: number
  settings: TaxSettings
  report: TaxReport
  differences: string[]
  ledger: string
  prior: Record<string, number>
}
const defaults: TaxSettings = {
  resident: false,
  complete: false,
  accounts: [],
  assets: [],
  openings: [],
  losses: {},
  months: [],
  events: [],
}

// JSONB não preserva a ordem das chaves. A ordem de arrays (incluindo o desempate do
// replay) deve, ao contrário, fazer parte do vínculo entre prévia e confirmação.
function fingerprint(value: unknown) {
  return digest(
    JSON.stringify(value ?? null, (_, entry) =>
      entry && typeof entry === 'object' && !Array.isArray(entry)
        ? Object.fromEntries(
            Object.keys(entry)
              .sort()
              .map((k) => [k, entry[k]]),
          )
        : entry,
    ),
  )
}

async function revisionAt(query: Query, userId: string, year: number, revision?: number) {
  const [record] = await query<Revision>(sql`
    SELECT revision, settings, report, differences, ledger_fingerprint AS ledger, prior_revisions AS prior
    FROM tax_revisions WHERE user_id=${userId} AND calendar_year=${year}
    ${revision === undefined ? sql`` : sql`AND revision=${revision}`}
    ORDER BY revision DESC LIMIT 1`)
  return record
}

async function historyThrough(query: Query, userId: string, year: number, revision: number) {
  const history = await query<TaxView['history'][number]>(sql`
    SELECT revision, recorded_at AS at, reason FROM tax_revisions
    WHERE user_id=${userId} AND calendar_year=${year} AND revision<=${revision}
    ORDER BY revision DESC`)
  return history.map((row) => ({ ...row, at: new Date(row.at).toISOString() }))
}

async function snapshot(query: Query, userId: string, year: number, revision: number): Promise<TaxView> {
  const saved = await revisionAt(query, userId, year, revision)
  if (!saved) throw new RequestError(404, 'Versão fiscal não encontrada.')
  const { settings, report, differences } = saved
  return {
    settings,
    report,
    differences,
    revision,
    token: '',
    changed: false,
    history: await historyThrough(query, userId, year, revision),
  }
}

function compare(saved: Revision, next: Omit<Revision, 'revision' | 'differences'>) {
  const changes: string[] = []
  if (saved.ledger !== next.ledger)
    changes.push('Os lançamentos efetivos ou as referências cambiais mudaram. Confira o replay.')
  if (fingerprint(saved.prior) !== fingerprint(next.prior))
    changes.push(
      'Há nova versão de ano anterior. Confira os saldos iniciais e os prejuízos transportados.',
    )
  const fields: Record<keyof TaxSettings, string> = {
    resident: 'Residência fiscal',
    complete: 'Cobertura do histórico',
    accounts: 'Custódia e país',
    assets: 'Classificação fiscal',
    openings: 'Saldos e custos de abertura',
    losses: 'Prejuízos iniciais',
    deferred: 'Principal diferido do ano anterior',
    months: 'Retenções e pagamentos',
    events: 'Complementos de lançamentos',
  }
  for (const [key, label] of Object.entries(fields)) {
    const field = key as keyof TaxSettings
    if (fingerprint(saved.settings[field]) !== fingerprint(next.settings[field]))
      changes.push(`${label}: alteração em relação à versão ${saved.revision}.`)
  }
  if (saved.report.version !== next.report.version)
    changes.push(`Metodologia: ${saved.report.version} → ${next.report.version}.`)
  const byBill = (report: TaxReport) =>
    new Map(
      report.bills.map((b) => [`${b.code} · ${String(b.month).padStart(2, '0')}/${report.year}`, b]),
    )
  const previous = byBill(saved.report)
  const current = byBill(next.report)
  const amount = (bill: TaxReport['bills'][number] | undefined) =>
    !bill ? 'não aplicável' : bill.balance === null ? 'pendente' : `R$ ${bill.balance}`
  for (const key of new Set([...previous.keys(), ...current.keys()])) {
    const before = previous.get(key)
    const after = current.get(key)
    if (fingerprint(before ?? null) !== fingerprint(after ?? null)) {
      changes.push(
        `DARF ${key}: ${amount(before) === amount(after) ? 'memória de cálculo alterada' : `${amount(before)} → ${amount(after)}`}.`,
      )
    }
  }
  const sections = {
    rows: 'Lançamentos e memória',
    assessments: 'Apurações',
    positions: 'Bens e direitos',
    obligations: 'Obrigações informativas',
    declaration: 'Roteiro da declaração',
    issues: 'Pendências',
  } as const
  for (const key of Object.keys(sections) as (keyof typeof sections)[]) {
    if (fingerprint(saved.report[key]) !== fingerprint(next.report[key]))
      changes.push(`${sections[key]}: revise a diferença em relação à versão ${saved.revision}.`)
  }
  return changes
}

async function calculate(query: Query, userId: string, year: number, proposal?: TaxPreview) {
  const saved = await revisionAt(query, userId, year)
  const revision = saved?.revision ?? 0
  if (proposal && proposal.revision !== revision)
    throw new RequestError(
      409,
      'Já existe uma versão mais recente. Recarregue a apuração antes de revisar.',
    )
  const earlier = await query<{ year: number; revision: number }>(sql`
    SELECT calendar_year AS year, max(revision) AS revision FROM tax_revisions
    WHERE user_id=${userId} AND calendar_year<${year} GROUP BY calendar_year`)
  const prior = Object.fromEntries(earlier.map((row) => [row.year, row.revision]))
  // Não consultar cotações automáticas, composição indireta nem preços atuais.
  const data = await readLedger(query, userId)
  const cutoff = Date.UTC(year + 1, 0, 1, 3)
  data.events = data.events.filter((event) => Date.parse(event.at) < cutoff)
  const active = new Set(data.events.map((event) => event.id))
  const original = saved?.settings ?? defaults
  const events = original.events.filter((entry) => active.has(entry.eventId))
  const settings = proposal?.settings ?? { ...original, events }
  validateReferences(data, settings)
  const report = taxReport(data, year, settings)
  const ledger = fingerprint(data.events)
  const next = { settings, report, ledger, prior }
  const differences = saved ? compare(saved, next) : []
  if (events.length !== original.events.length)
    differences.push(
      'Complementos de lançamentos estornados não foram transferidos. As versões anteriores preservam os originais.',
    )
  const view: TaxView = {
    report,
    settings,
    revision,
    changed: differences.length > 0,
    differences,
    token: proposal ? fingerprint({ userId, year, revision, ...next }) : '',
    history: await historyThrough(query, userId, year, revision),
  }
  return { view, ledger, prior }
}

export function registerTax(api: FastifyInstance, db: Database) {
  api.get('/api/tax', (req) =>
    authenticated(db, req, async (query, user) => {
      const { year, revision } = taxQuery.parse(req.query)
      return revision === undefined
        ? (await calculate(query, user.id, year)).view
        : snapshot(query, user.id, year, revision)
    }),
  )
  api.post('/api/tax/preview', (req) =>
    authenticated(db, req, async (query, user) => {
      const proposal = taxPreviewSchema.parse(req.body)
      return (await calculate(query, user.id, proposal.year, proposal)).view
    }),
  )
  api.post('/api/tax/confirm', (req) =>
    authenticated(db, req, async (query, user) => {
      const body = taxConfirmSchema.parse(req.body)
      const { year, token, idempotencyKey, reason } = body
      const requestHash = fingerprint(body)
      const [existing] = await query<{ revision: number; hash: string }>(sql`
      SELECT revision,request_fingerprint AS hash FROM tax_revisions
      WHERE user_id=${user.id} AND idempotency_key=${idempotencyKey}`)
      if (existing) {
        if (existing.hash !== requestHash)
          throw new RequestError(409, 'Esta chave já foi usada para outra confirmação.')
        return snapshot(query, user.id, year, existing.revision)
      }
      const { view, ledger, prior } = await calculate(query, user.id, year, body)
      if (view.token !== token)
        throw new RequestError(409, 'Os dados mudaram. Revise a prévia fiscal e confirme novamente.')
      const revision = view.revision + 1
      await query(sql`INSERT INTO tax_revisions
      (user_id,calendar_year,revision,idempotency_key,request_fingerprint,ledger_fingerprint,prior_revisions,
       settings,report,differences,reason)
      VALUES (${user.id},${year},${revision},${idempotencyKey},${requestHash},${ledger},${JSON.stringify(prior)}::jsonb,
        ${JSON.stringify(view.settings)}::jsonb,${JSON.stringify(view.report)}::jsonb,${JSON.stringify(view.differences)}::jsonb,${reason})`)
      await audit(query, user.id, 'tax.confirmed', { year, revision, methodology: view.report.version })
      return snapshot(query, user.id, year, revision)
    }),
  )
}
