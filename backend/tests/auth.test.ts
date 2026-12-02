import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hash } from 'bcryptjs'
import { createApp } from '../src/app.js'
import { hashToken, type AuthRepository, type LoginAccount, type Profile } from '../src/auth.js'

const origin = 'https://controlg.example.test'
const password = 'Synthetic-Password-2026!'
const sample: Profile = { id: 'd43fa23a-f94b-4202-bc45-6f22c537ac09', email: 'field@example.test', fullName: 'Synthetic Field', role: 'professional', entityId: 'entity-fixture' }
const cookieHeader = (cookie: string | string[] | undefined) => (Array.isArray(cookie) ? cookie[0] : cookie)?.split(';')[0] ?? ''

async function fixture(config: { mfa?: boolean; ready?: boolean; production?: boolean; validMfa?: boolean } = {}) {
  const account: LoginAccount = { ...sample, passwordHash: await hash(password, 4), mfaRequired: Boolean(config.mfa) }
  const sessions = new Map<string, { expiresAt: Date; accountId: string }>()
  const auth: AuthRepository = {
    account: async email => email === account.email ? account : null,
    verifyMfa: async (accountId,code) => Boolean(config.validMfa&&accountId===sample.id&&code==='123456'),
    createSession: async (accountId, digest, expiresAt) => { sessions.set(digest.toString('hex'), { accountId, expiresAt }) },
    session: async digest => { const saved = sessions.get(digest.toString('hex')); return saved && saved.expiresAt > new Date() && saved.accountId === sample.id ? sample : null },
    revokeSession: async digest => { sessions.delete(digest.toString('hex')) },
    ready: async () => config.ready ?? true,
    changePassword:async(digest,oldHash,newHash)=>{
      if(!sessions.has(digest.toString('hex'))||account.passwordHash!==oldHash) return false
      account.passwordHash=newHash
      return true
    },
  }
  const app = await createApp({auth,field:{assignedForms:async()=>[{id:'assigned-fixture'}]},origin,production:config.production??true})
  return { app, sessions }
}

test('session cookie is secure, only its hash is persisted, and logout revokes it', async t => {
  const { app, sessions } = await fixture()
  t.after(() => app.close())
  const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { origin }, payload: { email: sample.email, password } })
  assert.equal(login.statusCode, 200)
  assert.deepEqual(login.json(), { user: sample })
  const header = String(login.headers['set-cookie'])
  for (const flag of ['__Host-cg_session=', 'HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) assert.ok(header.includes(flag))
  const sessionCookie = cookieHeader(login.headers['set-cookie'])
  const raw = sessionCookie.split('=')[1]!
  assert.ok(sessions.has(hashToken(raw).toString('hex')))
  assert.ok(!sessions.has(raw))
  const session = await app.inject({ method: 'GET', url: '/api/v1/auth/session', headers: { cookie: sessionCookie } })
  assert.equal(session.statusCode, 200)
  assert.deepEqual(session.json(), { user: sample })
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { origin, cookie: sessionCookie } })).statusCode, 204)
  assert.equal((await app.inject({ method: 'GET', url: '/api/v1/auth/session', headers: { cookie: sessionCookie } })).statusCode, 401)
})

test('invalid credentials return a generic response', async t => {
  const { app } = await fixture()
  t.after(() => app.close())
  const first = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { origin }, payload: { email: sample.email, password: 'WrongPassword' } })
  const second = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { origin }, payload: { email: 'unknown@example.test', password: 'WrongPassword' } })
  assert.equal(first.statusCode, 401)
  assert.equal(second.statusCode, 401)
  assert.deepEqual(first.json(), second.json())
})

