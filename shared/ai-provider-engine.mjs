import { randomUUID } from 'node:crypto'
import { isAiProvider, AI_FORM_JSON_SCHEMA, aiFormInstructions, normalizeAiDraft } from './ai-form.mjs'

export const ERROR_MESSAGES = {
  AUTH_REQUIRED: 'Inicia sesión para usar el asistente.', AUTH_INVALID: 'Tu sesión venció. Inicia sesión nuevamente.',
  FORBIDDEN: 'Solo coordinación y superadministración pueden crear instrumentos con IA.',
  ENTITY_FORBIDDEN: 'Selecciona una entidad activa para la que tengas permisos.',
  INPUT_INVALID: 'Revisa la descripción, el número de preguntas y la confirmación de privacidad.',
  PROVIDER_NOT_CONFIGURED: 'Este proveedor aún no está conectado en el servidor.',
  RATE_LIMITED: 'Alcanzaste el límite temporal del asistente. Inténtalo más tarde.',
  AI_BUSY: 'Ya hay una generación en curso. Espera a que termine.',
  AI_QUOTA: 'El proveedor no tiene cuota disponible. Revisa el proyecto y sus límites.',
  AI_UNAVAILABLE: 'El proveedor de IA no respondió. No se modificó tu formulario.',
  AI_OUTPUT_INVALID: 'La IA no devolvió un instrumento válido. Tu formulario original no se modificó.',
  SERVER_NOT_CONFIGURED: 'El servicio no está configurado en el servidor.',
  QUOTA_NOT_CONFIGURED: 'El control de consumo de IA todavía no está disponible. No se realizó ninguna llamada al proveedor.',
}
export function error(code, status) { return Object.assign(new Error(code), { code, status }) }

const PROVIDER_KEYS = { gemini: 'GEMINI_API_KEY', openai: 'OPENAI_API_KEY', openrouter: 'OPENROUTER_API_KEY' }
export function providerKey(provider, env) { return isAiProvider(provider) ? env[PROVIDER_KEYS[provider]] : undefined }
function upstreamError(status, failure, key) {
  const quota = status === 429 || status === 402
  return Object.assign(error(quota ? 'AI_QUOTA' : 'AI_UNAVAILABLE', quota ? 429 : 502), {
    upstreamStatus: status,
    upstreamCode: String(failure?.error?.status || failure?.error?.code || '').replace(/[^a-zA-Z0-9_]/g, '').slice(0, 100),
    upstreamMessage: String(failure?.error?.message || '').replaceAll(key, '[REDACTED]').slice(0, 600),
  })
}

// Burst/concurrency protection is best-effort per warm instance, not a hard
// distributed spending ceiling. Also configure limits in each provider project.
export function createAiLimiter({ now = Date.now } = {}) {
  const users = new Map()
  let active = 0
  return userId => {
    const time = now()
    for (const [key, value] of users) if (!value.active && value.day + 86_400_000 <= time) users.delete(key)
    if (users.size >= 5000 && !users.has(userId)) throw error('RATE_LIMITED', 429)
    let state = users.get(userId)
    if (!state || state.day + 86_400_000 <= time) state = { day: time, daily: 0, minute: time, recent: 0, active: false }
    if (state.active || active >= 3) throw error('AI_BUSY', 429)
    if (state.minute + 60_000 <= time) { state.minute = time; state.recent = 0 }
    if (state.daily >= 20 || state.recent >= 3) throw error('RATE_LIMITED', 429)
    state.daily++; state.recent++; state.active = true; users.set(userId, state); active++
    let released = false
    return () => { if (!released) { released = true; state.active = false; active-- } }
  }
}

