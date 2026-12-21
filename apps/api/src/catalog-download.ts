import { setTimeout as wait } from 'node:timers/promises'
import { unzipSync } from 'fflate'

const maxResponse = 32 * 1024 * 1024
export class CatalogSourceError extends Error {
  readonly code: string
  readonly retryAfter?: string | null

  constructor(code: string, retryAfter?: string | null) {
    super(code)
    this.code = code
    this.retryAfter = retryAfter
  }
}

export type SourceContext = {
  fetch: typeof fetch
  now: Date
  signal?: AbortSignal
  coinGeckoKey?: string
}

export function asDate(time: Date, timeZone = 'UTC') {
  return new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' }).format(time)
}

export function isoDay(raw: string) {
  if (!/^\d{8}$/.test(raw)) throw new CatalogSourceError('DATA_INVALIDA')
  return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6)}`
}

export function brazilianDate(raw: string) {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw)
  return match ? `${match[3]}-${match[2]}-${match[1]}` : ''
}

export async function download(ctx: SourceContext, url: URL | string, headers?: HeadersInit) {
  const timeLimit = AbortSignal.timeout(20_000)
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeLimit]) : timeLimit
  let response: Response
  try {
    response = await ctx.fetch(url, { signal, headers })
  } catch {
    throw new CatalogSourceError('REDE')
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new CatalogSourceError(`HTTP_${response.status}`, response.headers.get('retry-after'))
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const row = await reader.read()
      if (row.done) break
      size += row.value.byteLength
      if (size > maxResponse) throw new CatalogSourceError('RESPOSTA_GRANDE')
      chunks.push(row.value)
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error instanceof CatalogSourceError ? error : new CatalogSourceError('REDE')
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, size)
}

export function unzipEntry(bytes: Uint8Array, filename: string) {
  const files = unzipSync(bytes, {
    filter: (file) => file.name === filename && file.originalSize <= 64 * 1024 * 1024,
  })
  return files[filename]
}

export async function json(ctx: SourceContext, url: URL, headers?: HeadersInit): Promise<unknown> {
  const payload = await download(ctx, url, headers)
  // Preserve numeric source literals exactly; financial values never pass through binary arithmetic.
  return JSON.parse(payload.toString('utf8'), (_key, value, original?: { source?: string }) =>
    typeof value === 'number' ? original?.source : value,
  )
}

export async function coinGeckoJson(ctx: SourceContext, url: URL, background = true) {
  const headers = ctx.coinGeckoKey ? { 'x-cg-demo-api-key': ctx.coinGeckoKey } : undefined
  const secure = {
    ...ctx,
    fetch: (input: URL | Request | string, init?: RequestInit) =>
      ctx.fetch(input, { ...init, redirect: 'error' }),
  }
  try {
    return await json(secure, url, headers)
  } catch (error) {
    if (!background || !(error instanceof CatalogSourceError) || error.code !== 'HTTP_429') throw error
    const seconds = error.retryAfter
    if (!seconds || !/^\d{1,3}$/.test(seconds) || Number(seconds) > 120) throw error
    await wait((Number(seconds) + 1) * 1000, undefined, { signal: ctx.signal })
    return json(secure, url, headers)
  }
}

export async function latestSession<T>(today: string, read: (date: string) => Promise<T | undefined>) {
  const day = new Date(`${today}T00:00:00Z`)
  for (let attempts = 0; attempts < 10; attempts++) {
    if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6) {
      const date = day.toISOString().slice(0, 10)
      try {
        const result = await read(date)
        if (result) return { date, result }
      } catch (error) {
        if (!(error instanceof CatalogSourceError) || error.code !== 'HTTP_404') throw error
      }
    }
    day.setUTCDate(day.getUTCDate() - 1)
  }
  throw new CatalogSourceError('SEM_PREGAO_RECENTE')
}
