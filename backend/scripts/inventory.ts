import { Pool } from 'pg'

// Read-only inventory: no credential hashes, private rows, or storage paths
// are printed. Run through a private DB connection, not a public SQL endpoint.
async function run() {
  const url = process.env.SOURCE_DATABASE_URL
  if (!url || !['postgres:', 'postgresql:'].includes(new URL(url).protocol)) throw new Error('SOURCE_DATABASE_URL requerida')
  const pool = new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 5000, statement_timeout: 60000 })
  const db = await pool.connect()
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const tables = await db.query<{ schema: string; name: string; quoted: string }>(`SELECT table_schema AS schema, table_name AS name, format('%I.%I',table_schema,table_name) AS quoted FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND (table_schema='public' OR (table_schema='auth' AND table_name IN ('users','identities','mfa_factors')) OR (table_schema='storage' AND table_name IN ('buckets','objects'))) ORDER BY table_schema,table_name`)
    const counts: Record<string,string> = {}
    for (const table of tables.rows) {
      const result = await db.query<{ count: string }>(`SELECT count(*)::text AS count FROM ${table.quoted}`)
      counts[`${table.schema}.${table.name}`] = result.rows[0]!.count
    }
    const versions = await db.query('SELECT extname AS name, extversion AS version FROM pg_extension ORDER BY extname')
    await db.query('COMMIT')
    console.log(JSON.stringify({ capturedAt: new Date().toISOString(), counts, extensions: versions.rows }, null, 2))
  } finally {
    await db.query('ROLLBACK').catch(() => {})
    db.release()
    await pool.end()
  }
}
run().catch(() => { console.error('Inventario no completado. Comprueba el acceso privado a PostgreSQL.'); process.exitCode = 1 })
