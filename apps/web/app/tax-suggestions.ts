import type { TaxSettings, TaxView } from '@carteira/domain'
import type { PtaxReference } from '@carteira/domain/types'

// Sugestões editáveis, nunca atualização do histórico ou confirmação automática.
export function priorDraft(previous: TaxView): TaxSettings | null {
  if (
    !previous.revision ||
    previous.changed ||
    !previous.settings.resident ||
    !previous.settings.complete
  )
    return null
  const { settings, report } = previous
  const fits = (value: string | null): value is string =>
    value !== null && /^\d{1,24}(?:\.\d{1,24})?$/.test(value)
  const losses: TaxSettings['losses'] = {}
  for (const group of ['common', 'dayTrade', 'fii', 'foreign'] as const) {
    const last = report.assessments.findLast((a) => a.group === group)
    const value = last ? (last.issues.length ? null : last.loss) : (settings.losses[group] ?? null)
    if (fits(value)) losses[group] = value
  }
  const openings = report.positions.flatMap(({ assetId, accountId, quantity, cost, issues }) =>
    !issues.length && fits(cost) && fits(quantity) ? [{ assetId, accountId, quantity, cost }] : [],
  )
  const deferred: TaxSettings['deferred'] = {}
  for (const code of ['6015', '4600'] as const) {
    const last = report.bills.findLast((b) => b.code === code)
    const field = code === '6015' ? 'previous6015' : 'previous4600'
    const value = last ? last.deferred : settings.deferred?.[field]
    if (value && /^[0-9](?:\.\d{1,2})?$/.test(value) && /[1-9]/.test(value)) deferred[field] = value
  }
  return {
    ...(Object.keys(deferred).length ? { deferred } : {}),
    complete: false,
    resident: false,
    accounts: settings.accounts,
    assets: settings.assets,
    openings,
    losses,
    events: [],
    months: [],
  }
}

export function suggestRates(view: TaxView, existing: TaxSettings['events'], quotes: PtaxReference[]) {
  const blocked = new Set(existing.map((e) => e.eventId))
  const rates = new Map(
    quotes
      .filter(
        (q) =>
          q.bulletin === 'Fechamento' &&
          q.quality === 'CONFIRMED' &&
          q.source === 'BCB/PTAX' &&
          !q.previous &&
          q.effectiveDate === q.requestedDate,
      )
      .map((q) => [q.effectiveDate, q.sell]),
  )
  const additions: TaxSettings['events'] = []
  for (const row of view.report.rows) {
    if (
      row.currency !== 'USD' ||
      row.fx ||
      row.original === null ||
      row.gross !== null ||
      row.eventIds.length !== 1 ||
      row.type === 'FEE_SALE'
    )
      continue
    const eventId = row.eventIds[0]
    const fx = rates.get(row.date)
    if (fx && !blocked.has(eventId)) {
      additions.push({ eventId, fx })
      blocked.add(eventId)
    }
  }
  return additions
}
