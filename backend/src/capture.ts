import { createHash } from 'node:crypto'
import { z } from 'zod'

const id = z.string().min(1).max(200).regex(/^[a-zA-Z0-9_-]+$/)
const nullableText = z.string().max(2000).nullable().optional()
const timestamp = z.iso.datetime({ offset: true })
const nullableTimestamp = timestamp.nullable().optional()
const latitude = z.number().min(-90).max(90).nullable().optional()
const longitude = z.number().min(-180).max(180).nullable().optional()
const MAX_BYTES = 25 * 1024 * 1024
const mimeTypes = ['image/jpeg','image/png','image/webp','application/pdf','audio/webm','audio/mp4','audio/mpeg','audio/ogg','audio/wav','audio/x-wav'] as const
const evidence = z.object({
  id: z.uuid(), fieldId: id, mimeType: z.enum(mimeTypes),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  data: z.string().min(4).max(Math.ceil(MAX_BYTES / 3)*4).regex(/^[A-Za-z0-9+/]*={0,2}$/),
}).strict()

export const captureSchema = z.object({
  localId: id, formId: id, entityId: id, professionalId: z.uuid(),
  familyId: id.nullable(), municipalityId: id.nullable(),
  formVersion: z.number().int().min(1).max(1000000),
  answers: z.record(z.string().max(200), z.json()),
  capturedAt: timestamp,
  latitude, longitude,
  accuracyM: z.number().min(0).max(1000000).nullable().optional(),
  altitudeM: z.number().min(-12000).max(100000).nullable().optional(),
  locationProvider: nullableText, deviceTimestamp: nullableTimestamp,
  mockedSignal: z.boolean().nullable().optional(),
  geoQualityStatus: z.enum(['unknown','good','low_accuracy','invalid','permission_denied','unavailable','adjusted']).default('unknown'),
  geoQualityNotes: nullableText, originalLatitude: latitude, originalLongitude: longitude,
  media: z.array(evidence).max(20),
}).strict().superRefine((capture, ctx) => {
  if ((capture.latitude == null) !== (capture.longitude == null)) ctx.addIssue({code:'custom',message:'Coordenadas incompletas',path:['latitude']})
  if (JSON.stringify(capture.answers).length > 512 * 1024) ctx.addIssue({code:'custom',message:'Respuestas demasiado extensas',path:['answers']})
  const fields = new Set<string>(), mediaIds = new Set<string>()
  let total = 0
  for (const item of capture.media) {
    const bytes = Buffer.from(item.data,'base64')
    total += bytes.length
    const marker = capture.answers[item.fieldId]
    if (!bytes.length || bytes.toString('base64') !== item.data || createHash('sha256').update(bytes).digest('hex') !== item.sha256 || fields.has(item.fieldId) || mediaIds.has(item.id) || !marker || typeof marker !== 'object' || Array.isArray(marker) || marker.pendingMediaId !== item.id || !validSignature(item.mimeType,bytes)) {
      ctx.addIssue({code:'custom',message:'Evidencia inválida',path:['media']})
    }
    fields.add(item.fieldId); mediaIds.add(item.id)
  }
  for (const [field, value] of Object.entries(capture.answers)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && 'pendingMediaId' in value && !fields.has(field)) ctx.addIssue({code:'custom',message:'Evidencia ausente',path:['answers',field]})
  }
  if(total>MAX_BYTES) ctx.addIssue({code:'custom',message:'Evidencias superan 25 MB',path:['media']})
})

function validSignature(mime: string, bytes: Buffer) {
  const prefix = bytes.subarray(0,12)
  switch(mime) {
    case 'image/jpeg': return prefix[0]===255 && prefix[1]===216 && prefix[2]===255
    case 'image/png': return prefix.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))
    case 'image/webp': return prefix.subarray(0,4).toString()==='RIFF' && prefix.subarray(8,12).toString()==='WEBP'
    case 'application/pdf': return prefix.subarray(0,5).toString()==='%PDF-'
    case 'audio/webm': return prefix.subarray(0,4).equals(Buffer.from('1a45dfa3','hex'))
    case 'audio/mp4': return prefix.subarray(4,8).toString()==='ftyp'
    case 'audio/mpeg': return prefix.subarray(0,3).toString()==='ID3' || (prefix[0]===255 && ((prefix[1]??0)&0xe0)===0xe0)
    case 'audio/ogg': return prefix.subarray(0,4).toString()==='OggS'
    case 'audio/wav': case 'audio/x-wav': return prefix.subarray(0,4).toString()==='RIFF' && prefix.subarray(8,12).toString()==='WAVE'
    default: return false
  }
}

export type CaptureInput = z.infer<typeof captureSchema>
export type CaptureReceipt = { id: string; localId: string; status: 'synced'; duplicate: boolean }
