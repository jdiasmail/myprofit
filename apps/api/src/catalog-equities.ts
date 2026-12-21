import { Decimal } from 'decimal.js'
import type { CatalogKind } from './catalog.ts'
import {
  asDate,
  CatalogSourceError,
  download,
  isoDay,
  latestSession,
  type SourceContext,
  unzipEntry,
} from './catalog-download.ts'
import type { Candidate, CatalogBatch } from './catalog-model.ts'

const brSource = 'B3 · Séries Históricas COTAHIST'
const usSource = 'FINRA · Reg SHO Consolidated NMS + Nasdaq Trader · Symbol Directory'
const markets: Record<string, string> = { A: 'XASE', N: 'XNYS', P: 'ARCX', Z: 'BATS', V: 'IEXG' }

function b3Class(market: string, bdi: string, spec: string): CatalogKind | undefined {
  if (market === '070' || market === '080') return 'Opção'
  if (market !== '010') return undefined
  if (/^DR[123NE]$/.test(spec)) return 'BDR'
  if (spec === 'CI' && bdi === '12') return 'FII'
  if (spec === 'CI' && bdi === '14') return 'ETF'
  if (/^(ON|PN[A-Z]?|UNT)$/.test(spec)) return 'Ação brasileira'
  return undefined
}

export function b3Instruments(text: string, date: string): Candidate[] {
  const rawDate = date.replaceAll('-', '')
  if (!text.startsWith('00COTAHIST') || !text.trimEnd().split('\n').at(-1)?.startsWith('99'))
    throw new CatalogSourceError('COTAHIST_INVALIDO')
  const candidates: Candidate[] = []
  for (const line of text.split('\n')) {
    if (!line.startsWith(`01${rawDate}`) || line.length < 245) continue
    const marketType = line.slice(24, 27)
    const spec = line.slice(39, 49).trim().split(/\s+/)[0]
    const kind = b3Class(marketType, line.slice(10, 12), spec)
    const ticker = line.slice(12, 24).trim()
    const shortName = line.slice(27, 39).trim()
    const isin = line.slice(230, 242).trim()
    const volume = line.slice(170, 188)
    if (!kind || !ticker || !shortName || !isin || !/^\d+$/.test(volume) || !new Decimal(volume).gt(0))
      continue
    const option = kind === 'Opção'
    const expiry = option ? isoDay(line.slice(202, 210)) : null
    const strike = option ? new Decimal(line.slice(188, 201)).div(100).toFixed() : null
    const side = marketType === '070' ? 'CALL' : 'PUT'
    const id = option ? `b3:option:${ticker}:${expiry}:${side}:${strike}:${isin}` : `b3:${isin}`
    candidates.push({
      id,
      ticker,
      kind,
      name: option ? `${shortName} · ${side} · ${expiry} · ${strike} BRL` : shortName,
      currency: 'BRL',
      market: 'BVMF',
      identifiers:
        option && expiry && strike
          ? { b3: ticker, underlyingIsin: isin, expiry, strike, side }
          : { b3: ticker, isin },
      source: brSource,
      score: new Decimal(volume).div(100).toFixed(),
      referenceDate: date,
    })
  }
  return candidates
}

export async function b3Catalog(ctx: SourceContext): Promise<CatalogBatch[]> {
  const { date, result } = await latestSession(asDate(ctx.now, 'America/Sao_Paulo'), async (date) => {
    const parts = date.split('-')
    const file = `COTAHIST_D${parts.reverse().join('')}`
    const buffer = await download(ctx, `https://bvmf.bmfbovespa.com.br/InstDados/SerHist/${file}.ZIP`)
    const entry = unzipEntry(buffer, `${file}.TXT`)
    if (!entry && buffer.length > 22) throw new CatalogSourceError('COTAHIST_SEM_ARQUIVO')
    return entry ? b3Instruments(new TextDecoder('latin1').decode(entry), date) : undefined
  })
  const kinds = ['Ação brasileira', 'BDR', 'FII', 'Opção'] as const
  return kinds.map((kind) => ({
    kind,
    market: 'B3 · BVMF',
    source: brSource,
    metric: 'Volume financeiro negociado, BRL',
    window: 'Último pregão disponível; somente lotes-padrão à vista ou opções 070/080',
    tieBreak: 'Identificador estável em ordem ASCII',
    referenceDate: date,
    candidates: result.filter((item) => item.kind === kind),
    ...(kind === 'Ação brasileira' && {
      directory: { provider: 'B3' as const, items: result.filter((item) => item.kind !== 'Opção') },
    }),
  }))
}

function finraVolumes(text: string, date: string) {
  const [header, ...rows] = text.trim().split(/\r?\n/)
  if (
    header !== 'Date|Symbol|ShortVolume|ShortExemptVolume|TotalVolume|Market' ||
    rows.at(-1) !== String(rows.length - 1)
  )
    throw new CatalogSourceError('FINRA_INVALIDO')
  const expected = date.replaceAll('-', '')
  const volumes = new Map<string, string>()
  for (const row of rows.slice(0, -1)) {
    const [day, ticker, , , volume] = row.split('|')
    if (day !== expected || !ticker || !/^\d+(?:\.\d+)?$/.test(volume))
      throw new CatalogSourceError('FINRA_REGISTRO_INVALIDO')
    if (new Decimal(volume).gt(0)) volumes.set(ticker, volume)
  }
  return volumes
}

