import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import helmet from '@fastify/helmet'
import rateLimit from '@fastify/rate-limit'
import { z } from 'zod'
import { checkPassword, hashToken, newToken, validToken, type AuthRepository, type LoginAccount } from './auth.js'
import type { FieldRepository } from './field.js'

const credentials = z.object({
  email: z.string().trim().email().max(320).transform(value => value.toLowerCase()),
  password: z.string().min(1).max(1024).refine(value => Buffer.byteLength(value, 'utf8') <= 72),
  code: z.string().regex(/^\d{6}$/).optional(),
}).strict()

export async function createApp(options: { auth: AuthRepository; field?: FieldRepository; origin: string; production: boolean }) {
  const app = Fastify({
    bodyLimit: 16 * 1024,
    requestTimeout: 15000,
    trustProxy: false,
    logger: false,
  })
  const cookieName = options.production ? '__Host-cg_session' : 'cg_session'
  const cookieOptions = { path: '/', httpOnly: true, secure: options.production, sameSite: 'strict' as const }
  const ttlSeconds = 8 * 60 * 60
  await app.register(helmet, { contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } } })
  await app.register(cookie)
  await app.register(rateLimit, { max: 120, timeWindow: '1 minute' })

  app.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    // The web API is designed for same-origin reverse proxying. A strict
    // Origin check on mutations provides CSRF defense in addition to cookies.
    if (!['GET','HEAD','OPTIONS'].includes(request.method) && request.headers.origin !== options.origin) {
      return reply.code(403).send({ error: 'Origen no permitido' })
    }
    if (options.production && !request.url.startsWith('/api/v1/health/')) {
      if (!await options.auth.ready()) return reply.code(503).send({ error: 'Migración pendiente de validación' })
    }
  })
  app.setErrorHandler((error, request, reply) => {
    const candidate = typeof error === 'object' && error !== null && 'statusCode' in error ? error.statusCode : undefined
    const status = typeof candidate === 'number' && candidate >= 400 && candidate < 500 ? candidate : 500
    if (status === 500) console.error(JSON.stringify({ event: 'request_failed', requestId: request.id }))
    return reply.code(status).send({ error: status === 500 ? 'Error interno' : 'Solicitud rechazada' })
  })
  app.get('/api/v1/health/live', async () => ({ status: 'ok' }))
  app.get('/api/v1/health/ready', async (_request, reply) => {
    try {
      const ready = await options.auth.ready()
      return reply.code(ready ? 200 : 503).send({ status: ready ? 'ready' : 'migration_pending' })
    } catch { return reply.code(503).send({ status: 'unavailable' }) }
  })
  app.post('/api/v1/auth/login', { config: { rateLimit: { max: 8, timeWindow: '1 minute' } } }, async (request, reply) => {
    const body = credentials.safeParse(request.body)
    if (!body.success) return reply.code(400).send({ error: 'Credenciales no válidas' })
    const account = await options.auth.account(body.data.email)
    if (!await checkPassword(account, body.data.password) || !account) return reply.code(401).send({ error: 'Credenciales incorrectas' })
    // Verify the existing factor without creating a password-only session.
    // Accounts requiring MFA without an imported factor remain blocked.
    if (account.mfaRequired) {
      if (!body.data.code) return reply.code(403).send({ error:'Se requiere verificación en dos pasos',code:'MFA_REQUIRED' })
      if (!await options.auth.verifyMfa(account.id,body.data.code)) return reply.code(401).send({error:'Verificación no válida'})
    }
    const previous = request.cookies[cookieName]
    if (validToken(previous)) await options.auth.revokeSession(hashToken(previous))
    const token = newToken()
    await options.auth.createSession(account.id,hashToken(token),new Date(Date.now()+ttlSeconds*1000),account.mfaRequired?2:1)
    reply.setCookie(cookieName, token, { ...cookieOptions, maxAge: ttlSeconds })
    const { passwordHash: _password, mfaRequired: _mfa, ...profile } = account satisfies LoginAccount
    return { user: profile }
  })
  app.get('/api/v1/auth/session', async (request, reply) => {
    const token = request.cookies[cookieName]
    const profile = validToken(token) ? await options.auth.session(hashToken(token)) : null
    if (!profile) return reply.code(401).send({ error: 'Sesión no válida' })
    return { user: profile }
  })
  app.post('/api/v1/auth/logout', async (request, reply) => {
    const token = request.cookies[cookieName]
    if (validToken(token)) await options.auth.revokeSession(hashToken(token))
    reply.clearCookie(cookieName, cookieOptions)
    return reply.code(204).send()
  })
  if (options.field) {
    const field=options.field
    const pagination=z.object({limit:z.coerce.number().int().min(1).max(100).default(50),offset:z.coerce.number().int().min(0).max(100000).default(0)}).strict()
    app.get('/api/v1/field/forms',async (request,reply)=>{
      const token=request.cookies[cookieName]
      if(!validToken(token)) return reply.code(401).send({error:'Sesión no válida'})
      const digest=hashToken(token)
      const profile=await options.auth.session(digest)
      if(!profile) return reply.code(401).send({error:'Sesión no válida'})
      if(profile.role!=='professional'||!profile.entityId) return reply.code(403).send({error:'Acceso denegado'})
      const params=pagination.safeParse(request.query)
      if(!params.success) return reply.code(400).send({error:'Paginación no válida'})
      const items=await field.assignedForms(digest,params.data.limit,params.data.offset)
      return {items,limit:params.data.limit,offset:params.data.offset}
    })
  }
  return app
}
