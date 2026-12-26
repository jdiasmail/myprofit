// Datas sem pregão e fontes na ADR 019. Fora dos anos cobertos os dias úteis
// são apenas candidatos; uma lacuna nunca autoriza replicar um preço.
export type Region = 'B3' | 'US' | 'CRYPTO'
const holidays = {
  B3: new Set([
    '2025-01-01',
    '2025-03-03',
    '2025-03-04',
    '2025-04-18',
    '2025-04-21',
    '2025-05-01',
    '2025-06-19',
    '2025-11-20',
    '2025-12-24',
    '2025-12-25',
    '2025-12-31',
    '2026-01-01',
    '2026-02-16',
    '2026-02-17',
    '2026-04-03',
    '2026-04-21',
    '2026-05-01',
    '2026-06-04',
    '2026-09-07',
    '2026-10-12',
    '2026-11-02',
    '2026-11-20',
    '2026-12-24',
    '2026-12-25',
    '2026-12-31',
    '2027-01-01',
    '2027-02-08',
    '2027-02-09',
    '2027-03-26',
    '2027-04-21',
    '2027-05-27',
    '2027-09-07',
    '2027-10-12',
    '2027-11-02',
    '2027-11-15',
    '2027-12-24',
    '2027-12-31',
  ]),
  US: new Set([
    '2025-01-01',
    '2025-01-09',
    '2025-01-20',
    '2025-02-17',
    '2025-04-18',
    '2025-05-26',
    '2025-06-19',
    '2025-07-04',
    '2025-09-01',
    '2025-11-27',
    '2025-12-25',
    '2026-01-01',
    '2026-01-19',
    '2026-02-16',
    '2026-04-03',
    '2026-05-25',
    '2026-06-19',
    '2026-07-03',
    '2026-09-07',
    '2026-11-26',
    '2026-12-25',
    '2027-01-01',
    '2027-01-18',
    '2027-02-15',
    '2027-03-26',
    '2027-05-31',
    '2027-06-18',
    '2027-07-05',
    '2027-09-06',
    '2027-11-25',
    '2027-12-24',
  ]),
}
export const dayMs = 86_400_000
export const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10)
export function isSession(date: string, region: Region) {
  if (region === 'CRYPTO') return true
  const weekday = new Date(date).getUTCDay()
  return weekday !== 0 && weekday !== 6 && !holidays[region].has(date)
}
export function lastSession(now: Date, region: Region) {
  // Margem para publicação; nem mesmo uma barra intradiária datada de hoje é definitiva.
  let day = Date.parse(isoDate(now.getTime() - 40 * 60_000)) - dayMs
  while (!isSession(isoDate(day), region)) day -= dayMs
  return isoDate(day)
}
