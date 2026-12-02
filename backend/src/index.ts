import { Pool } from 'pg'
import { createApp } from './app.js'
import { postgresAuth } from './auth.js'
import { readConfig } from './config.js'
import { readMfaKey } from './mfa.js'
import { postgresField } from './field.js'
import { createNativeAi } from './ai.js'

async function main() {
  const config = readConfig()
  const pool = new Pool({ connectionString: config.DATABASE_URL, max: 10, connectionTimeoutMillis: 5000, statement_timeout: 10000, application_name: 'control-g-native-api' })
  const mfaKey=process.env.MFA_ENCRYPTION_KEY_FILE?readMfaKey(process.env.MFA_ENCRYPTION_KEY_FILE):undefined
  const app = await createApp({auth:postgresAuth(pool,mfaKey),field:postgresField(pool),ai:await createNativeAi(pool),origin:config.APP_ORIGIN,production:config.NODE_ENV==='production'})
  app.addHook('onClose', async () => pool.end())
  pool.on('error', () => console.error(JSON.stringify({ event: 'database_pool_error' })))
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void app.close().catch(() => { process.exitCode = 1 }) })
  await app.listen({ host: '0.0.0.0', port: config.PORT })
  console.log(JSON.stringify({ event: 'listening', port: config.PORT }))
}
main().catch(() => { console.error('No se pudo iniciar el backend. Revisa la configuración.'); process.exitCode = 1 })
