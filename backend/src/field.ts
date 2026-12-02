import type { Pool } from 'pg'
import type { CaptureInput, CaptureReceipt } from './capture.js'
import type { ProvisionInput,TeamAccountInput } from './organization.js'
import type { AssignmentInput } from './assignments.js'

export type CaptureResult = CaptureReceipt | {error: 'forbidden'|'invalid'|'conflict'|'version'|'assignment'}

export interface FieldRepository {
  managementCatalog?(sessionDigest:Buffer,resource:string,limit:number,offset:number): Promise<unknown[]|null>
  formEditorial?(sessionDigest:Buffer,input:Record<string,unknown>): Promise<Record<string,unknown>|null>
  provisionOrganization?(sessionDigest:Buffer,input:ProvisionInput): Promise<Record<string,unknown>|null>
  createTeamAccount?(sessionDigest:Buffer,input:TeamAccountInput): Promise<Record<string,unknown>|null>
  territorialCatalog?(sessionDigest:Buffer,resource:string,limit:number,offset:number,countryProfileId:string|null): Promise<unknown[]|null>
  mutateAssignment?(sessionDigest:Buffer,input:AssignmentInput): Promise<Record<string,unknown>|null>
  assignedForms(sessionDigest: Buffer, limit: number, offset: number): Promise<unknown[]>
  capture?(sessionDigest: Buffer, input: CaptureInput): Promise<CaptureResult>
  responses?(sessionDigest: Buffer, limit: number, offset: number): Promise<unknown[]>
  profile?(sessionDigest: Buffer): Promise<Record<string,unknown>|null>
  package?(sessionDigest: Buffer): Promise<unknown|null>
  overview?(sessionDigest: Buffer): Promise<unknown|null>
  review?(sessionDigest: Buffer,responseId:string,status:string,notes:string|null): Promise<Record<string,unknown>|null>
  evidence?(sessionDigest: Buffer,bucket:string,path:string): Promise<{mimeType:string;data:string}|null>
}

export function postgresField(pool: Pool): FieldRepository {
  return {
    async managementCatalog(sessionDigest,resource,limit,offset) {
      const editorial=['form_versions','form_change_requests','form_editorial_events'].includes(resource)
      const result=await pool.query<{items:unknown[]|null}>(editorial?'SELECT control_auth.editorial_catalog($1,$2,$3,$4) AS items':'SELECT control_auth.management_catalog($1,$2,$3,$4) AS items',[sessionDigest,resource,limit,offset])
      return result.rows[0]?.items??null
    },
    async formEditorial(sessionDigest,input) {
      const result=await pool.query<{document:Record<string,unknown>|null}>('SELECT control_auth.form_editorial($1,$2::jsonb) AS document',[sessionDigest,JSON.stringify(input)])
      return result.rows[0]?.document??null
    },
    async provisionOrganization(sessionDigest,input) {
      const result=await pool.query<{document:Record<string,unknown>|null}>('SELECT control_auth.provision_organization($1,$2,$3::jsonb,$4::jsonb,$5::jsonb) AS document',[sessionDigest,input.requestId,JSON.stringify(input.entity),JSON.stringify(input.accounts),input.demo?JSON.stringify(input.demo):null])
      return result.rows[0]?.document??null
    },
    async createTeamAccount(sessionDigest,input) {
      const result=await pool.query<{document:Record<string,unknown>|null}>('SELECT control_auth.create_team_account($1,$2,$3,$4,$5,$6) AS document',[sessionDigest,input.email,input.password,input.full_name,input.role,input.entityId])
      return result.rows[0]?.document??null
    },
    async territorialCatalog(sessionDigest,resource,limit,offset,countryProfileId) {
      const result=await pool.query<{items:unknown[]|null}>('SELECT control_auth.territorial_catalog($1,$2,$3,$4,$5) AS items',[sessionDigest,resource,limit,offset,countryProfileId])
      return result.rows[0]?.items??null
    },
    async mutateAssignment(sessionDigest,input) {
      const result=await pool.query<{document:Record<string,unknown>|null}>('SELECT control_auth.mutate_assignment($1,$2::jsonb) AS document',[sessionDigest,JSON.stringify(input)])
      return result.rows[0]?.document??null
    },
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
    async review(sessionDigest,responseId,status,notes) {
      const result=await pool.query<{review:Record<string,unknown>|null}>('SELECT control_auth.review_response($1,$2,$3,$4) AS review',[sessionDigest,responseId,status,notes])
      return result.rows[0]?.review??null
    },
    async evidence(sessionDigest,bucket,path) {
      const result=await pool.query<{evidence:{mimeType:string;data:string}|null}>('SELECT control_auth.read_native_evidence($1,$2,$3) AS evidence',[sessionDigest,bucket,path])
      return result.rows[0]?.evidence??null
    },
  }
}