test('password change requires a session, current credentials, and a new strong password',async t=>{
  const {app}=await fixture()
  t.after(()=>app.close())
  const login=await app.inject({method:'POST',url:'/api/v1/auth/login',headers:{origin},payload:{email:sample.email,password}})
  const cookie=cookieHeader(login.headers['set-cookie'])
  const change=(currentPassword:string,newPassword:string)=>app.inject({method:'POST',url:'/api/v1/auth/password',headers:{origin,cookie},payload:{currentPassword,newPassword}})
  assert.equal((await change('Wrong password','Synthetic-new-password!2026')).statusCode,401)
  assert.equal((await change(password,'short')).statusCode,422)
  assert.equal((await change(password,'Synthetic-new-password!2026')).statusCode,204)
  assert.equal((await app.inject({method:'POST',url:'/api/v1/auth/login',headers:{origin},payload:{email:sample.email,password}})).statusCode,401)
  assert.equal((await app.inject({method:'POST',url:'/api/v1/auth/login',headers:{origin},payload:{email:sample.email,password:'Synthetic-new-password!2026'}})).statusCode,200)
})

test('MFA-protected account cannot obtain a password-only session', async t => {
  const { app, sessions } = await fixture({ mfa: true })
  t.after(() => app.close())
  const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { origin }, payload: { email: sample.email, password } })
  assert.equal(login.statusCode, 403)
  assert.equal(login.json().code, 'MFA_REQUIRED')
  assert.equal(sessions.size, 0)
  assert.equal(login.headers['set-cookie'], undefined)
})

test('verified MFA allows a new session, while an invalid code is rejected',async t=>{
  const {app,sessions}=await fixture({mfa:true,validMfa:true})
  t.after(()=>app.close())
  const login=(code:string)=>app.inject({method:'POST',url:'/api/v1/auth/login',headers:{origin},payload:{email:sample.email,password,code}})
  assert.equal((await login('111111')).statusCode,401)
  assert.equal(sessions.size,0)
  assert.equal((await login('123456')).statusCode,200)
  assert.equal(sessions.size,1)
})

test('field forms uses a session and rejects caller-supplied entity filters',async t=>{
  const {app}=await fixture()
  t.after(()=>app.close())
  assert.equal((await app.inject({method:'GET',url:'/api/v1/field/forms'})).statusCode,401)
  const login=await app.inject({method:'POST',url:'/api/v1/auth/login',headers:{origin},payload:{email:sample.email,password}})
  const cookie=cookieHeader(login.headers['set-cookie'])
  const forms=await app.inject({method:'GET',url:'/api/v1/field/forms',headers:{cookie}})
  assert.equal(forms.statusCode,200)
  assert.deepEqual(forms.json().items,[{id:'assigned-fixture'}])
  assert.equal((await app.inject({method:'GET',url:'/api/v1/field/forms?entity_id=other',headers:{cookie}})).statusCode,400)
})

test('rejects unexpected origin and unknown fields', async t => {
  const { app } = await fixture()
  t.after(() => app.close())
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: sample.email, password } })).statusCode, 403)
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { origin }, payload: { email: sample.email, password, role: 'admin' } })).statusCode, 400)
})

test('production traffic is blocked until all migration gates are verified', async t => {
  const { app, sessions } = await fixture({ ready: false })
  t.after(() => app.close())
  assert.equal((await app.inject({ method: 'GET', url: '/api/v1/health/live' })).statusCode, 200)
  assert.equal((await app.inject({ method: 'GET', url: '/api/v1/health/ready' })).statusCode, 503)
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { origin }, payload: { email: sample.email, password } })).statusCode, 503)
  assert.equal(sessions.size, 0)
})

test('login is rate limited even with valid request syntax', async t => {
  const { app } = await fixture()
  t.after(() => app.close())
  for (let attempt = 0; attempt < 8; attempt++) {
    const rejected = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { origin }, payload: { email: sample.email, password: 'WrongPassword' } })
    assert.equal(rejected.statusCode, 401)
  }
  const limited = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { origin }, payload: { email: sample.email, password } })
  assert.equal(limited.statusCode, 429)
})
