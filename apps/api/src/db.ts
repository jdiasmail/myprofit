import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { type SQL, sql } from 'drizzle-orm'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'

export type Query = <Row extends Record<string, unknown>>(statement: SQL) => Promise<Row[]>
export type Database = {
  query: Query
  transaction: <Result>(callback: (query: Query) => Promise<Result>) => Promise<Result>
  close: () => Promise<void>
}

function queryFor(client: Pick<PgDatabase<PgQueryResultHKT>, 'execute'>): Query {
  return async <Row extends Record<string, unknown>>(statement: SQL) => {
    const result = await client.execute(statement)
    return (result as { rows: Row[] }).rows
  }
}

export async function openDatabase(
  options: { url?: string; directory?: string } = {},
): Promise<Database> {
  let client: PgDatabase<PgQueryResultHKT>
  let close: () => Promise<void>
  if (options.url) {
    const [{ Pool }, { drizzle }] = await Promise.all([
      import('pg'),
      import('drizzle-orm/node-postgres'),
    ])
    const pool = new Pool({ connectionString: options.url, max: 10, connectionTimeoutMillis: 10_000 })
    close = () => pool.end()
    client = drizzle(pool)
  } else {
    const [{ PGlite }, { drizzle }] = await Promise.all([
      import('@electric-sql/pglite'),
      import('drizzle-orm/pglite'),
    ])
    if (options.directory) await mkdir(options.directory, { recursive: true, mode: 0o700 })
    const embedded = new PGlite(options.directory ?? 'memory://')
    close = () => embedded.close()
    client = drizzle(embedded)
  }
  const db: Database = {
    query: queryFor(client),
    transaction: (callback) => client.transaction((tx) => callback(queryFor(tx))),
    close,
  }
  try {
    await migrate(db)
    return db
  } catch (error) {
    await close()
    throw error
  }
}

// Static, versioned SQL only. Runtime inputs always use bound parameters.
async function migrate(db: Database) {
  const directory = new URL('../migrations/', import.meta.url)
  const names = (await readdir(fileURLToPath(directory)))
    .filter((name) => /^\d+_.+\.sql$/.test(name))
    .sort()
  if (!names.length) throw new Error('Nenhuma migração encontrada')
  await db.transaction(async (query) => {
    await query(sql`SELECT pg_advisory_xact_lock(7981721)`)
    await query(sql`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`)
    for (const name of names) {
      const contents = await readFile(new URL(name, directory), 'utf8')
      const checksum = createHash('sha256').update(contents).digest('hex')
      const [previous] = await query(sql`SELECT checksum FROM schema_migrations WHERE name=${name}`)
      if (previous) {
        if (previous.checksum !== checksum) throw new Error(`Migração já aplicada foi alterada: ${name}`)
        continue
      }
      for (const part of contents.split(/^-- breakpoint\s*$/m)) {
        if (part.trim()) await query(sql.raw(part))
      }
      await query(sql`INSERT INTO schema_migrations(name,checksum) VALUES (${name},${checksum})`)
    }
  })
}
