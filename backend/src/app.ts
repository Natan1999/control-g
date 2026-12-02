import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import helmet from '@fastify/helmet'
import rateLimit from '@fastify/rate-limit'
import { z } from 'zod'
import { hash } from 'bcryptjs'
import { checkPassword, hashToken, newToken, validToken, type AuthRepository, type LoginAccount } from './auth.js'
import type { FieldRepository } from './field.js'
import { captureSchema } from './capture.js'
import { provisionInput,teamAccountInput } from './organization.js'
import { assignmentInput } from './assignments.js'
import type { NativeAiService } from './ai.js'

const credentials = z.object({
  email: z.string().trim().email().max(320).transform(value => value.toLowerCase()),
  password: z.string().min(1).max(1024).refine(value => Buffer.byteLength(value, 'utf8') <= 72),
  code: z.string().regex(/^\d{6}$/).optional(),
}).strict()

export async function createApp(options: { auth: AuthRepository; field?: FieldRepository; ai?: NativeAiService; origin: string; production: boolean }) {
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
  if(options.auth.changePassword) app.post('/api/v1/auth/password',{config:{rateLimit:{max:5,timeWindow:'1 minute'}}},async(request,reply)=>{
    const token=request.cookies[cookieName]
    if(!validToken(token)) return reply.code(401).send({error:'Sesión no válida'})
    const digest=hashToken(token),actor=await options.auth.session(digest)
    if(!actor) return reply.code(401).send({error:'Sesión no válida'})
    const input=z.object({currentPassword:z.string().min(1).max(72).refine(x=>Buffer.byteLength(x,'utf8')<=72),newPassword:z.string().min(12).max(72).refine(x=>Buffer.byteLength(x,'utf8')<=72)}).strict().refine(x=>x.currentPassword!==x.newPassword).safeParse(request.body)
    if(!input.success) return reply.code(422).send({error:'Elige una contraseña nueva de al menos 12 caracteres.'})
    const account=await options.auth.account(actor.email)
    if(!account||account.id!==actor.id||!await checkPassword(account,input.data.currentPassword)) return reply.code(401).send({error:'Contraseña actual incorrecta'})
    if(!await options.auth.changePassword!(digest,account.passwordHash,await hash(input.data.newPassword,12))) return reply.code(409).send({error:'La contraseña no pudo cambiarse; vuelve a iniciar sesión.'})
    return reply.code(204).send()
  })
  if(options.ai) {
    const ai=options.ai
    app.route({method:['GET','POST'],url:'/api/v1/forms/ai',bodyLimit:60000,config:{rateLimit:{max:12,timeWindow:'1 minute'}},handler:async(request,reply)=>{
      const fail=(code:string,status:number)=>reply.code(status).send({ok:false,code,error:ai.message(code)})
      reply.header('X-Robots-Tag','noindex, nofollow, noarchive')
      const token=request.cookies[cookieName]
      if(!validToken(token)) return fail('AUTH_REQUIRED',401)
      const digest=hashToken(token),actor=await options.auth.session(digest)
      if(!actor) return fail('AUTH_INVALID',401)
      if(!['admin','coordinator'].includes(actor.role)) return fail('FORBIDDEN',403)
      if(request.method==='GET') return {ok:true,providers:ai.providers()}
      const parsed=ai.parse(request.body)
      if(!parsed.success) return fail('INPUT_INVALID',400)
      const input=parsed.data
      if(actor.role==='coordinator'&&actor.entityId!==input.entityId) return fail('ENTITY_FORBIDDEN',403)
      if(!ai.providers().includes(input.provider)) return fail('PROVIDER_NOT_CONFIGURED',503)
      let release:(()=>void)|undefined
      try {
        release=ai.reserveLocal(actor.id)
        if(!await ai.reserveQuota(digest,input.entityId)) return fail('ENTITY_FORBIDDEN',403)
        return {ok:true,...await ai.generate(input)}
      } catch(error) {
        const code=typeof error==='object'&&error&&'code'in error?String(error.code):'AI_UNAVAILABLE'
        const status=typeof error==='object'&&error&&'status'in error?Number(error.status):502
        if(status===429) reply.header('Retry-After','60')
        return fail(code,[400,403,429,502,503].includes(status)?status:502)
      } finally { release?.() }
    }})
  }
  if (options.field) {
    const field=options.field
    const pagination=z.object({limit:z.coerce.number().int().min(1).max(100).default(50),offset:z.coerce.number().int().min(0).max(100000).default(0)}).strict()
    if(field.mutateAssignment) app.post('/api/v1/management/assignments',async(request,reply)=>{
      const token=request.cookies[cookieName]
      if(!validToken(token)) return reply.code(401).send({error:'Sesión no válida'})
      const digest=hashToken(token),actor=await options.auth.session(digest)
      if(!actor) return reply.code(401).send({error:'Sesión no válida'})
      if(!['admin','coordinator'].includes(actor.role)) return reply.code(403).send({error:'Acceso denegado'})
      const input=assignmentInput.safeParse(request.body)
      if(!input.success) return reply.code(422).send({error:'Asignación no válida'})
      if(actor.role==='coordinator'&&input.data.operation==='create'&&input.data.data.entity_id!==actor.entityId) return reply.code(403).send({error:'Acceso denegado'})
      try {
        const result=await field.mutateAssignment!(digest,input.data)
        return result?{document:result}:reply.code(403).send({error:'Asignación no disponible'})
      } catch(error) {
        const code=typeof error==='object'&&error&&'code'in error?error.code:null
        if(code==='23505') return reply.code(409).send({error:'La asignación ya existe'})
        if(['22023','23514','23503','22P02','P0001'].includes(String(code))) return reply.code(422).send({error:'Revisa estado, fechas y territorio de la asignación.'})
        throw error
      }
    })
    if(field.territorialCatalog) app.get('/api/v1/geo/catalog/:resource',async(request,reply)=>{
      const token=request.cookies[cookieName]
      if(!validToken(token)) return reply.code(401).send({error:'Sesión no válida'})
      const digest=hashToken(token),actor=await options.auth.session(digest)
      if(!actor) return reply.code(401).send({error:'Sesión no válida'})
      const resource=z.object({resource:z.enum(['activities','families','form_responses','professional_assignments','map_layers','spatial_features','jurisdictions'])}).strict().safeParse(request.params)
      const page=pagination.extend({countryProfileId:z.string().min(1).max(200).optional()}).strict().safeParse(request.query)
      if(!resource.success||!page.success||(resource.data.resource==='jurisdictions')!==Boolean(page.data.countryProfileId)) return reply.code(400).send({error:'Consulta territorial no válida'})
      if(resource.data.resource==='form_responses'&&actor.role!=='admin') return reply.code(403).send({error:'Acceso denegado'})
      const items=await field.territorialCatalog!(digest,resource.data.resource,page.data.limit,page.data.offset,page.data.countryProfileId??null)
      return items===null?reply.code(403).send({error:'Acceso denegado'}):{items,limit:page.data.limit,offset:page.data.offset}
    })
    if(field.provisionOrganization) app.post('/api/v1/management/entities',{bodyLimit:6500000,config:{rateLimit:{max:5,timeWindow:'1 minute'}}},async(request,reply)=>{
      const token=request.cookies[cookieName]
      if(!validToken(token)) return reply.code(401).send({error:'Sesión no válida'})
      const digest=hashToken(token),actor=await options.auth.session(digest)
      if(!actor) return reply.code(401).send({error:'Sesión no válida'})
      if(actor.role!=='admin'||actor.entityId!==null) return reply.code(403).send({error:'Acceso denegado'})
      const input=provisionInput.safeParse(request.body)
      if(!input.success) return reply.code(422).send({error:'Datos de organización o equipo no válidos'})
      try {
        const result=await field.provisionOrganization!(digest,input.data)
        return result?reply.code(201).send(result):reply.code(403).send({error:'Acceso denegado'})
      } catch(error) {
        const code=typeof error==='object'&&error&&'code'in error?error.code:null
        if(code==='23505') return reply.code(409).send({error:'La organización o cuenta ya existe'})
        if(['22023','23514','23503','22P02','P0001'].includes(String(code))) return reply.code(422).send({error:'No se pudo crear la organización. Revisa datos y catálogo territorial.'})
        throw error
      }
    })
    if(field.createTeamAccount) app.post('/api/v1/management/team',{config:{rateLimit:{max:10,timeWindow:'1 minute'}}},async(request,reply)=>{
      const token=request.cookies[cookieName]
      if(!validToken(token)) return reply.code(401).send({error:'Sesión no válida'})
      const digest=hashToken(token),actor=await options.auth.session(digest)
      if(!actor) return reply.code(401).send({error:'Sesión no válida'})
      if(!['admin','coordinator'].includes(actor.role)) return reply.code(403).send({error:'Acceso denegado'})
      const input=teamAccountInput.safeParse(request.body)
      if(!input.success) return reply.code(422).send({error:'Datos de usuario no válidos'})
      if(actor.role==='coordinator'&&(actor.entityId!==input.data.entityId||input.data.role==='coordinator')) return reply.code(403).send({error:'Acceso denegado'})
      try {
        const result=await field.createTeamAccount!(digest,input.data)
        return result?reply.code(201).send(result):reply.code(403).send({error:'Acceso denegado'})
      } catch(error) {
        const code=typeof error==='object'&&error&&'code'in error?error.code:null
        if(code==='23505') return reply.code(409).send({error:'La cuenta ya existe'})
        if(['22023','23514','23503','22P02','P0001'].includes(String(code))) return reply.code(422).send({error:'No se pudo crear la cuenta. Revisa los datos.'})
        throw error
      }
    })
    if(field.managementCatalog) app.get('/api/v1/management/catalog/:resource',async(request,reply)=>{
      const token=request.cookies[cookieName]
      if(!validToken(token)) return reply.code(401).send({error:'Sesión no válida'})
      const digest=hashToken(token)
      const profile=await options.auth.session(digest)
      if(!profile) return reply.code(401).send({error:'Sesión no válida'})
      const resource=z.object({resource:z.enum(['country_profiles','entities','user_profiles','forms','entity_municipalities','professional_assignments','form_assignments','form_versions','form_change_requests','form_editorial_events'])}).strict().safeParse(request.params)
      const page=pagination.safeParse(request.query)
      if(!resource.success||!page.success) return reply.code(400).send({error:'Consulta de catálogo no válida'})
      const allowed=resource.data.resource==='country_profiles'||(profile.role==='admin'&&profile.entityId===null)||(profile.role==='coordinator'&&!!profile.entityId&&['form_versions','form_change_requests','form_editorial_events'].includes(resource.data.resource))||(profile.role==='support'&&!!profile.entityId&&resource.data.resource==='form_versions')
      if(!allowed) return reply.code(403).send({error:'Acceso denegado'})
      const items=await field.managementCatalog!(digest,resource.data.resource,page.data.limit,page.data.offset)
      return items===null?reply.code(403).send({error:'Acceso denegado'}):{items,limit:page.data.limit,offset:page.data.offset}
    })
    if(field.formEditorial) app.post('/api/v1/management/forms/editorial',{bodyLimit:512*1024,config:{rateLimit:{max:30,timeWindow:'1 minute'}}},async(request,reply)=>{
      const token=request.cookies[cookieName]
      if(!validToken(token)) return reply.code(401).send({error:'Sesión no válida'})
      const digest=hashToken(token)
      const actor=await options.auth.session(digest)
      if(!actor) return reply.code(401).send({error:'Sesión no válida'})
      if(!['admin','coordinator'].includes(actor.role)) return reply.code(403).send({error:'Acceso denegado'})
      const id=z.string().min(1).max(200)
      const comment=z.string().trim().max(2000).nullish()
      const input=z.discriminatedUnion('action',[
        z.object({action:z.literal('save'),formId:id.nullish(),entityId:id,title:z.string().trim().min(3).max(180),description:z.string().max(4000).nullish(),type:z.enum(['ex_ante','encounter_1','encounter_2','encounter_3','ex_post']),definition:z.string().min(2).max(400000),changeId:id.nullish(),expectedRevision:z.number().int().min(0).max(100000).nullish()}).strict(),
        z.object({action:z.literal('transition'),changeId:id,status:z.enum(['in_review','changes_requested','approved','published','withdrawn']),comment}).strict(),
        z.object({action:z.literal('retire'),formId:id,comment:z.string().trim().min(5).max(2000)}).strict(),
      ]).safeParse(request.body)
      if(!input.success) return reply.code(422).send({error:'Formulario o transición no válida'})
      if(input.data.action==='save'&&actor.role==='coordinator'&&input.data.entityId!==actor.entityId) return reply.code(403).send({error:'Acceso denegado'})
      try {
        const result=await field.formEditorial!(digest,input.data)
        return result??reply.code(403).send({error:'Acceso denegado'})
      } catch(error) {
        const code=typeof error==='object'&&error&&'code'in error?error.code:null
        const status=code==='42501'?403:code==='P0002'?404:code==='40001'||code==='55000'||code==='23505'?409:code==='22023'||code==='22P02'||code==='23503'||code==='23514'?422:500
        if(status===500) throw error
        return reply.code(status).send({error:'No se pudo guardar el cambio editorial. Revisa el estado y los permisos.'})
      }
    })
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
    if(field.profile) app.get('/api/v1/auth/profile',async(request,reply)=>{
      const token=request.cookies[cookieName]
      if(!validToken(token)) return reply.code(401).send({error:'Sesión no válida'})
      const profile=await field.profile!(hashToken(token))
      return profile?{profile}:reply.code(401).send({error:'Sesión no válida'})
    })
    if(field.package) app.get('/api/v1/field/package',async(request,reply)=>{
      const token=request.cookies[cookieName]
      if(!validToken(token)) return reply.code(401).send({error:'Sesión no válida'})
      const digest=hashToken(token)
      const account=await options.auth.session(digest)
      if(!account) return reply.code(401).send({error:'Sesión no válida'})
      if(!account.entityId||!['professional','coordinator','support'].includes(account.role)) return reply.code(403).send({error:'Acceso denegado'})
      const result=await field.package!(digest)
      return result??reply.code(403).send({error:'Paquete no disponible'})
    })
    if(field.capture) app.post('/api/v1/field/captures',{bodyLimit:36*1024*1024,config:{rateLimit:{max:30,timeWindow:'1 minute'}}},async(request,reply)=>{
      const token=request.cookies[cookieName]
      if(!validToken(token)) return reply.code(401).send({error:'Sesión no válida'})
      const digest=hashToken(token)
      const account=await options.auth.session(digest)
      if(!account) return reply.code(401).send({error:'Sesión no válida'})
      if(account.role!=='professional'||!account.entityId) return reply.code(403).send({error:'Acceso denegado'})
      const payload=captureSchema.safeParse(request.body)
      if(!payload.success) return reply.code(422).send({error:'Captura o evidencia no válida; conserva la copia local'})
      if(account.id!==payload.data.professionalId||account.entityId!==payload.data.entityId) return reply.code(403).send({error:'La captura pertenece a otra cuenta'})
      const result=await field.capture!(digest,payload.data)
      if('error' in result) {
        const status=result.error==='forbidden'||result.error==='assignment'?403:result.error==='conflict'?409:422
        return reply.code(status).send({error:'No se confirmó la captura; conserva la copia local',code:result.error})
      }
      return reply.code(result.duplicate?200:201).send(result)
    })
    if(field.responses) app.get('/api/v1/field/responses',async(request,reply)=>{
      const token=request.cookies[cookieName]
      if(!validToken(token)) return reply.code(401).send({error:'Sesión no válida'})
      const digest=hashToken(token)
      const account=await options.auth.session(digest)
      if(!account) return reply.code(401).send({error:'Sesión no válida'})
      if(!account.entityId||!['professional','coordinator','support'].includes(account.role)) return reply.code(403).send({error:'Acceso denegado'})
      const params=pagination.safeParse(request.query)
      if(!params.success) return reply.code(400).send({error:'Paginación no válida'})
      const items=await field.responses!(digest,params.data.limit,params.data.offset)
      return {items,limit:params.data.limit,offset:params.data.offset}
    })
    if(field.overview) app.get('/api/v1/field/overview',async(request,reply)=>{
      const token=request.cookies[cookieName]
      if(!validToken(token)) return reply.code(401).send({error:'Sesión no válida'})
      const digest=hashToken(token)
      const profile=await options.auth.session(digest)
      if(!profile) return reply.code(401).send({error:'Sesión no válida'})
      if(!profile.entityId||!['coordinator','support'].includes(profile.role)) return reply.code(403).send({error:'Acceso denegado'})
      return (await field.overview!(digest))??reply.code(403).send({error:'Acceso denegado'})
    })
    if(field.review) app.post('/api/v1/field/reviews',async(request,reply)=>{
      const token=request.cookies[cookieName]
      if(!validToken(token)) return reply.code(401).send({error:'Sesión no válida'})
      const digest=hashToken(token)
      const profile=await options.auth.session(digest)
      if(!profile) return reply.code(401).send({error:'Sesión no válida'})
      if(!profile.entityId||!['coordinator','support'].includes(profile.role)) return reply.code(403).send({error:'Acceso denegado'})
      const input=z.object({responseId:z.string().min(1).max(200),status:z.enum(['reviewed','approved','rejected']),notes:z.string().trim().max(2000).nullable()}).strict().safeParse(request.body)
      if(!input.success||input.data.status==='rejected'&&!input.data.notes) return reply.code(422).send({error:'Revisión no válida'})
      const document=await field.review!(digest,input.data.responseId,input.data.status,input.data.notes)
      return document?{document}:reply.code(404).send({error:'Respuesta no disponible'})
    })
    if(field.evidence) app.post('/api/v1/field/evidence', {config:{rateLimit:{max:30,timeWindow:'1 minute'}}},async(request,reply)=>{
      const token=request.cookies[cookieName]
      if(!validToken(token)) return reply.code(401).send({error:'Sesión no válida'})
      const digest=hashToken(token)
      const profile=await options.auth.session(digest)
      if(!profile) return reply.code(401).send({error:'Sesión no válida'})
      const input=z.object({bucket:z.enum(['field-photos','field-audio','signatures','exports']),path:z.string().min(1).max(1500)}).strict().safeParse(request.body)
      if(!input.success) return reply.code(422).send({error:'Evidencia no válida'})
      return (await field.evidence!(digest,input.data.bucket,input.data.path))??reply.code(404).send({error:'Evidencia no disponible'})
    })
  }
  return app
}
