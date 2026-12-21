import { Decimal } from 'decimal.js'
import { z } from 'zod'
import { type CatalogKind, catalogKinds, catalogTarget } from './catalog.ts'

const shortText = z.string().trim().min(1).max(160)
const date = z.iso.date()
export const instrumentSchema = z.strictObject({
  id: z.string().min(1).max(240),
  ticker: z.string().trim().min(1).max(40),
  name: shortText,
  kind: z.enum(catalogKinds),
  currency: z.string().regex(/^[A-Z]{3}$/),
  market: shortText,
  identifiers: z.record(shortText, z.string().min(1).max(1024)),
  source: shortText,
  score: z
    .string()
    .regex(/^\d+(?:\.\d+)?(?:e[+-]?\d{1,2})?$/i)
    .refine((n) => new Decimal(n).isFinite() && new Decimal(n).gt(0))
    .optional(),
  referenceDate: date,
  priority: z.number().int().nonnegative().optional(),
  pinned: z.literal(true).optional(),
})

export type Candidate = z.infer<typeof instrumentSchema>
type CoverageStatus = 'TARGET_REACHED' | 'SMALL_UNIVERSE' | 'SOURCE_LIMITED' | 'NOT_RANKED'
export type CatalogBatch = {
  kind: CatalogKind
  market: string
  source: string
  metric: string
  window: string
  tieBreak: string
  referenceDate: string
  candidates: Candidate[]
  directory?: { provider: 'B3' | 'US' | 'CoinGecko'; items: Candidate[] }
  ranked?: false
  shortfall?: { status: Exclude<CoverageStatus, 'TARGET_REACHED'>; reason: string }
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
function compare(a: Candidate, b: Candidate) {
  return (
    (a.priority ?? 0) - (b.priority ?? 0) ||
    new Decimal(b.score ?? 0).cmp(a.score ?? 0) ||
    compareText(a.id, b.id)
  )
}

export function orderCandidates(input: Candidate[]) {
  const unique = new Map<string, Candidate>()
  for (const candidate of input) {
    const item = instrumentSchema.parse(candidate)
    const previous = unique.get(item.id)
    if (!previous || compare(item, previous) < 0) unique.set(item.id, item)
  }
  return [...unique.values()].sort(compare)
}

export function rankCatalog(batch: CatalogBatch) {
  date.parse(batch.referenceDate)
  if (batch.candidates.some((item) => item.kind !== batch.kind))
    throw new Error('Classe divergente no catálogo.')
  const candidates = orderCandidates(batch.candidates)
  const eligible = candidates.length
  if (eligible < catalogTarget && !batch.shortfall)
    throw new Error('Resposta incompleta para uma classe que requer 200 instrumentos.')
  const unranked = batch.ranked === false || batch.shortfall?.status === 'NOT_RANKED'
  const selected = unranked ? candidates : candidates.slice(0, catalogTarget)
  // A referência fixa não recebe uma posição fictícia no ranking.
  const pinned = unranked ? [] : candidates.slice(catalogTarget).filter((item) => item.pinned)
  const rows = [
    ...selected.map((item, index) => ({ ...item, rank: unranked ? null : index + 1 })),
    ...pinned.map((item) => ({ ...item, rank: null })),
  ]
  return {
    rows,
    eligible,
    status:
      eligible < catalogTarget || unranked
        ? (batch.shortfall?.status ?? 'NOT_RANKED')
        : 'TARGET_REACHED',
    reason: batch.shortfall?.reason ?? null,
  }
}
