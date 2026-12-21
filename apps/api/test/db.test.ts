import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sql } from 'drizzle-orm'
import { expect, it } from 'vitest'
import { openDatabase } from '../src/db.ts'

it('cria o diretório privado e reabre a base local sem reaplicar migrações', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'vertice-db-test-'))
  const directory = join(temporary, '.data', 'pg')
  try {
    const initial = await openDatabase({ directory })
    const versions = await initial.query(sql`SELECT * FROM schema_migrations ORDER BY name`)
    await initial.close()
    expect(versions.length).toBeGreaterThan(0)
    const reopened = await openDatabase({ directory })
    try {
      expect(await reopened.query(sql`SELECT * FROM schema_migrations ORDER BY name`)).toEqual(versions)
    } finally {
      await reopened.close()
    }
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}, 30000)