export async function generateAiForm(request, { env = process.env, fetchImpl = fetch } = {}) {
  const provider = request.provider
  if (!isAiProvider(provider)) throw error('INPUT_INVALID', 400)
  const key = providerKey(provider, env)
  if (!key) throw error('PROVIDER_NOT_CONFIGURED', 503)
  const model = provider === 'openrouter' ? env.OPENROUTER_FORM_MODEL || 'openai/gpt-4.1-mini'
    : provider === 'openai' ? env.OPENAI_FORM_MODEL || 'gpt-4.1-mini' : env.GEMINI_FORM_MODEL || 'gemini-3.5-flash-lite'
  const validModel = provider === 'openrouter'
    ? model.length <= 160 && /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._:-]+$/.test(model)
    : /^[a-zA-Z0-9._-]{1,100}$/.test(model)
  if (!validModel) throw error('SERVER_NOT_CONFIGURED', 503)
  const input = `SOLICITUD DEL USUARIO:\n${request.prompt}\n${request.currentDraft ? `BORRADOR A REVISAR (solo definición, no respuestas):\n${request.currentDraft}` : ''}`
  const instructions = aiFormInstructions(request)
  // Fixed server endpoints: neither a browser request nor an environment value
  // can redirect a credential to a caller-supplied URL.
  const url = provider === 'openrouter' ? 'https://openrouter.ai/api/v1/chat/completions'
    : provider === 'openai' ? 'https://api.openai.com/v1/responses' : `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`
  const body = provider === 'openrouter' ? {
    model, stream: false, max_tokens: 10000,
    messages: [{ role: 'system', content: instructions }, { role: 'user', content: input }],
    response_format: { type: 'json_schema', json_schema: { name: 'control_g_form_draft', strict: true, schema: AI_FORM_JSON_SCHEMA } },
    provider: { require_parameters: true, data_collection: 'deny', allow_fallbacks: false },
  } : provider === 'openai' ? {
    model, store: false, instructions, input, max_output_tokens: 10000,
    text: { format: { type: 'json_schema', name: 'control_g_form_draft', strict: true, schema: AI_FORM_JSON_SCHEMA } },
  } : {
    systemInstruction: { parts: [{ text: instructions }] }, contents: [{ role: 'user', parts: [{ text: input }] }],
    generationConfig: { maxOutputTokens: 10000, responseMimeType: 'application/json', responseJsonSchema: AI_FORM_JSON_SCHEMA },
  }
  let response
  try {
    response = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(provider === 'gemini' ? { 'x-goog-api-key': key } : { Authorization: `Bearer ${key}` }), ...(provider === 'openrouter' ? { 'HTTP-Referer': 'https://www.controlg.co', 'X-OpenRouter-Title': 'Control G' } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(45_000), redirect: 'error' })
  } catch { throw error('AI_UNAVAILABLE', 502) }
  if (!response.ok) {
    const failure = await response.json().catch(() => null)
    throw upstreamError(response.status, failure, key)
  }
  const raw = await response.text()
  if (raw.length > 250_000) throw error('AI_OUTPUT_INVALID', 502)
  let payload
  try { payload = JSON.parse(raw) } catch { throw error('AI_OUTPUT_INVALID', 502) }
  // OpenRouter can report upstream failures in an otherwise HTTP 200 response.
  if (provider === 'openrouter' && payload?.error) throw upstreamError(Number(payload.error.code), payload, key)
  try {
    if (provider === 'openai' && payload.status !== 'completed') throw error('AI_OUTPUT_INVALID', 502)
    const choice = provider === 'openrouter' ? payload.choices?.[0] : undefined
    if (provider === 'openrouter' && (choice?.finish_reason !== 'stop' || choice.message?.refusal || choice.message?.tool_calls?.length)) throw error('AI_OUTPUT_INVALID', 502)
    const output = provider === 'openrouter' ? choice.message?.content : provider === 'openai'
      ? payload.output?.flatMap(item => item.type === 'message' ? item.content || [] : []).filter(item => item.type === 'output_text').map(item => item.text).join('')
      : payload.candidates?.[0]?.finishReason === 'STOP' ? payload.candidates[0].content?.parts?.filter(part => !part.thought).map(part => part.text || '').join('') : null
    if (typeof output !== 'string' || !output.trim()) throw error('AI_OUTPUT_INVALID', 502)
    const currencies = { CO:'COP', AR:'ARS', BO:'BOB', BR:'BRL', CL:'CLP', CR:'CRC', CU:'CUP', DO:'DOP', EC:'USD', SV:'USD', GT:'GTQ', HN:'HNL', MX:'MXN', NI:'NIO', PA:'PAB', PY:'PYG', PE:'PEN', PR:'USD', UY:'UYU', VE:'VES' }
    return { draft: normalizeAiDraft(JSON.parse(output), { id: randomUUID, countryCode: request.countryCode, currencyCode: currencies[request.countryCode] }), provider, model }
  } catch { throw error('AI_OUTPUT_INVALID', 502) }
}
