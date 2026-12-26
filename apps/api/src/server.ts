import { resolve } from 'node:path'
import { createApi } from './api.ts'
import { createQuoteLookup, startCatalogQuotes } from './catalog-quotes.ts'
import { seedCatalog, startCatalogRefresh } from './catalog-refresh.ts'
import { openDatabase } from './db.ts'
import { createPtax } from './ptax.ts'

const db = await openDatabase({
  url: process.env.DATABASE_URL,
  directory: resolve(process.env.DATA_DIR || '.data/pg'),
})
const ptax = createPtax(db.query)
const app = await createApi(db, {
  origin: process.env.APP_ORIGIN,
  logging: true,
  ptaxService: ptax,
  quoteFetch: fetch,
  historyFetch: fetch,
  autoSync: true,
  coinGeckoKey: process.env.COINGECKO_DEMO_KEY,
  loadQuote: createQuoteLookup(db.query, fetch, process.env.COINGECKO_DEMO_KEY),
})
let stopCatalog: (() => Promise<void>) | undefined
let stopQuotes: (() => Promise<void>) | undefined
let ptaxTimer: ReturnType<typeof setInterval> | undefined
let ptaxPoll: Promise<unknown> | undefined
function updatePtax() {
  ptaxPoll ??= ptax
    .lookup({})
    .catch(() => app.log.warn('Não foi possível consultar o cache PTAX'))
    .finally(() => {
      ptaxPoll = undefined
    })
}
app.addHook('onClose', async () => {
  clearInterval(ptaxTimer)
  await Promise.all([ptaxPoll, stopCatalog?.(), stopQuotes?.()])
  await db.close()
})
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void app.close())
try {
  await seedCatalog(db)
  stopCatalog = startCatalogRefresh(db, {
    hours: process.env.CATALOG_REFRESH_HOURS,
    coinGeckoKey: process.env.COINGECKO_DEMO_KEY,
    onResult: (sources) => app.log.info({ sources }, 'Atualização do catálogo'),
  })
  await app.listen({ host: process.env.HOST || '127.0.0.1', port: Number(process.env.PORT || 4000) })
  stopQuotes = startCatalogQuotes(db, {
    minutes: process.env.QUOTE_REFRESH_MINUTES,
    coinGeckoKey: process.env.COINGECKO_DEMO_KEY,
    onResult: (result) => app.log.info(result, 'Atualização de cotações públicas'),
  })
  updatePtax()
  ptaxTimer = setInterval(updatePtax, 15 * 60_000).unref()
} catch (error) {
  await app.close()
  throw error
}
