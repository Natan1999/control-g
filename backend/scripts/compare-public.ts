import { createHash } from 'node:crypto'
import { Pool, type PoolClient } from 'pg'

type Table = { name: string; quoted: string }
async function inventory(db: PoolClient) {
  const result = await db.query<Table>(`SELECT table_name AS name, format('%I.%I', table_schema, table_name) AS quoted FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name`)
  const tables = new Map<string, { count: number; fingerprint: string }>()
  for (const table of result.rows) {
    // PostgreSQL computes row fingerprints; only digests cross the private
    // database connection. Ordering retains duplicates, so the final hash
    // is independent of physical row order. No row or digest is logged.
    const rows = await db.query<{ digest: Buffer }>(`SELECT sha256(convert_to(to_jsonb(t)::text,'UTF8')) AS digest FROM ${table.quoted} t ORDER BY digest`)
    const hash = createHash('sha256')
    for (const row of rows.rows) hash.update(row.digest)
    tables.set(table.name, { count: rows.rows.length, fingerprint: hash.digest('hex') })
  }
  return tables
}

async function run() {
  const sourceUrl = process.env.SOURCE_DATABASE_URL
  const targetUrl = process.env.TARGET_DATABASE_URL
  if (!sourceUrl || !targetUrl || sourceUrl === targetUrl) throw new Error('Se requieren dos conexiones distintas')
  const source = new Pool({ connectionString: sourceUrl, max: 1, connectionTimeoutMillis: 5000, statement_timeout: 120000 })
  const target = new Pool({ connectionString: targetUrl, max: 1, connectionTimeoutMillis: 5000, statement_timeout: 120000 })
  let a: PoolClient | undefined
  let b: PoolClient | undefined
  try {
    a = await source.connect(); b = await target.connect()
    await Promise.all([a.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'),b.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')])
    const [from, to] = await Promise.all([inventory(a),inventory(b)])
    if (from.size === 0) throw new Error('No se encontraron tablas de origen')
    const report = [...new Set([...from.keys(),...to.keys()])].sort().map(table => ({
      table,
      source: from.get(table)?.count ?? null,
      target: to.get(table)?.count ?? null,
      matches: from.has(table) && to.has(table) && from.get(table)?.fingerprint === to.get(table)?.fingerprint && from.get(table)?.count === to.get(table)?.count,
    }))
    const matches = report.every(row => row.matches)
    console.log(JSON.stringify({ capturedAt: new Date().toISOString(), matches, report }, null, 2))
    await Promise.all([a.query('COMMIT'),b.query('COMMIT')])
    if (!matches) process.exitCode = 1
  } finally {
    for (const db of [a,b]) if (db) { await db.query('ROLLBACK').catch(() => {}); db.release() }
    await Promise.all([source.end(),target.end()])
  }
}
run().catch(() => { console.error('No se completó la comparación de tablas. No se autoriza la retirada del origen.'); process.exitCode = 1 })
