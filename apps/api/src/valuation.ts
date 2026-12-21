import {
  type Base,
  convertReference,
  type Data,
  type Event,
  type Price,
  settlementCurrency,
} from '@carteira/domain'
import type { Ptax } from './ptax.ts'

// Projeção de leitura: não entregar as cópias enriquecidas ao ledger nem ao módulo fiscal.
export async function currencyView(
  data: Data,
  base: Base,
  ptax: Ptax,
  refresh: boolean,
  through?: string,
) {
  const needsFx = (row: Event | Price) =>
    row.currency !== base && !row.fx && (!('type' in row) || row.type !== 'FX_CONVERSION')
  const instants = new Set<string>()
  for (const row of data.events) if (needsFx(row)) instants.add(row.at)
  for (const row of data.prices) if (needsFx(row)) instants.add(row.at)
  for (const q of data.marketQuotes ?? []) {
    if ((base === 'BRL' ? q.brl : q.usd) === null) instants.add(q.at)
  }
  const cash = data.assets.filter((a) => settlementCurrency(a) && a.currency !== base)
  const lookup = through ? { at: through, policy: 'previous' as const } : {}
  const latest = await ptax.lookup(lookup, undefined, refresh && cash.length > 0)
  const dates = [...instants]
  if (refresh && dates.length) await ptax.preload(dates, 'previous')
  const refs = await ptax.resolveMany(dates, 'previous')
  const displayFx = Object.fromEntries(refs)
  const marketQuotes = (data.marketQuotes ?? []).map((q) => {
    const value = base === 'BRL' ? q.brl : q.usd
    const native = base === 'BRL' ? q.usd : q.brl
    const ref = refs.get(q.at)
    if (value !== null || !native || !ref) return q
    const converted = convertReference(native, base === 'BRL' ? 'USD' : 'BRL', ref.brlPerUsd)
    return { ...q, [base === 'BRL' ? 'brl' : 'usd']: converted.value, fxReference: ref }
  })
  const ref = latest.reference
  if (ref) {
    for (const asset of cash) {
      marketQuotes.push({
        assetId: asset.id,
        at: ref.quotedAt,
        collectedAt: ref.collectedAt,
        usd: asset.currency === 'USD' ? '1' : convertReference('1', 'BRL', ref.brlPerUsd).value,
        brl: asset.currency === 'BRL' ? '1' : ref.brlPerUsd,
        source: ref.source,
        stale: latest.stale,
        fxReference: ref,
      })
    }
  }
  const projected: Data = {
    ...data,
    displayFx,
    marketQuotes,
  }
  return { projected, latest }
}
