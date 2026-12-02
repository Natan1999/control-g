import type { Pool } from 'pg'
import type { CaptureInput, CaptureReceipt } from './capture.js'

export type CaptureResult = CaptureReceipt | {error: 'forbidden'|'invalid'|'conflict'|'version'|'assignment'}

export interface FieldRepository {
  assignedForms(sessionDigest: Buffer, limit: number, offset: number): Promise<unknown[]>
  capture?(sessionDigest: Buffer, input: CaptureInput): Promise<CaptureResult>
  responses?(sessionDigest: Buffer, limit: number, offset: number): Promise<unknown[]>
  profile?(sessionDigest: Buffer): Promise<Record<string,unknown>|null>
  package?(sessionDigest: Buffer): Promise<unknown|null>
  overview?(sessionDigest: Buffer): Promise<unknown|null>
}

export function postgresField(pool: Pool): FieldRepository {
  return {
    async assignedForms(sessionDigest,limit,offset) {
      const result=await pool.query<{forms:unknown[]}>('SELECT control_auth.assigned_forms($1,$2,$3) AS forms',[sessionDigest,limit,offset])
      return result.rows[0]?.forms ?? []
    },
    async capture(sessionDigest,input) {
      const result=await pool.query<{receipt:CaptureResult}>('SELECT control_auth.capture_response($1,$2::jsonb) AS receipt',[sessionDigest,JSON.stringify(input)])
      if(!result.rows[0]?.receipt) throw new Error('Missing capture receipt')
      return result.rows[0].receipt
    },
    async responses(sessionDigest,limit,offset) {
      const result=await pool.query<{items:unknown[]}>('SELECT control_auth.responses_for_session($1,$2,$3) AS items',[sessionDigest,limit,offset])
      return result.rows[0]?.items??[]
    },
    async profile(sessionDigest) {
      const result=await pool.query<{profile:Record<string,unknown>|null}>('SELECT control_auth.profile_for_session($1) AS profile',[sessionDigest])
      return result.rows[0]?.profile??null
    },
    async package(sessionDigest) {
      const result=await pool.query<{package:unknown}>('SELECT control_auth.field_package($1) AS package',[sessionDigest])
      return result.rows[0]?.package??null
    },
    async overview(sessionDigest) {
      const result=await pool.query<{overview:unknown}>('SELECT control_auth.response_overview($1) AS overview',[sessionDigest])
      return result.rows[0]?.overview??null
    },
  }
}
