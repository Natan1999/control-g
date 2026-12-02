import { mkdir,readFile,writeFile,chmod,chown,stat } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { Pool } from 'pg'
import { encryptFactor,decryptFactor } from '../src/mfa.js'
import { verifyCaptureRehearsal } from './verify-capture-rehearsal.js'
import { importRestoredEvidence } from './import-restored-evidence.js'

const dbName='control_g_rehearsal_20261202'
const runtimeDir='/run/controlg-runtime'
const ownerFile='/run/controlg-owner/pg-owner'
const dbHost='postgres'

async function secretFile(name:string) {
  const path=`${runtimeDir}/${name}`
  try {
    await writeFile(path,randomBytes(32).toString('hex'),{flag:'wx',mode:0o600})
  } catch(error) {
    if(!(typeof error==='object'&&error!==null&&'code'in error&&error.code==='EEXIST')) throw error
  }
  const value=(await readFile(path,'utf8')).trim()
  if(!/^[a-f0-9]{64}$/.test(value)) throw new Error('Invalid existing secret')
  await chmod(path,0o600); await chown(path,1000,1000)
  return value
}

async function run() {
  // This bootstrap is intentionally bound to the already verified rehearsal.
  // It must not be repointed to the source service or the eventual production DB.
  const ownerPassword=(await readFile(ownerFile,'utf8')).trim()
  if(!/^[a-f0-9]{64}$/.test(ownerPassword)) throw new Error('Invalid owner configuration')
  await mkdir(runtimeDir,{recursive:true,mode:0o700})
  await chmod(runtimeDir,0o700); await chown(runtimeDir,1000,1000)
  const runtimePassword=await secretFile('pg-runtime')
  const mfaKey=Buffer.from(await secretFile('mfa-key'),'hex')
  const pool=new Pool({host:dbHost,port:5432,database:dbName,user:'control_g_owner',password:ownerPassword,max:1,connectionTimeoutMillis:5000,statement_timeout:60000})
  const db=await pool.connect()
  try {
    const guard=await db.query<{allowed:boolean;native:boolean}>(`SELECT current_database()=$1 AND to_regclass('auth.users') IS NOT NULL AND (SELECT count(*) FROM public.form_responses)>0 AS allowed,to_regclass('control_auth.migration_gate') IS NOT NULL AS native`,[dbName])
    if(!guard.rows[0]?.allowed) throw new Error('Unexpected rehearsal database')
    if(!guard.rows[0].native) {
      const migration=await readFile(new URL('../../migrations/002_restored_identity.sql',import.meta.url),'utf8')
      await db.query(migration)
    }
    const captureGuard=await db.query<{installed:boolean}>("SELECT to_regprocedure('control_auth.capture_response(bytea,jsonb)') IS NOT NULL AS installed")
    if(!captureGuard.rows[0]?.installed) {
      const captureMigration=await readFile(new URL('../../migrations/003_capture_outbox.sql',import.meta.url),'utf8')
      await db.query(captureMigration)
    }
    const reviewGuard=await db.query<{installed:boolean}>("SELECT to_regprocedure('control_auth.review_response(bytea,text,text,text)') IS NOT NULL AS installed")
    if(!reviewGuard.rows[0]?.installed) await db.query(await readFile(new URL('../../migrations/004_review_evidence.sql',import.meta.url),'utf8'))
    const legacyEvidenceGuard=await db.query<{installed:boolean}>("SELECT to_regclass('control_auth.legacy_evidence_bytes') IS NOT NULL AS installed")
    if(!legacyEvidenceGuard.rows[0]?.installed) await db.query(await readFile(new URL('../../migrations/005_legacy_evidence.sql',import.meta.url),'utf8'))
    const privilegeGuard=await db.query<{installed:boolean}>("SELECT to_regclass('control_auth.restored_privilege_lock') IS NOT NULL AS installed")
    if(!privilegeGuard.rows[0]?.installed) await db.query(await readFile(new URL('../../migrations/006_restrict_restored_privileges.sql',import.meta.url),'utf8'))
    const catalogGuard=await db.query<{installed:boolean}>("SELECT to_regprocedure('control_auth.management_catalog(bytea,text,integer,integer)') IS NOT NULL AS installed")
    if(!catalogGuard.rows[0]?.installed) await db.query(await readFile(new URL('../../migrations/007_management_catalog.sql',import.meta.url),'utf8'))
    const editorialGuard=await db.query<{installed:boolean}>("SELECT to_regprocedure('control_auth.form_editorial(bytea,jsonb)') IS NOT NULL AS installed")
    if(!editorialGuard.rows[0]?.installed) await db.query(await readFile(new URL('../../migrations/008_form_editorial_native.sql',import.meta.url),'utf8'))
    const organizationGuard=await db.query<{installed:boolean}>("SELECT to_regprocedure('control_auth.provision_organization(bytea,uuid,jsonb,jsonb,jsonb)') IS NOT NULL AS installed")
    if(!organizationGuard.rows[0]?.installed) await db.query(await readFile(new URL('../../migrations/009_organization_provisioning_native.sql',import.meta.url),'utf8'))
    const territorialGuard=await db.query<{installed:boolean}>("SELECT to_regprocedure('control_auth.territorial_catalog(bytea,text,integer,integer,text)') IS NOT NULL AS installed")
    if(!territorialGuard.rows[0]?.installed) await db.query(await readFile(new URL('../../migrations/010_territorial_catalog_native.sql',import.meta.url),'utf8'))
    const assignmentGuard=await db.query<{installed:boolean}>("SELECT to_regprocedure('control_auth.mutate_assignment(bytea,jsonb)') IS NOT NULL AS installed")
    if(!assignmentGuard.rows[0]?.installed) await db.query(await readFile(new URL('../../migrations/011_assignment_mutations.sql',import.meta.url),'utf8'))
    const passwordGuard=await db.query<{installed:boolean}>("SELECT to_regprocedure('control_auth.change_own_password(bytea,text,text)') IS NOT NULL AS installed")
    if(!passwordGuard.rows[0]?.installed) await db.query(await readFile(new URL('../../migrations/012_native_password_change.sql',import.meta.url),'utf8'))
    const aiGuard=await db.query<{installed:boolean}>("SELECT to_regprocedure('control_auth.reserve_form_ai(bytea,text)') IS NOT NULL AS installed")
    if(!aiGuard.rows[0]?.installed) await db.query(await readFile(new URL('../../migrations/013_native_ai_quota.sql',import.meta.url),'utf8'))
    await importRestoredEvidence(db)
    await db.query('BEGIN')
    const role=await db.query<{exists:boolean}>(`SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='control_g_runtime') AS exists`)
    if(!role.rows[0]?.exists) {
      // The identifier is fixed; the password is safely quoted by PostgreSQL.
      const statement=await db.query<{sql:string}>(`SELECT format('CREATE ROLE control_g_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L',$1::text) AS sql`,[runtimePassword])
      await db.query(statement.rows[0]!.sql)
    }
    await db.query(`REVOKE CONNECT ON DATABASE control_g_rehearsal_20261202 FROM PUBLIC;
      GRANT CONNECT ON DATABASE control_g_rehearsal_20261202 TO control_g_runtime;
      GRANT USAGE ON SCHEMA control_auth TO control_g_runtime;
      GRANT SELECT ON control_auth.active_accounts,control_auth.sessions,control_auth.totp_factors,control_auth.migration_gate TO control_g_runtime;
      GRANT INSERT ON control_auth.sessions TO control_g_runtime;
      GRANT UPDATE(revoked_at) ON control_auth.sessions TO control_g_runtime;
      GRANT UPDATE(last_step) ON control_auth.totp_factors TO control_g_runtime;
      GRANT EXECUTE ON FUNCTION control_auth.management_catalog(bytea,text,integer,integer) TO control_g_runtime;
      GRANT EXECUTE ON FUNCTION control_auth.editorial_catalog(bytea,text,integer,integer),control_auth.form_editorial(bytea,jsonb) TO control_g_runtime;
      GRANT EXECUTE ON FUNCTION control_auth.provision_organization(bytea,uuid,jsonb,jsonb,jsonb),control_auth.create_team_account(bytea,text,text,text,text,text) TO control_g_runtime;
      GRANT EXECUTE ON FUNCTION control_auth.territorial_catalog(bytea,text,integer,integer,text) TO control_g_runtime;
      GRANT EXECUTE ON FUNCTION control_auth.mutate_assignment(bytea,jsonb) TO control_g_runtime;
      GRANT EXECUTE ON FUNCTION control_auth.change_own_password(bytea,text,text) TO control_g_runtime;
      GRANT EXECUTE ON FUNCTION control_auth.reserve_form_ai(bytea,text) TO control_g_runtime;
      GRANT EXECUTE ON FUNCTION control_auth.assigned_forms(bytea,integer,integer),control_auth.capture_response(bytea,jsonb),control_auth.responses_for_session(bytea,integer,integer),control_auth.profile_for_session(bytea),control_auth.field_package(bytea),control_auth.response_overview(bytea),control_auth.review_response(bytea,text,text,text),control_auth.read_native_evidence(bytea,text,text) TO control_g_runtime;`)
    const factors=await db.query<{id:string;user_id:string;factor_type:string;secret:string}>(`SELECT id,user_id,factor_type::text,secret FROM auth.mfa_factors WHERE status='verified' ORDER BY id`)
    for(const f of factors.rows) {
      if(f.factor_type!=='totp'||!(/^[A-Z2-7]+=*$/).test(f.secret)) throw new Error('Unsupported verified factor')
      const existing=await db.query<{ciphertext:Buffer;nonce:Buffer;tag:Buffer;lastStep:string}>(`SELECT ciphertext,nonce,tag,last_step::text AS "lastStep" FROM control_auth.totp_factors WHERE factor_id=$1 AND account_id=$2`,[f.id,f.user_id])
      if(existing.rows[0]) {
        if(decryptFactor({...existing.rows[0],factorId:f.id,accountId:f.user_id},mfaKey)!==f.secret) throw new Error('Existing encrypted MFA differs')
      } else {
        const encrypted=encryptFactor(f.secret,f.id,f.user_id,mfaKey)
        await db.query('INSERT INTO control_auth.totp_factors(factor_id,account_id,ciphertext,nonce,tag) VALUES ($1,$2,$3,$4,$5)',[f.id,f.user_id,encrypted.ciphertext,encrypted.nonce,encrypted.tag])
      }
    }
    const totals=await db.query<{accounts:string;factors:string}>(`SELECT (SELECT count(*) FROM control_auth.active_accounts)::text AS accounts,(SELECT count(*) FROM control_auth.totp_factors)::text AS factors`)
    if(Number(totals.rows[0]?.factors)!==factors.rowCount) throw new Error('MFA count mismatch')
    await db.query('COMMIT')
    // Independent low-privilege connection proves that the runtime is not the
    // migration owner and cannot read the archived raw authentication table.
    const runtime=new Pool({host:dbHost,port:5432,database:dbName,user:'control_g_runtime',password:runtimePassword,max:1,connectionTimeoutMillis:5000})
    try {
      const permissions=await runtime.query<{safe:boolean;ready:boolean}>(`SELECT NOT r.rolsuper AND NOT r.rolbypassrls AND NOT has_schema_privilege(current_user,n.oid,'USAGE') AND NOT has_table_privilege(current_user,c.oid,'SELECT') AS safe,(data_verified AND files_verified AND authorization_verified AND client_compatibility_verified) AS ready FROM pg_roles r CROSS JOIN control_auth.migration_gate g CROSS JOIN pg_namespace n JOIN pg_class c ON c.relnamespace=n.oid AND c.relname='users' WHERE r.rolname=current_user AND g.singleton AND n.nspname='auth'`)
      if(!permissions.rows[0]?.safe||permissions.rows[0].ready) throw new Error('Runtime permissions or migration gate unsafe')
      const isolation=await runtime.query<{isolated:boolean}>(`SELECT coalesce(bool_and(not has_schema_privilege(current_user,oid,'USAGE')),false) AS isolated FROM pg_namespace WHERE nspname IN ('public','auth','storage','extensions')`)
      if(!isolation.rows[0]?.isolated) throw new Error('Runtime can access a restored legacy schema')
      const count=await runtime.query<{count:string}>('SELECT count(*)::text AS count FROM control_auth.active_accounts')
      if(count.rows[0]?.count!==totals.rows[0]?.accounts) throw new Error('Runtime account count mismatch')
      console.log(JSON.stringify({accounts:count.rows[0]?.count,encryptedFactors:factors.rowCount,sourceDetached:true,productionReady:false,status:'native_rehearsal_initialized'}))
    } finally {await runtime.end()}
    await verifyCaptureRehearsal(db)
  } finally {
    mfaKey.fill(0)
    await db.query('ROLLBACK').catch(()=>{})
    db.release();await pool.end()
  }
  if((await stat(`${runtimeDir}/pg-runtime`)).mode&0o077) throw new Error('Runtime secret permissions unsafe')
}
run().catch(error=>{console.error(JSON.stringify({status:'native_rehearsal_failed',code:typeof error==='object'&&error&&'code'in error?String(error.code).slice(0,40):'verification_failed'}));process.exitCode=1})
