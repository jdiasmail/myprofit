import type { FxProvider, PtaxReference, Window } from '@carteira/domain'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Query } from './db.ts'
import { RequestError } from './security.ts'

export const fxPolicy = z.enum(['exact', 'previous'])
export const fxSide = z.enum(['buy', 'sell'])
export const configuredPtaxSide = fxSide.parse(process.env.PTAX_SIDE ?? 'sell')
export const fxOptions = { fxPolicy: fxPolicy.optional(), fxSide: fxSide.optional() }
type Policy = z.infer<typeof fxPolicy>
type Side = z.infer<typeof fxSide>
const day = z.iso
  .date()
  .refine((date) => date >= '1994-07-01', 'A série em reais começa em julho de 1994.')
export const ptaxQuery = z
  .strictObject({
    date: day.optional(),
    at: z.iso.datetime({ offset: true }).optional(),
    side: fxSide.optional(),
    policy: fxPolicy.optional(),
    amount: z
      .string()
      .regex(/^\d{1,24}(?:\.\d{1,24})?$/)
      .optional(),
    from: z.enum(['USD', 'BRL']).optional(),
  })
  .refine(({ date, at }) => !date || !at, 'Use date ou at, não ambos.')
  .refine(({ amount, from }) => Boolean(amount) === Boolean(from), 'Informe amount e from juntos.')
export const ptaxHistoryQuery = z.strictObject({ from: day, to: day, side: fxSide.optional() })

const source = 'BCB/PTAX'
const endpoint = 'https://olinda.bcb.gov.br/olinda/servico/PTAX/versao/v1/odata'
const zone = 'America/Sao_Paulo'
const localDate = new Intl.DateTimeFormat('sv-SE', { timeZone: zone })
const offset = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' })
const minute = 60_000
const dayMs = 24 * 60 * minute
const lookback = 14
const maxDays = 366
const firstDay = '1994-07-01'
const changeDate = (date: string, count: number) =>
  new Date(Date.parse(date) + count * dayMs).toISOString().slice(0, 10)
const publishedBy = (quotedAt: string, cutoff: number) => {
  // Date tem resolução de milissegundos; não antecipe um boletim publicado
  // na fração restante do milissegundo.
  const fraction = quotedAt.match(/\.\d{3}(\d+)(?=[+-])/)?.[1]
  return Date.parse(quotedAt) + (fraction && /[1-9]/.test(fraction) ? 1 : 0) <= cutoff
}
const bcbDate = (date: string) => `${date.slice(5, 7)}-${date.slice(8, 10)}-${date.slice(0, 4)}`

export type { PtaxReference } from '@carteira/domain'

type Quote = Omit<PtaxReference, 'side' | 'requestedDate' | 'brlPerUsd' | 'previous'>
type DayCache = { day: string; checkedAt: string; quote: Quote | null }
export type PtaxLookup = {
  requestedDate: string
  policy: Policy
  side: Side
  status: 'available' | 'unpublished' | 'unavailable' | 'no-reference'
  reference: PtaxReference | null
  stale: boolean
}
type LookupInput = z.infer<typeof ptaxQuery>
type Dates = { from: string; to: string }
const decimal = z.string().regex(/^(?!0+(?:\.0+)?$)\d{1,8}(?:\.\d{1,16})?$/)
const officialResponse = z.object({
  value: z
    .array(
      z.object({
        cotacaoCompra: decimal,
        cotacaoVenda: decimal,
        dataHoraCotacao: z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/),
        tipoBoletim: z.string(),
      }),
    )
    .max(2000),
  '@odata.nextLink': z.string().optional(),
})

function quoteReference(quote: Quote, requestedDate: string, side: Side): PtaxReference {
  return {
    ...quote,
    requestedDate,
    side,
    brlPerUsd: quote[side],
    previous: quote.effectiveDate !== requestedDate,
  }
}

