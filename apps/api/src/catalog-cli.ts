import { resolve } from 'node:path'
import { refreshCatalog, seedCatalog } from './catalog-refresh.ts'
import { openDatabase } from './db.ts'

const db = await openDatabase({
  url: process.env.DATABASE_URL,
  directory: resolve(process.env.DATA_DIR || '.data/pg'),
})
try {
  await seedCatalog(db)
  const result = await refreshCatalog(db, {
    force: process.argv.includes('--force'),
    coinGeckoKey: process.env.COINGECKO_DEMO_KEY,
  })
  console.table(result.filter((row) => row.status !== 'CACHED'))
  if (result.some((entry) => entry.status === 'FAILED')) process.exitCode = 1
} finally {
  await db.close()
}
