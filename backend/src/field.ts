import type { Pool } from 'pg'

export interface FieldRepository {
  assignedForms(sessionDigest: Buffer, limit: number, offset: number): Promise<unknown[]>
}

export function postgresField(pool: Pool): FieldRepository {
  return {
    async assignedForms(sessionDigest,limit,offset) {
      const result=await pool.query<{forms:unknown[]}>('SELECT control_auth.assigned_forms($1,$2,$3) AS forms',[sessionDigest,limit,offset])
      return result.rows[0]?.forms ?? []
    },
  }
}
