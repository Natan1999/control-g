import { Pool } from 'pg'
import { encryptFactor, readMfaKey } from '../src/mfa.js'

// Run exclusively against the private, restored database as its migration
// owner. Never return or log a secret, ciphertext, or key.
async function run() {
  const url=process.env.DATABASE_URL, keyFile=process.env.MFA_ENCRYPTION_KEY_FILE
  if(!url||!keyFile||process.argv[2]!=='--confirm=RESTORED_CONTROL_G_MFA') throw new Error('Missing migration configuration')
  const key=readMfaKey(keyFile)
  const pool=new Pool({connectionString:url,max:1,connectionTimeoutMillis:5000,statement_timeout:30000})
  const db=await pool.connect()
  try {
    await db.query('BEGIN')
    const guard=await db.query<{allowed:boolean}>(`SELECT current_database() ~ '^control_g(_rehearsal_[0-9]+)?$' AND NOT EXISTS(SELECT 1 FROM control_auth.totp_factors) AND NOT EXISTS(SELECT 1 FROM control_auth.migration_gate WHERE authorization_verified OR client_compatibility_verified) AS allowed`)
    if(!guard.rows[0]?.allowed) throw new Error('Unsafe destination')
    await db.query('LOCK TABLE control_auth.totp_factors IN ACCESS EXCLUSIVE MODE')
    const source=await db.query<{id:string;user_id:string;factor_type:string;secret:string}>(`SELECT id,user_id,factor_type::text,secret FROM auth.mfa_factors WHERE status='verified' ORDER BY id`)
    for(const factor of source.rows) {
      if(factor.factor_type!=='totp'||!(/^[A-Z2-7]+=*$/).test(factor.secret)) throw new Error('Unsupported factor: preserve and review')
      const encrypted=encryptFactor(factor.secret,factor.id,factor.user_id,key)
      await db.query('INSERT INTO control_auth.totp_factors(factor_id,account_id,ciphertext,nonce,tag) VALUES ($1,$2,$3,$4,$5)',[factor.id,factor.user_id,encrypted.ciphertext,encrypted.nonce,encrypted.tag])
    }
    const count=await db.query<{count:string}>('SELECT count(*)::text AS count FROM control_auth.totp_factors')
    if(Number(count.rows[0]?.count)!==source.rowCount) throw new Error('MFA factor count differs')
    await db.query('COMMIT')
    console.log(JSON.stringify({encryptedFactors:source.rowCount,status:'mfa_imported'}))
  } finally {
    key.fill(0)
    await db.query('ROLLBACK').catch(()=>{})
    db.release(); await pool.end()
  }
}
run().catch(()=>{console.error('No se completó la importación MFA. El corte sigue bloqueado.');process.exitCode=1})
