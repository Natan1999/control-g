import { createHash, randomBytes } from 'node:crypto'
import { compare } from 'bcryptjs'
import type { Pool } from 'pg'
import { verifyFactorCode, type EncodedFactor } from './mfa.js'

export type Role = 'admin' | 'coordinator' | 'support' | 'professional'
export type Profile = { id: string; email: string; fullName: string; role: Role; entityId: string | null }
export type LoginAccount = Profile & { passwordHash: string; mfaRequired: boolean }

export interface AuthRepository {
  account(email: string): Promise<LoginAccount | null>
  createSession(accountId: string, tokenHash: Buffer, expiresAt: Date, aal: 1 | 2): Promise<void>
  verifyMfa(accountId: string, token: string): Promise<boolean>
  session(tokenHash: Buffer): Promise<Profile | null>
  revokeSession(tokenHash: Buffer): Promise<void>
  ready(): Promise<boolean>
  changePassword?(sessionDigest:Buffer,oldHash:string,newHash:string):Promise<boolean>
}

export const hashToken = (token: string) => createHash('sha256').update(token, 'utf8').digest()
export const newToken = () => randomBytes(32).toString('base64url')
export const validToken = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
// Valid, non-user bcrypt digest used to keep unknown-account checks comparable.
const dummyHash = '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy'

export async function checkPassword(account: LoginAccount | null, password: string) {
  const digest = account?.passwordHash ?? dummyHash
  if (!/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(digest)) return false
  const matches = await compare(password, digest)
  return Boolean(account && matches)
}

// All identity/role data are resolved by the server from active profiles.
// The caller cannot supply an entity, role, or arbitrary SQL.
export function postgresAuth(pool: Pool, mfaKey?: Buffer): AuthRepository {
  const projection = 'a.id,a.email,a.full_name AS "fullName",a.role,a.entity_id AS "entityId"'
  return {
    async account(email) {
      const result = await pool.query<LoginAccount>(`SELECT ${projection},a.password_hash AS "passwordHash",a.mfa_required AS "mfaRequired" FROM control_auth.active_accounts a WHERE a.email=$1`,[email])
      return result.rows[0] ?? null
    },
    async verifyMfa(accountId, token) {
      if (!mfaKey) return false
      const factors = await pool.query<EncodedFactor>(`SELECT factor_id AS "factorId",account_id AS "accountId",ciphertext,nonce,tag,last_step::text AS "lastStep" FROM control_auth.totp_factors WHERE account_id=$1`,[accountId])
      for (const factor of factors.rows) {
        const step=await verifyFactorCode(factor,token,mfaKey)
        if(step===null) continue
        // Atomic comparison also rejects concurrent replay of the same code.
        const result=await pool.query('UPDATE control_auth.totp_factors SET last_step=$2 WHERE factor_id=$1 AND last_step<$2 RETURNING factor_id',[factor.factorId,step])
        if(result.rowCount===1) return true
      }
      return false
    },
    async createSession(accountId, tokenHash, expiresAt, aal) {
      await pool.query('INSERT INTO control_auth.sessions(account_id, token_hash, expires_at,aal) VALUES ($1,$2,$3,$4)',[accountId,tokenHash,expiresAt,aal])
    },
    async session(tokenHash) {
      const result = await pool.query<Profile>(`SELECT ${projection} FROM control_auth.sessions s JOIN control_auth.active_accounts a ON a.id=s.account_id WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now() AND (NOT a.mfa_required OR s.aal=2)`,[tokenHash])
      return result.rows[0] ?? null
    },
    async revokeSession(tokenHash) {
      await pool.query('UPDATE control_auth.sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL', [tokenHash])
    },
    async changePassword(sessionDigest,oldHash,newHash) {
      const result=await pool.query<{changed:boolean}>('SELECT control_auth.change_own_password($1,$2,$3) AS changed',[sessionDigest,oldHash,newHash])
      return result.rows[0]?.changed===true
    },
    async ready() {
      const result = await pool.query<{ ready: boolean }>('SELECT data_verified AND files_verified AND authorization_verified AND client_compatibility_verified AS ready FROM control_auth.migration_gate WHERE singleton')
      return result.rows[0]?.ready === true
    },
  }
}
