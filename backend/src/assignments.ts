import { z } from 'zod'
const id=z.string().trim().min(1).max(200)
const timestamp=z.iso.datetime({offset:true}).nullable().optional()
const options={status:z.enum(['active','inactive']).optional(),starts_at:timestamp,ends_at:timestamp,priority:z.number().int().min(1).max(5).optional(),quota:z.number().int().min(1).max(1000000).nullable().optional(),territory_id:id.nullable().optional(),group_code:z.string().trim().min(2).max(80).nullable().optional(),instructions:z.string().trim().max(10000).nullable().optional()}
export const assignmentInput=z.union([
  z.object({resource:z.literal('form_assignments'),operation:z.literal('create'),id,data:z.object({...options,entity_id:id,form_id:id,professional_id:z.uuid()}).strict()}).strict(),
  z.object({resource:z.literal('form_assignments'),operation:z.literal('update'),id,data:z.object(options).strict().refine(data=>Object.keys(data).length>0)}).strict(),
  z.object({resource:z.literal('professional_assignments'),operation:z.literal('create'),id,data:z.object({entity_id:id,professional_id:z.uuid(),municipality_id:id}).strict()}).strict(),
  z.object({resource:z.literal('professional_assignments'),operation:z.literal('delete'),id}).strict(),
])
export type AssignmentInput=z.infer<typeof assignmentInput>