async function fetchClosing(fetcher: typeof fetch, from: string, to: string, now: () => Date) {
  const url = new URL(
    `${endpoint}/CotacaoMoedaPeriodo(moeda=@moeda,dataInicial=@dataInicial,dataFinalCotacao=@dataFinalCotacao)`,
  )
  url.search = new URLSearchParams({
    '@moeda': "'USD'",
    '@dataInicial': `'${bcbDate(from)}'`,
    '@dataFinalCotacao': `'${bcbDate(to)}'`,
    $format: 'json',
    $top: '2000',
  }).toString()
  const response = await fetcher(url, { signal: AbortSignal.timeout(4_000), redirect: 'error' })
  if (!response.ok) throw new Error('BCB indisponível')
  const collectedAt = now().toISOString()
  // Node 22's reviver provides the original JSON token, including trailing zeros.
  const parse = JSON.parse as (
    text: string,
    revive: (key: string, value: unknown, context: { source?: string }) => unknown,
  ) => unknown
  const body = officialResponse.parse(
    parse(await response.text(), (key, value, context) =>
      ['cotacaoCompra', 'cotacaoVenda'].includes(key) && typeof value === 'number'
        ? context.source
        : value,
    ),
  )
  if (body['@odata.nextLink'] || body.value.length === 2000) throw new Error('Série BCB truncada')
  const quotes = new Map<string, Quote>()
  for (const record of body.value) {
    if (record.tipoBoletim !== 'Fechamento') continue
    const effectiveDate = day.parse(record.dataHoraCotacao.slice(0, 10))
    const timeZone = offset
      .formatToParts(new Date(`${effectiveDate}T15:00:00Z`))
      .find((part) => part.type === 'timeZoneName')
      ?.value.slice(3)
    const quotedAt = record.dataHoraCotacao.replace(' ', 'T') + timeZone
    if (
      !timeZone ||
      !Number.isFinite(Date.parse(quotedAt)) ||
      effectiveDate < from ||
      effectiveDate > to ||
      !publishedBy(quotedAt, Date.parse(collectedAt))
    )
      throw new Error('Boletim BCB fora do intervalo publicado')
    const quote: Quote = {
      buy: record.cotacaoCompra,
      sell: record.cotacaoVenda,
      effectiveDate,
      quotedAt,
      collectedAt,
      bulletin: 'Fechamento',
      source,
      quality: 'CONFIRMED',
    }
    const prior = quotes.get(effectiveDate)
    if (!prior || quotedAt > prior.quotedAt) quotes.set(effectiveDate, quote)
  }
  return quotes
}

async function readDays(query: Query, { from, to }: Dates) {
  return query<DayCache>(sql`SELECT day::text,checked_at::text AS "checkedAt",quote FROM ptax_days
    WHERE day BETWEEN ${from}::date AND ${to}::date ORDER BY day`)
}

