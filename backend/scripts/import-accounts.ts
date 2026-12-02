import { Pool, type PoolClient } from 'pg'

type SourceAccount = { id: string; email: string; password_hash: string; email_confirmed_at: string | null; disabled: boolean; banned_until: string | null; mfa_required: boolean; created_at: string }

// No running sessions or recovery tokens are copied. They must be reissued by
// the new service. Verified MFA flags are copied and deny password-only login.
async function run() {
  const sourceUrl = process.env.SOURCE_DATABASE_URL
  const targetUrl = process.env.TARGET_DATABASE_URL
  if (!sourceUrl || !targetUrl || sourceUrl === targetUrl) throw new Error('Se necesitan conexiones distintas')
  if (process.argv[2] !== '--confirm=IMPORT_INTO_EMPTY_CONTROL_G_TARGET') throw new Error('Confirmación de destino requerida')
  const source = new Pool({ connectionString: sourceUrl, max: 1, statement_timeout: 60000, connectionTimeoutMillis: 5000 })
  const target = new Pool({ connectionString: targetUrl, max: 1, statement_timeout: 60000, connectionTimeoutMillis: 5000 })
  let from: PoolClient | undefined
  let to: PoolClient | undefined
  try {
    from = await source.connect()
    to = await target.connect()
    await from.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    await to.query('BEGIN')
    await Promise.all([from.query("SET LOCAL TIME ZONE 'UTC'"),to.query("SET LOCAL TIME ZONE 'UTC'")])
    // Source uses the auth schema; destination must have our new schema and
    // no legacy auth.users table, avoiding accidental imports into production.
    const check = await to.query<{ allowed: boolean }>(`SELECT current_database() ~ '^control_g(_migration_[a-z0-9_]+)?$' AND to_regclass('auth.users') IS NULL AND to_regclass('control_auth.accounts') IS NOT NULL AS allowed`)
    if (!check.rows[0]?.allowed) throw new Error('Destino no es una base nueva de Control G')
    await to.query('LOCK TABLE control_auth.accounts IN ACCESS EXCLUSIVE MODE')
    const gate = await to.query<{ allowed: boolean }>('SELECT NOT (data_verified OR files_verified OR authorization_verified OR client_compatibility_verified) AND NOT EXISTS(SELECT 1 FROM control_auth.accounts) AS allowed FROM control_auth.migration_gate WHERE singleton')
    if (!gate.rows[0]?.allowed) throw new Error('Destino no está vacío o ya fue validado')
    const result = await from.query<SourceAccount>(`SELECT u.id, lower(btrim(u.email)) AS email, u.encrypted_password AS password_hash, u.email_confirmed_at::text, (u.deleted_at IS NOT NULL) AS disabled, u.banned_until::text, EXISTS(SELECT 1 FROM auth.mfa_factors m WHERE m.user_id=u.id AND m.status='verified') AS mfa_required, u.created_at::text FROM auth.users u ORDER BY u.id`)
    for (const account of result.rows) {
      if (!account.email || !account.password_hash || !/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(account.password_hash)) throw new Error('Cuenta no compatible: importar mediante un procedimiento revisado, no descartar')
      await to.query('INSERT INTO control_auth.accounts(id,email,password_hash,email_confirmed_at,disabled,banned_until,mfa_required,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [account.id, account.email, account.password_hash, account.email_confirmed_at, account.disabled, account.banned_until, account.mfa_required, account.created_at])
    }
    const imported = await to.query<SourceAccount>('SELECT id,email,password_hash,email_confirmed_at::text,disabled,banned_until::text,mfa_required,created_at::text FROM control_auth.accounts ORDER BY id')
    if (JSON.stringify(imported.rows) !== JSON.stringify(result.rows)) throw new Error('Las cuentas importadas no coinciden')
    await from.query('COMMIT')
    await to.query('COMMIT')
    console.log(JSON.stringify({ importedAccounts: result.rowCount, mfaProtected: result.rows.filter(row => row.mfa_required).length, status: 'accounts_only_not_cutover_ready' }))
  } finally {
    for (const db of [from,to]) if (db) { await db.query('ROLLBACK').catch(() => {}); db.release() }
    await Promise.all([source.end(),target.end()])
  }
}
run().catch(() => { console.error('Importación no completada. No se autoriza el cambio de producción.'); process.exitCode = 1 })
