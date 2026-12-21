import { Decimal } from 'decimal.js'
import { z } from 'zod'
import {
  asDate,
  CatalogSourceError,
  coinGeckoJson,
  download,
  type SourceContext,
} from './catalog-download.ts'
import type { Candidate, CatalogBatch } from './catalog-model.ts'

const cryptoSource = 'CoinGecko API · Coins Markets'
const isoSource = 'SIX · ISO 4217 Maintenance Agency'
const isoUrl =
  'https://www.six-group.com/dam/download/financial-information/data-center/iso-currrency/lists/list-one.xml'
const excludedIso = new Set([
  'XAU',
  'XAG',
  'XPT',
  'XPD',
  'XTS',
  'XXX',
  'XBA',
  'XBB',
  'XBC',
  'XBD',
  'XDR',
  'XSU',
  'XUA',
])

export const cryptoAnchors: Candidate[] = [
  {
    id: 'coingecko:bitcoin',
    ticker: 'BTC',
    name: 'Bitcoin',
    kind: 'Criptomoeda',
    currency: 'USD',
    market: 'Bitcoin',
    identifiers: { coingecko: 'bitcoin' },
    source: 'Bitcoin · projeto oficial',
    referenceDate: '2009-01-03',
    pinned: true,
  },
  {
    id: 'coingecko:ethereum',
    ticker: 'ETH',
    name: 'Ethereum',
    kind: 'Criptomoeda',
    currency: 'USD',
    market: 'Ethereum',
    identifiers: { coingecko: 'ethereum' },
    source: 'Ethereum · projeto oficial',
    referenceDate: '2015-07-30',
    pinned: true,
  },
  {
    id: 'coingecko:usd-coin',
    ticker: 'USDC',
    name: 'USDC',
    kind: 'Stablecoin',
    currency: 'USD',
    market: 'Global (multi-rede)',
    identifiers: { coingecko: 'usd-coin', issuer: 'Circle' },
    source: 'Circle · USDC',
    referenceDate: '2018-09-26',
    pinned: true,
  },
]
const assetsPage = z.array(
  z.object({
    id: z.string().min(1),
    symbol: z.string().min(1),
    name: z.string().min(1),
    market_cap: z.string().nullable(),
    last_updated: z.iso.datetime().nullable(),
  }),
)

async function coinPages(ctx: SourceContext, stable: boolean, exclude: Set<string>) {
  const perPage = 250
  const collected = new Map<string, z.infer<typeof assetsPage>[number]>()
  for (let page = 1; page <= 6; page++) {
    const url = new URL('https://api.coingecko.com/api/v3/coins/markets')
    url.search = new URLSearchParams({
      vs_currency: 'usd',
      order: 'market_cap_desc',
      per_page: String(perPage),
      page: String(page),
      ...(stable && { category: 'stablecoins' }),
    }).toString()
    const rows = assetsPage.parse(await coinGeckoJson(ctx, url))
    for (const row of rows) if (!collected.has(row.id)) collected.set(row.id, row)
    const ranked = [...collected.values()].filter(
      (row) => !exclude.has(row.id) && row.market_cap !== null && new Decimal(row.market_cap).gt(0),
    )
    // Exhaust the stablecoin category to positively exclude it from the crypto ranking.
    // For crypto, keep reading if the boundary is tied or the first page had many excluded coins.
    const last = rows.at(-1)?.market_cap
    const boundary = ranked[199]?.market_cap
    if (rows.length < perPage || (!stable && boundary && last && new Decimal(last).lt(boundary)))
      return collected
  }
  throw new CatalogSourceError('PAGINACAO_COIN_GECKO_INCOMPLETA')
}

const directoryCoin = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,129}$/),
  symbol: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1),
})

async function coinDirectory(ctx: SourceContext, stable: Set<string>): Promise<Candidate[]> {
  const url = new URL('https://api.coingecko.com/api/v3/coins/list')
  const records = z.array(z.unknown()).parse(await coinGeckoJson(ctx, url))
  const referenceDate = asDate(ctx.now)
  const items: Candidate[] = []
  for (const record of records) {
    const parsed = directoryCoin.safeParse(record)
    if (!parsed.success) continue
    const { id, symbol, name } = parsed.data
    const ticker = symbol.toUpperCase()
    if (ticker.length > 40) continue
    items.push({
      id: `coingecko:${id}`,
      ticker,
      name: name.slice(0, 160),
      kind: stable.has(id) ? 'Stablecoin' : 'Criptomoeda',
      currency: 'USD',
      market: 'Global (multi-rede)',
      identifiers: { coingecko: id },
      referenceDate,
      source: 'CoinGecko · Coins List',
    })
  }
  if (
    !items.some((item) => item.id === 'coingecko:bitcoin') ||
    !items.some((item) => item.id === 'coingecko:usd-coin')
  )
    throw new CatalogSourceError('DIRETORIO_CRIPTO_INCOMPLETO')
  return items
}

