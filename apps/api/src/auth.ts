import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Database, Query } from './db.ts'
import { createSession, digest, hashPassword, RequestError, verifyPassword } from './security.ts'

export type User = { id: string; email: string }
const cookieName = 'carteira_session'
export const credentials = z.strictObject({
  email: z.string().trim().toLowerCase().max(254).email(),
  password: z.string().min(10, 'A senha deve ter pelo menos 10 caracteres.').max(256),
})

export async function audit(
  query: Query,
  userId: string,
  action: string,
  details: Record<string, unknown> = {},
) {
  await query(
    sql`INSERT INTO audit_logs(user_id,action,details) VALUES (${userId},${action},${JSON.stringify(details)}::jsonb)`,
  )
}

// Serialize writes and snapshot reads per owner. This also makes re-import checking
// atomic across multiple API instances backed by the same PostgreSQL database.
export function authenticated<T>(
  db: Database,
  request: FastifyRequest,
  work: (query: Query, user: User) => Promise<T>,
) {
  const token = request.cookies[cookieName]
  if (!token) throw new RequestError(401, 'Entre na sua conta.')
  return db.transaction(async (query) => {
    const [user] = await query<User>(sql`SELECT u.id,u.email FROM users u
      JOIN sessions s ON s.user_id=u.id
      WHERE s.token_hash=${digest(token)} AND s.expires_at>now() FOR UPDATE OF u`)
    if (!user) throw new RequestError(401, 'Sessão inválida ou expirada.')
    return work(query, user)
  })
}

export function registerAuth(api: FastifyInstance, db: Database, secure: boolean) {
  const options = { httpOnly: true, secure, sameSite: 'strict' as const, path: '/api' }
  for (const action of ['login', 'register'] as const) {
    api.post(
      `/api/${action}`,
      { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
      async (request, reply) => {
        const { email, password } = credentials.parse(request.body)
        const register = action === 'register'
        const hash = register ? await hashPassword(password) : undefined
        let userId: string
        if (hash) {
          userId = randomUUID()
        } else {
          const [row] = await db.query<{ id: string; password_hash: string }>(
            sql`SELECT id,password_hash FROM users WHERE email=${email}`,
          )
          if (!(await verifyPassword(password, row?.password_hash)) || !row)
            throw new RequestError(401, 'E-mail ou senha inválidos.')
          userId = row.id
        }
        const token = await db.transaction(async (query) => {
          if (hash) {
            const [created] = await query(sql`INSERT INTO users(id,email,password_hash)
            VALUES (${userId},${email},${hash}) ON CONFLICT(email) DO NOTHING RETURNING id`)
            if (!created) throw new RequestError(409, 'Este e-mail já está cadastrado.')
            await query(sql`INSERT INTO portfolios(user_id,name) VALUES (${userId},'Principal')`)
          }
          const existing = request.cookies[cookieName]
          if (existing) await query(sql`DELETE FROM sessions WHERE token_hash=${digest(existing)}`)
          await audit(query, userId, action)
          return createSession(query, userId)
        })
        reply.setCookie(cookieName, token, { ...options, maxAge: 7 * 24 * 60 * 60 })
        return { email }
      },
    )
  }
  api.post('/api/logout', async (request, reply) => {
    const token = request.cookies[cookieName]
    if (token)
      await db.transaction(async (query) => {
        const [session] = await query<{ user_id: string }>(
          sql`DELETE FROM sessions WHERE token_hash=${digest(token)} RETURNING user_id`,
        )
        if (session) await audit(query, session.user_id, 'logout')
      })
    reply.clearCookie(cookieName, options)
    return { ok: true }
  })
}