const ibit: Candidate = {
  id: 'us:XNAS:IBIT',
  ticker: 'IBIT',
  name: 'iShares Bitcoin Trust ETF',
  kind: 'ETF',
  currency: 'USD',
  market: 'XNAS',
  identifiers: { nasdaq: 'IBIT', cusip: '46438F101' },
  source: 'iShares · iShares Bitcoin Trust ETF',
  referenceDate: '2024-01-11',
  pinned: true,
}

// Diretórios nasdaqlisted.txt e otherlisted.txt de 18/12/2026.
const listings = [
  ['ARCX', 'SLV', 'iShares Silver Trust', 'ETF'],
  ['XNYS', 'CRCL', 'Circle Internet Group, Inc. Class A Common Stock', 'Ação internacional'],
  ['XNAS', 'COIN', 'Coinbase Global, Inc. - Class A Common Stock', 'Ação internacional'],
  ['XNAS', 'IPGP', 'IPG Photonics Corporation - Common Stock', 'Ação internacional'],
] as const

export const usAnchors: Candidate[] = [
  ibit,
  ...listings.map(
    ([market, ticker, name, kind]): Candidate => ({
      id: `us:${market}:${ticker}`,
      ticker,
      name,
      kind,
      currency: 'USD',
      market,
      identifiers: { nasdaq: ticker },
      source: 'Nasdaq Trader · Symbol Directory',
      referenceDate: '2026-12-18',
      pinned: true,
    }),
  ),
]

export function usInstruments(finra: string, nasdaq: string, other: string, date: string): Candidate[] {
  const volumes = finraVolumes(finra, date)
  const candidates: Candidate[] = []
  for (const [native, data] of [
    [true, nasdaq],
    [false, other],
  ] as const) {
    const [header, ...rows] = data.trim().split(/\r?\n/)
    if (
      !header.startsWith(native ? 'Symbol|Security Name|' : 'ACT Symbol|Security Name|') ||
      !rows.at(-1)?.startsWith('File Creation Time:')
    )
      throw new CatalogSourceError('NASDAQ_INVALIDO')
    for (const row of rows.slice(0, -1)) {
      const columns = row.split('|')
      if (columns.length !== 8 || columns[native ? 3 : 6] !== 'N') continue
      const ticker = columns[0].trim()
      const market = native ? 'XNAS' : markets[columns[2]]
      const symbol = native ? ticker : columns[7].trim()
      const name = columns[1].trim().slice(0, 160)
      const score = volumes.get(symbol) ?? volumes.get(ticker) ?? volumes.get(columns[3])
      if (!ticker || !symbol || !market || !name) continue
      const isAdr = /\b(?:American Deposit[ao]ry|ADSs?|ADRs?)\b/i.test(name)
      const common =
        /\b(?:common (?:stock|shares?)|ordinary (?:shares?|stock)|capital stock|class [a-z] shares?)\b/i.test(
          name,
        )
      const kind =
        columns[native ? 6 : 4] === 'Y' ? 'ETF' : isAdr ? 'ADR' : common ? 'Ação internacional' : null
      if (!kind) continue
      const id = `us:${market}:${symbol}`
      const identity = usAnchors.find((anchor) => anchor.id === id)
      candidates.push({
        id,
        ticker,
        name,
        kind,
        currency: 'USD',
        market,
        identifiers: { nasdaq: symbol, ...identity?.identifiers },
        source: score ? usSource : 'Nasdaq Trader · Symbol Directory',
        score,
        referenceDate: date,
        ...(identity && { pinned: true }),
      })
    }
  }
  for (const anchor of usAnchors) {
    if (!candidates.some((item) => item.id === anchor.id)) candidates.push(anchor)
  }
  return candidates
}

export async function usCatalog(ctx: SourceContext): Promise<CatalogBatch[]> {
  const [{ date, result }, nasdaq, other] = await Promise.all([
    latestSession(asDate(ctx.now, 'America/New_York'), async (date) => {
      const file = `CNMSshvol${date.replaceAll('-', '')}.txt`
      return download(ctx, `https://cdn.finra.org/equity/regsho/daily/${file}`)
    }),
    download(ctx, 'https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqlisted.txt'),
    download(ctx, 'https://www.nasdaqtrader.com/dynamic/SymDir/otherlisted.txt'),
  ])
  const candidates = usInstruments(result.toString(), nasdaq.toString(), other.toString(), date)
  return (['Ação internacional', 'ETF', 'ADR'] as const).map((kind) => ({
    kind,
    market: 'Estados Unidos · XNAS, XNYS, XASE, ARCX, BATS, IEXG',
    source: usSource,
    metric: 'Unidades totais reportadas às instalações FINRA TRF/ADF (fora de bolsa)',
    window: 'Último pregão NMS com arquivo consolidado; cruzado com diretório atual',
    tieBreak: 'Identificador estável em ordem ASCII',
    referenceDate: date,
    candidates: candidates.filter((item) => item.kind === kind && (item.score || item.pinned)),
    ...(kind === 'Ação internacional' && {
      directory: { provider: 'US' as const, items: candidates },
    }),
  }))
}