export function createPtax(
  defaultQuery: Query,
  config: {
    fetch?: typeof fetch
    now?: () => Date
    side?: Side
  } = {},
) {
  const now = config.now ?? (() => new Date())
  const fetcher = config.fetch ?? fetch
  const defaultSide = config.side ?? configuredPtaxSide
  let backoffUntil = 0
  const ongoing = new Map<string, ReturnType<typeof fetchClosing>>()

  async function load(query: Query, { from, to }: Dates, refresh: boolean) {
    const cached = await readDays(query, { from, to })
    if (!refresh) return { days: cached, unavailable: false }
    const instant = now()
    const byDate = new Map(cached.map((row) => [row.day, row]))
    const missing: string[] = []
    for (let date = from; date <= to; date = changeDate(date, 1)) {
      const row = byDate.get(date)
      const ttl = row?.quote ? 30 * dayMs : date === localDate.format(instant) ? 10 * minute : dayMs
      if (!row || +instant - Date.parse(row.checkedAt) >= ttl) missing.push(date)
    }
    if (!missing.length) return { days: cached, unavailable: false }
    if (+instant < backoffUntil) return { days: cached, unavailable: true }
    const start = missing[0]
    const end = missing[missing.length - 1]
    const key = `${start}:${end}`
    let request = ongoing.get(key)
    if (!request) {
      if (ongoing.size >= 2) return { days: cached, unavailable: true }
      request = fetchClosing(fetcher, start, end, now).finally(() => ongoing.delete(key))
      ongoing.set(key, request)
    }
    let fetched: Map<string, Quote>
    try {
      fetched = await request
    } catch {
      backoffUntil = +now() + 2 * minute
      return { days: cached, unavailable: true }
    }
    const checkedAt = now().toISOString()
    const values = []
    for (let date = start; date <= end; date = changeDate(date, 1)) {
      values.push(
        sql`(${date}::date,${checkedAt}::timestamptz,${JSON.stringify(fetched.get(date) ?? null)}::jsonb)`,
      )
    }
    await query(sql`INSERT INTO ptax_days AS previous(day,checked_at,quote)
      SELECT d,t,NULLIF(q,'null'::jsonb) FROM (VALUES ${sql.join(values, sql`, `)}) AS v(d,t,q)
      ON CONFLICT (day) DO UPDATE SET checked_at=EXCLUDED.checked_at,
        quote=CASE WHEN previous.quote IS NULL THEN EXCLUDED.quote
          WHEN EXCLUDED.quote IS NULL THEN previous.quote
          WHEN previous.quote - 'collectedAt' = EXCLUDED.quote - 'collectedAt' THEN previous.quote
          ELSE EXCLUDED.quote END
      WHERE EXCLUDED.checked_at >= previous.checked_at`)
    return { days: await readDays(query, { from, to }), unavailable: false }
  }

  async function lookup(input: LookupInput, query = defaultQuery, refresh = true): Promise<PtaxLookup> {
    const instant = now()
    const today = localDate.format(instant)
    const requestedDate = input.date ?? (input.at ? localDate.format(new Date(input.at)) : today)
    const policy = input.policy ?? (input.date || input.at ? 'exact' : 'previous')
    const side = input.side ?? defaultSide
    const result: PtaxLookup = {
      requestedDate,
      policy,
      side,
      status: 'no-reference',
      reference: null,
      stale: false,
    }
    if (requestedDate > today || requestedDate < firstDay) return result
    const cutoff = input.at ? Math.min(Date.parse(input.at), +instant) : +instant
    const earliest = policy === 'previous' ? changeDate(requestedDate, -lookback) : requestedDate
    const { days, unavailable } = await load(
      query,
      { from: earliest < firstDay ? firstDay : earliest, to: requestedDate },
      refresh,
    )
    const found = days.findLast(({ quote }) => quote && publishedBy(quote.quotedAt, cutoff))?.quote
    if (found)
      return {
        ...result,
        status: 'available',
        reference: quoteReference(found, requestedDate, side),
        stale: unavailable,
      }
    const cachedDay = days.find(({ day }) => day === requestedDate)
    return {
      ...result,
      status: unavailable
        ? 'unavailable'
        : requestedDate === today || cachedDay?.quote
          ? 'unpublished'
          : 'no-reference',
    }
  }

  async function history(options: z.infer<typeof ptaxHistoryQuery>, query = defaultQuery) {
    const { from, to, side = defaultSide } = options
    if (from > to || Date.parse(to) - Date.parse(from) >= maxDays * dayMs)
      throw new RequestError(400, 'Informe um intervalo crescente de até 366 dias.')
    const today = localDate.format(now())
    const end = [to, today].sort()[0]
    const result =
      from > today ? { days: [], unavailable: false } : await load(query, { from, to: end }, true)
    return {
      from,
      to,
      side,
      unavailable: result.unavailable,
      quotes: result.days.flatMap(({ quote, day }) => (quote ? [quoteReference(quote, day, side)] : [])),
    }
  }

  async function preload(instants: string[], policy: Policy, query = defaultQuery) {
    const today = localDate.format(now())
    const dates = [...new Set(instants.map((instant) => localDate.format(new Date(instant))))]
      .sort()
      .filter((date) => date >= firstDay && date <= today)
    const windows: Dates[] = []
    for (const date of dates) {
      const last = windows.at(-1)
      const earliest = policy === 'previous' ? changeDate(date, -lookback) : date
      const from = earliest < firstDay ? firstDay : earliest
      // Batch contiguous history without unbounded requests for long imports.
      if (last && Date.parse(date) - Date.parse(last.from) < maxDays * dayMs) last.to = date
      else windows.push({ from, to: date })
    }
    for (const window of windows.slice(0, 12)) {
      const result = await load(query, window, true)
      if (result.unavailable) break
    }
  }

  async function resolveMany(
    instants: string[],
    policy: Policy,
    side = defaultSide,
    query = defaultQuery,
  ) {
    const instant = now()
    const today = localDate.format(instant)
    const dates = new Map([...new Set(instants)].map((at) => [at, localDate.format(new Date(at))]))
    const sorted = [...dates.values()].filter((date) => date >= firstDay && date <= today).sort()
    const references = new Map<string, PtaxReference>()
    if (!sorted.length) return references
    const earliest = policy === 'previous' ? changeDate(sorted[0], -lookback) : sorted[0]
    const cached = await readDays(query, { from: earliest, to: sorted[sorted.length - 1] })
    const byDay = new Map(cached.map(({ day, quote }) => [day, quote]))
    for (const [at, date] of dates) {
      if (date < firstDay || date > today) continue
      const cutoff = Math.min(Date.parse(at), +instant)
      for (let gap = 0; gap <= (policy === 'previous' ? lookback : 0); gap++) {
        const quote = byDay.get(changeDate(date, -gap))
        if (quote && publishedBy(quote.quotedAt, cutoff)) {
          references.set(at, quoteReference(quote, date, side))
          break
        }
      }
    }
    return references
  }

  async function resolve(at: string, policy: Policy, side?: Side, query = defaultQuery, refresh = true) {
    const { reference } = await lookup({ at, policy, side }, query, refresh)
    return reference && { fx: reference.brlPerUsd, metadata: { fxReference: JSON.stringify(reference) } }
  }

  const provider: FxProvider = {
    async rates(period: Window) {
      const from = localDate.format(new Date(period.from))
      const to = localDate.format(new Date(period.through))
      const result = await history({ from, to })
      return result.quotes
        .filter(
          ({ quotedAt }) =>
            Date.parse(quotedAt) >= Date.parse(period.from) &&
            publishedBy(quotedAt, Date.parse(period.through)),
        )
        .map(({ quotedAt, brlPerUsd, source, quality }) => ({
          at: quotedAt,
          brlPerUsd,
          source,
          quality,
        }))
    },
  }
  return { lookup, history, preload, resolveMany, resolve, rates: provider.rates }
}
export type Ptax = ReturnType<typeof createPtax>
