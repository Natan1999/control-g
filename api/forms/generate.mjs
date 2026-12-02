import { createClient } from '@supabase/supabase-js'
import { AI_PROVIDERS, aiRequestSchema } from '../../shared/ai-form.mjs'
import { ERROR_MESSAGES, error, providerKey, createAiLimiter, generateAiForm } from '../../shared/ai-provider-engine.mjs'
export { createAiLimiter, generateAiForm } from '../../shared/ai-provider-engine.mjs'

const ORIGINS = new Set(['https://www.controlg.co', 'https://controlg.co', 'https://localhost', 'http://localhost', 'capacitor://localhost', 'http://127.0.0.1:5173', 'http://localhost:5173'])
function reply(res, status, payload) { res.statusCode = status; res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.end(JSON.stringify(payload)) }

async function authenticate(req, env) {
  const token = String(req.headers.authorization || '').match(/^Bearer ([A-Za-z0-9._-]+)$/)?.[1]
  if (!token) throw error('AUTH_REQUIRED', 401)
  const key = env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY
  const url = env.SUPABASE_URL || env.VITE_SUPABASE_URL
  if (!url || !key) throw error('SERVER_NOT_CONFIGURED', 503)
  // One shared deadline for auth, profile, entity and quota leaves room for the
  // 45-second provider call within the function's 60-second execution window.
  const backendDeadline = AbortSignal.timeout(12_000)
  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: { Authorization: `Bearer ${token}` },
      fetch: (resource, options) => fetch(resource, { ...options, signal: backendDeadline }),
    },
  })
  const { data, error: authError } = await client.auth.getUser(token)
  if (authError || !data.user) throw error('AUTH_INVALID', 401)
  const profileResult = await client.from('user_profiles').select('user_id,entity_id,role,status').eq('user_id', data.user.id).single()
  const profile = profileResult.data
  if (profileResult.error || profile?.status !== 'active' || !['admin', 'coordinator'].includes(profile.role)) throw error('FORBIDDEN', 403)
  return { client, profile }
}

export function createFormAiHandler({ env = process.env, authenticateRequest = authenticate, generate = generateAiForm, reserve = createAiLimiter() } = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Vary', 'Origin')
    const origin = req.headers.origin
    if (origin && !ORIGINS.has(origin)) return reply(res, 403, { ok: false, code: 'FORBIDDEN', message: ERROR_MESSAGES.FORBIDDEN })
    if (origin) res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type')
    if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end() }
    if (!['GET', 'POST'].includes(req.method)) return reply(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED' })
    let release
    try {
      const { profile, client } = await authenticateRequest(req, env)
      if (req.method === 'GET') return reply(res, 200, { ok: true, providers: AI_PROVIDERS.filter(provider => Boolean(providerKey(provider, env))) })
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw error('INPUT_INVALID', 415)
      const raw = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {})
      if (Buffer.byteLength(raw) > 60_000 || Number(req.headers['content-length']) > 60_000) throw error('INPUT_INVALID', 413)
      let parsed
      try { parsed = aiRequestSchema.safeParse(JSON.parse(raw)) } catch { throw error('INPUT_INVALID', 400) }
      if (!parsed.success) throw error('INPUT_INVALID', 400)
      const request = parsed.data
      if (profile.role !== 'admin' && profile.entity_id !== request.entityId) throw error('ENTITY_FORBIDDEN', 403)
      const entityResult = await client.from('entities').select('id,status').eq('id', request.entityId).single()
      if (entityResult.error || entityResult.data?.status !== 'active') throw error('ENTITY_FORBIDDEN', 403)
      if (!providerKey(request.provider, env)) throw error('PROVIDER_NOT_CONFIGURED', 503)
      release = reserve(profile.user_id)
      const quota = await client.rpc('consume_ai_form_quota', { p_entity_id: request.entityId })
      if (quota.error || quota.data?.allowed !== true) {
        if (quota.error?.message?.includes('AI_RATE_LIMITED')) throw error('RATE_LIMITED', 429)
        if (quota.error?.message?.includes('AI_ENTITY_FORBIDDEN')) throw error('ENTITY_FORBIDDEN', 403)
        throw error('QUOTA_NOT_CONFIGURED', 503)
      }
      const result = await generate(request, { env })
      return reply(res, 200, { ok: true, ...result })
    } catch (caught) {
      const code = ERROR_MESSAGES[caught?.code] ? caught.code : 'AI_UNAVAILABLE'
      if (caught?.status === 429) res.setHeader('Retry-After', '60')
      return reply(res, caught?.status || 502, { ok: false, code, message: ERROR_MESSAGES[code] })
    } finally { release?.() }
  }
}

export default createFormAiHandler()
