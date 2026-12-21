import { randomBytes } from 'node:crypto'
import { writeFile } from 'node:fs/promises'

await writeFile(
  new URL('../.env', import.meta.url),
  `POSTGRES_PASSWORD=${randomBytes(32).toString('hex')}\nAPP_ORIGIN=http://localhost:3000\n`,
  { mode: 0o600, flag: 'wx' },
)
