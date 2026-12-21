import type { Data, TaxSettings, TaxView } from '@carteira/domain'
import { z } from 'zod'
import { RequestError } from './security.ts'

const amount = z.string().regex(/^\d{1,24}(?:\.\d{1,24})?$/, 'Use um valor decimal não negativo.')
const optionalAmount = amount.optional()
const regions = new Intl.DisplayNames('pt-BR', { type: 'region', fallback: 'none' })
const account = z
  .strictObject({
    accountId: z.uuid(),
    country: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2}$/, { abort: true })
      .refine(
        (code) => code !== 'ZZ' && Boolean(regions.of(code)),
        'Informe o código do país, por exemplo BR ou US.',
      ),
    custody: z.enum(['BR', 'FOREIGN', 'SELF']),
  })
  .refine(
    ({ country, custody }) => (custody !== 'FOREIGN') === (country === 'BR'),
    'O país informado não corresponde à custódia.',
  )
const asset = z.strictObject({
  assetId: z.uuid(),
  kind: z.enum(['STOCK', 'ETF', 'BDR', 'FII', 'CRYPTO', 'FOREIGN', 'OTHER']),
})
const opening = z
  .strictObject({
    accountId: z.uuid(),
    assetId: z.uuid(),
    quantity: amount,
    cost: amount,
  })
  .refine(
    ({ quantity, cost }) => /[1-9]/.test(quantity) || !/[1-9]/.test(cost),
    'Um saldo zerado não pode ter custo positivo.',
  )
const month = z.strictObject({
  month: z.int().min(1).max(12),
  commonIR: optionalAmount,
  dayIR: optionalAmount,
  fiiIR: optionalAmount,
  paid6015: optionalAmount,
  paidCrypto: optionalAmount,
})
const extra = z
  .strictObject({
    eventId: z.uuid(),
    fx: amount.regex(/[1-9]/, 'O câmbio deve ser positivo.').optional(),
    brl: optionalAmount,
    creditAllowed: z.boolean().optional(),
    incomeIR: optionalAmount,
    foreignTax: optionalAmount,
    nature: z.enum(['EXEMPT', 'TAXABLE', 'AMORTIZATION']).optional(),
  })
  .refine((entry) => !entry.fx || !entry.brl, 'Informe o câmbio ou o valor bruto em reais, não ambos.')
  .refine(
    (entry) => !entry.creditAllowed || entry.foreignTax !== undefined,
    'Para compensar, informe também o tributo estrangeiro documentado.',
  )
const deferredAmount = z
  .string()
  .regex(/^0*\d(?:\.\d{1,2})?$/, 'O principal diferido deve ser menor que R$ 10.')
  .max(28)
  .optional()
const settings = z.strictObject({
  deferred: z.strictObject({ previous6015: deferredAmount, previous4600: deferredAmount }).optional(),
  resident: z.boolean(),
  complete: z.boolean(),
  accounts: z.array(account).max(5000),
  assets: z.array(asset).max(20000),
  openings: z.array(opening).max(20000),
  losses: z.strictObject({
    common: optionalAmount,
    dayTrade: optionalAmount,
    fii: optionalAmount,
    foreign: optionalAmount,
  }),
  months: z.array(month).max(12),
  events: z.array(extra).max(50000),
}) satisfies z.ZodType<TaxSettings>

export const taxQuery = z.strictObject({
  year: z.enum(['2024', '2025', '2026']).transform((s) => parseInt(s, 10)),
  revision: z
    .string()
    .regex(/^[1-9]\d{0,8}$/)
    .transform((s) => parseInt(s, 10))
    .optional(),
})
export const taxPreviewSchema = z.strictObject({
  year: z.int().min(2024).max(2026),
  revision: z.int().min(0).max(999999999),
  settings,
})
export const taxConfirmSchema = taxPreviewSchema.extend({
  token: z.string().regex(/^[a-f0-9]{64}$/),
  confirmed: z.literal(true),
  reason: z.string().trim().min(1).max(500),
  idempotencyKey: z.uuid(),
})

function unique(ids: (string | number)[], label: string) {
  if (new Set(ids).size !== ids.length) throw new RequestError(400, `Há duplicidade em ${label}.`)
}

