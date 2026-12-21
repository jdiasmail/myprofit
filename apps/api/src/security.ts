import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { Query } from './db.ts'

export class RequestError extends Error {
  readonly statusCode: number
  constructor(status: number, message: string) {
    super(message)
    this.statusCode = status
  }
}

export function digest(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

const scheme = 'scrypt-17-8-1'
const dummySalt = randomBytes(16).toString('hex')
let pending = 0
async function derive(password: string, salt: string) {
  if (pending >= 4) throw new RequestError(429, 'Aguarde antes de tentar novamente.')
  pending++
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      scrypt(password, salt, 32, { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }, (error, key) => {
        if (error) reject(error)
        else resolve(key)
      })
    })
  } finally {
    pending--
  }
}
export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString('hex')
  const key = await derive(password, salt)
  return [scheme, salt, key.toString('hex')].join('$')
}
export async function verifyPassword(password: string, stored?: string) {
  const [prefix, salt, hash] = stored?.split('$') ?? []
  const key = await derive(password, salt || dummySalt)
  const expected = hash ? Buffer.from(hash, 'hex') : Buffer.alloc(32)
  return expected.length === key.length && timingSafeEqual(key, expected) && prefix === scheme
}

export async function createSession(query: Query, userId: string) {
  const token = randomBytes(32).toString('base64url')
  await query(sql`DELETE FROM sessions WHERE expires_at <= now()`)
  await query(
    sql`INSERT INTO sessions(token_hash,user_id,expires_at) VALUES (${digest(token)},${userId},now()+interval '7 days')`,
  )
  return token
}