export async function cryptoCatalog(ctx: SourceContext): Promise<CatalogBatch[]> {
  const stable = await coinPages(ctx, true, new Set())
  if (!stable.has('usd-coin')) throw new CatalogSourceError('STABLECOIN_SEM_USDC')
  const stableIds = new Set(stable.keys())
  const assets = await coinPages(ctx, false, stableIds)
  // A indisponibilidade da lista extensa não derruba o ranking nem apaga o diretório anterior.
  const directory = await coinDirectory(ctx, stableIds).catch(() => undefined)
  const today = asDate(ctx.now)
  return (['Criptomoeda', 'Stablecoin'] as const).map((kind) => {
    const isStable = kind === 'Stablecoin'
    const anchors = cryptoAnchors.filter((item) => item.kind === kind)
    const ranking = [...(isStable ? stable : assets).values()]
      .filter(
        (row) =>
          (isStable || !stable.has(row.id)) &&
          row.last_updated &&
          row.last_updated.slice(0, 10) <= today,
      )
      .flatMap((row): Candidate[] => {
        if (!row.market_cap || !new Decimal(row.market_cap).gt(0) || row.symbol.length > 40) return []
        const anchor = anchors.find((item) => item.id === `coingecko:${row.id}`)
        return [
          {
            id: `coingecko:${row.id}`,
            ticker: row.symbol.toUpperCase(),
            name: row.name.slice(0, 160),
            market: anchor?.market ?? 'Global (multi-rede)',
            kind,
            identifiers: { coingecko: row.id, ...anchor?.identifiers },
            source: cryptoSource,
            currency: 'USD',
            score: row.market_cap,
            referenceDate: row.last_updated?.slice(0, 10) ?? today,
            ...(anchor && { pinned: true }),
          },
        ]
      })
    return {
      kind,
      market: 'Global · identificação CoinGecko; agregação por ativo, não negociação por rede',
      source: cryptoSource,
      metric: 'Capitalização reportada pelo provedor, USD',
      window: 'Snapshot observado em UTC; categoria stablecoins do provedor separada de cripto',
      tieBreak: 'Identificador CoinGecko em ordem ASCII',
      referenceDate: today,
      candidates: [...ranking, ...anchors.filter((item) => !ranking.some((row) => row.id === item.id))],
      ...(!isStable && directory && { directory: { provider: 'CoinGecko' as const, items: directory } }),
    }
  })
}

function fiat(ticker: string, name: string, date: string, number?: string): Candidate {
  return {
    id: `iso4217:${ticker}`,
    ticker,
    name,
    kind: 'Moeda fiduciária',
    currency: ticker,
    market: 'ISO 4217',
    identifiers: { iso4217: ticker, ...(number && { iso4217Numeric: number }) },
    source: isoSource,
    referenceDate: date,
  }
}

const cash = (item: Candidate): Candidate => ({
  ...item,
  id: `cash:${item.ticker}`,
  name: `Caixa · ${item.name}`,
  kind: 'Caixa',
  market: 'Caixa contábil',
})

export const fiatAnchors = [
  fiat('BRL', 'Real brasileiro', '1994-07-01', '986'),
  fiat('USD', 'Dólar dos Estados Unidos', '2026-09-17', '840'),
]
export const cashAnchors = fiatAnchors.map(cash)

export function isoCurrencies(text: string): { date: string; candidates: Candidate[] } {
  const date = /<ISO_4217 Pblshd="(\d{4}-\d{2}-\d{2})">/.exec(text)?.[1]
  if (!date || !text.trimEnd().endsWith('</ISO_4217>')) throw new CatalogSourceError('ISO_INVALIDO')
  const candidates = new Map<string, Candidate>()
  for (const row of text.matchAll(/<CcyNtry>([\s\S]*?)<\/CcyNtry>/g)) {
    const ticker = /<Ccy>([A-Z]{3})<\/Ccy>/.exec(row[1])?.[1]
    const numeric = /<CcyNbr>(\d{3})<\/CcyNbr>/.exec(row[1])?.[1]
    const name = /<CcyNm>([^<]+)<\/CcyNm>/.exec(row[1])?.[1]
    if (!ticker || !name || !numeric || excludedIso.has(ticker) || candidates.has(ticker)) continue
    candidates.set(ticker, fiat(ticker, name.replaceAll('&amp;', '&').trim(), date, numeric))
  }
  if (!candidates.has('BRL') || !candidates.has('USD')) throw new CatalogSourceError('ISO_SEM_BRL_USD')
  return { date, candidates: [...candidates.values()] }
}

export async function fiatCatalog(ctx: SourceContext): Promise<CatalogBatch[]> {
  const { date, candidates } = isoCurrencies((await download(ctx, isoUrl)).toString())
  if (candidates.length < 130 || date > asDate(ctx.now)) throw new CatalogSourceError('ISO_INCOMPLETO')
  return [
    {
      kind: 'Moeda fiduciária',
      market: 'Global · ISO 4217',
      source: isoSource,
      metric: 'Não aplicável: todos os códigos monetários fiduciários elegíveis',
      window: 'Edição corrente da lista 1',
      tieBreak: 'Código ISO 4217 em ordem ASCII',
      referenceDate: date,
      candidates,
      ranked: false,
      shortfall: {
        status: 'SMALL_UNIVERSE',
        reason: 'A lista ISO filtrada contém menos de 200 moedas fiduciárias distintas.',
      },
    },
    {
      kind: 'Caixa',
      market: 'Caixa contábil',
      source: isoSource,
      metric: 'Sem ranking: modelos nas duas moedas-base do aplicativo',
      window: 'Edição corrente da lista 1',
      tieBreak: 'Código ISO 4217 em ordem ASCII',
      referenceDate: date,
      candidates: candidates.filter((item) => item.ticker === 'USD' || item.ticker === 'BRL').map(cash),
      shortfall: {
        status: 'NOT_RANKED',
        reason: 'Caixa representa saldo de liquidação em conta, não um produto negociado.',
      },
    },
    {
      kind: 'Outro',
      market: 'Não aplicável',
      source: 'Cadastro manual',
      metric: 'Sem ranking',
      window: 'Não aplicável',
      tieBreak: 'Não aplicável',
      referenceDate: date,
      candidates: [],
      shortfall: {
        status: 'NOT_RANKED',
        reason:
          'A classe representa instrumentos personalizados da carteira, não um universo público comparável.',
      },
    },
  ]
}