export function validateReferences(
  data: Pick<Data, 'accounts' | 'assets' | 'events'>,
  input: TaxSettings,
) {
  unique(
    input.accounts.map((a) => a.accountId),
    'contas',
  )
  unique(
    input.assets.map((a) => a.assetId),
    'ativos',
  )
  unique(
    input.openings.map((o) => `${o.accountId}:${o.assetId}`),
    'saldos fiscais iniciais',
  )
  unique(
    input.months.map((m) => m.month),
    'competências',
  )
  unique(
    input.events.map((e) => e.eventId),
    'complementos de lançamento',
  )
  const accounts = new Set(data.accounts.map((a) => a.id))
  const assets = new Set(data.assets.map((a) => a.id))
  const events = new Map(data.events.map((e) => [e.id, e]))
  if (
    input.accounts.some((a) => !accounts.has(a.accountId)) ||
    input.assets.some((a) => !assets.has(a.assetId)) ||
    input.openings.some((o) => !accounts.has(o.accountId) || !assets.has(o.assetId))
  )
    throw new RequestError(400, 'Conta ou ativo não cadastrado nesta carteira.')
  for (const item of input.events) {
    const event = events.get(item.eventId)
    if (!event) throw new RequestError(400, 'Lançamento não encontrado, estornado ou fora do período.')
    if (item.fx && event.currency !== 'USD')
      throw new RequestError(400, 'Câmbio fiscal somente para lançamentos em USD.')
    if ((item.nature || item.incomeIR !== undefined) && !['DIVIDEND', 'INTEREST'].includes(event.type))
      throw new RequestError(400, 'Natureza e IR sobre rendimento aplicáveis somente a rendimentos.')
  }
}

// Esquema da resposta pública: null é distinto de zero. Nenhum campo do
// instantâneo interno (proprietário, chave, hashes) faz parte do contrato.
const text = z.string()
const value = text.nullable()
const issues = z.array(text)
const group = z.enum(['common', 'dayTrade', 'fii', 'foreign', 'crypto', 'exempt', 'other'])
const reference = { accountId: z.uuid(), assetId: z.uuid() }
const eventIds = z.array(z.uuid())
export const taxViewSchema = z.strictObject({
  revision: z.int().nonnegative(),
  history: z.array(z.strictObject({ revision: z.int().positive(), at: z.iso.datetime(), reason: text })),
  settings,
  token: text.describe(
    'Vincula a prévia à carteira, aos complementos e ao cálculo; vazio fora da prévia.',
  ),
  changed: z.boolean().describe('O replay difere da última versão confirmada.'),
  differences: z.array(text),
  report: z.strictObject({
    year: z.int(),
    version: text,
    issues,
    rows: z.array(
      z.strictObject({
        ...reference,
        eventIds,
        date: text,
        group,
        type: text,
        quantity: text,
        currency: text,
        original: value,
        fx: value,
        source: text,
        gross: value,
        cost: value,
        fees: value,
        result: value,
        rule: text,
        issues,
      }),
    ),
    assessments: z.array(
      z.strictObject({
        month: z.int(),
        group,
        sales: value,
        result: value,
        offset: value,
        loss: value,
        base: value,
        tax: value,
        withheld: value,
        credit: value,
        due: value,
        code: value,
        deadline: value,
        rule: text,
        issues,
      }),
    ),
    bills: z.array(
      z.strictObject({
        month: z.int(),
        code: text,
        deadline: text,
        tax: value,
        carried: value,
        deferred: value,
        paid: value,
        balance: value,
        issues,
      }),
    ),
    obligations: z.array(
      z.strictObject({
        month: z.int(),
        regime: text,
        limit: text,
        volume: value,
        required: z.boolean().nullable(),
        responsible: text,
        deadline: text,
        eventIds,
        issues,
      }),
    ),
    positions: z.array(
      z.strictObject({
        ...reference,
        openingQuantity: value,
        openingCost: value,
        quantity: text,
        cost: value,
        issues,
      }),
    ),
    declaration: z.array(
      z.strictObject({
        form: text,
        code: text,
        field: text,
        description: text,
        value,
        issues,
      }),
    ),
  }),
}) satisfies z.ZodType<TaxView>
