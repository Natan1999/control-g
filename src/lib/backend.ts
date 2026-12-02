import type { PostgrestError } from '@supabase/supabase-js'
import { supabase } from './supabase'

export const DATABASE_ID = 'public'

export const COLLECTION_IDS = {
  ENTITIES:                 'entities',
  ENTITY_MUNICIPALITIES:    'entity_municipalities',
  USER_PROFILES:            'user_profiles',
  PROFESSIONAL_ASSIGNMENTS: 'professional_assignments',
  FORM_ASSIGNMENTS:         'form_assignments',
  FAMILIES:                 'families',
  ACTIVITIES:               'activities',
  OBSERVATIONS:             'observations',
  AUDIT_LOG:                'audit_log',
  SYNC_LOG:                 'sync_log',
  FORMS:                    'forms',
  FORM_VERSIONS:            'form_versions',
  FORM_CHANGE_REQUESTS:     'form_change_requests',
  FORM_EDITORIAL_EVENTS:    'form_editorial_events',
  FORM_RESPONSES:           'form_responses',
  MAP_LAYERS:               'map_layers',
  SPATIAL_FEATURES:         'spatial_features',
  COUNTRY_PROFILES:         'country_profiles',
  JURISDICTIONS:            'jurisdictions',
  JURISDICTION_IMPORT_RUNS: 'jurisdiction_import_runs',
  EVIDENCE_FILES:           'evidence_files',
  INDICATOR_DEFINITIONS:    'indicator_definitions',
  INDICATOR_SNAPSHOTS:      'indicator_snapshots',
  REPORT_RUNS:              'report_runs',
  ARCGIS_CONNECTIONS:       'arcgis_connections',
  ARCGIS_FIELD_MAPPINGS:    'arcgis_field_mappings',
  ARCGIS_JOBS:              'arcgis_jobs',
  CONSENT_RECORDS:          'consent_records',
  RETENTION_POLICIES:       'retention_policies',
  RETENTION_RUNS:           'retention_runs',
  SENSITIVE_ACCESS_LOG:     'sensitive_access_log',
  BLOG_POSTS:               'blog_posts',
} as const

export const BUCKET_IDS = {
  FIELD_PHOTOS: 'field-photos',
  FIELD_AUDIO:  'field-audio',
  SIGNATURES:   'signatures',
  AVATARS:      'avatars',
  EXPORTS:      'exports',
  BLOG_IMAGES:  'blog-images',
} as const

type QueryInstruction =
  | { kind: 'equal'; field: string; value: unknown }
  | { kind: 'limit'; value: number }
  | { kind: 'order'; field: string; ascending: boolean }

const columnName = (field: string) => {
  if (field === '$id') return 'id'
  if (field === '$createdAt') return 'created_at'
  if (field === '$updatedAt') return 'updated_at'
  return field
}

export const Query = {
  equal: (field: string, value: unknown): QueryInstruction => ({ kind: 'equal', field, value }),
  limit: (value: number): QueryInstruction => ({ kind: 'limit', value }),
  orderDesc: (field: string): QueryInstruction => ({ kind: 'order', field, ascending: false }),
  orderAsc: (field: string): QueryInstruction => ({ kind: 'order', field, ascending: true }),
}

export const ID = {
  unique: () => crypto.randomUUID(),
}

export class BackendError extends Error {
  code: number | string
  details?: string

  constructor(message: string, code: number | string = 500, details?: string) {
    super(message)
    this.name = 'BackendError'
    this.code = code
    this.details = details
  }
}

function throwBackendError(error: PostgrestError | null): never {
  const status = error?.code === '23505' ? 409 : error?.code || 500
  throw new BackendError(error?.message || 'Error de comunicación con Supabase.', status, error?.details)
}

function cleanPayload(data: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(data)
      .filter(([key, value]) => !key.startsWith('$') && value !== undefined)
      .map(([key, value]) => [columnName(key), value])
  )
}

function decorateDocument<T extends Record<string, any>>(row: T) {
  return {
    ...row,
    $id: row.id,
    $createdAt: row.created_at,
    $updatedAt: row.updated_at,
  }
}

function applyQueries(builder: any, instructions: QueryInstruction[]) {
  let query = builder
  let limit = 100

  for (const instruction of instructions) {
    if (instruction.kind === 'equal') {
      const field = columnName(instruction.field)
      query = Array.isArray(instruction.value)
        ? query.in(field, instruction.value)
        : query.eq(field, instruction.value)
    } else if (instruction.kind === 'order') {
      query = query.order(columnName(instruction.field), { ascending: instruction.ascending })
    } else if (instruction.kind === 'limit') {
      limit = Math.max(1, instruction.value)
    }
  }

  return query.range(0, limit - 1)
}

const nativeMode=()=>import.meta.env?.VITE_CONTROL_G_BACKEND==='native'
const nativeManagementResources=new Set<string>([COLLECTION_IDS.ENTITIES,COLLECTION_IDS.USER_PROFILES,COLLECTION_IDS.FORMS,COLLECTION_IDS.ENTITY_MUNICIPALITIES,COLLECTION_IDS.PROFESSIONAL_ASSIGNMENTS,COLLECTION_IDS.FORM_ASSIGNMENTS])
const nativeEditorialResources=new Set<string>([COLLECTION_IDS.FORM_VERSIONS,COLLECTION_IDS.FORM_CHANGE_REQUESTS,COLLECTION_IDS.FORM_EDITORIAL_EVENTS])
const nativeTerritorialResources=new Set<string>([COLLECTION_IDS.ACTIVITIES,COLLECTION_IDS.FAMILIES,COLLECTION_IDS.PROFESSIONAL_ASSIGNMENTS,COLLECTION_IDS.MAP_LAYERS,COLLECTION_IDS.SPATIAL_FEATURES])
const nativeAssignments=new Set<string>([COLLECTION_IDS.FORM_ASSIGNMENTS,COLLECTION_IDS.PROFESSIONAL_ASSIGNMENTS])
async function mutateNativeAssignment(collectionId:string,operation:'create'|'update'|'delete',documentId:string,data?:Record<string,unknown>) {
  const {nativeRequest}=await import('./native-client')
  const payload=data?cleanPayload(data):undefined
  // The API obtains the author of an assignment from the authenticated session.
  if(payload) delete payload.assigned_by
  const {document}=await nativeRequest<{document:Record<string,any>}>('/api/v1/management/assignments','POST',{resource:collectionId,operation,id:documentId,...(payload?{data:payload}:{})})
  return decorateDocument(document)
}
async function readNativeDocuments(collectionId:string, instructions:QueryInstruction[]) {
  const {nativeRequest,loadNativeFieldPackage,decorateNativeRow,NativeApiError}=await import('./native-client')
  let rows:Record<string,any>[]=[]
  try {
    const adminResponses=collectionId===COLLECTION_IDS.FORM_RESPONSES&&(await nativeRequest<{user:{role:string}}>('/api/v1/auth/session')).user.role==='admin'
    const territorial=adminResponses||nativeTerritorialResources.has(collectionId)
    const management=!territorial&&(collectionId===COLLECTION_IDS.COUNTRY_PROFILES||nativeEditorialResources.has(collectionId)||(nativeManagementResources.has(collectionId)&&(await nativeRequest<{user:{role:string}}>('/api/v1/auth/session')).user.role==='admin'))
    if(management||territorial) {
      const prefix=territorial?'geo':'management'
      for(let offset=0;offset<100000;offset+=100) {
        const page=await nativeRequest<{items:Record<string,any>[]}>(`/api/v1/${prefix}/catalog/${collectionId}?limit=100&offset=${offset}`)
        if(!Array.isArray(page.items)) throw new BackendError('Catálogo no disponible.',503)
        rows.push(...page.items.map(decorateNativeRow))
        if(page.items.length<100) break
        if(offset===99900) throw new BackendError('El catálogo requiere paginación adicional.',422)
      }
    } else if(collectionId===COLLECTION_IDS.FORM_RESPONSES) {
      for(let offset=0;offset<100000;offset+=100) {
        const page=await nativeRequest<{items:Record<string,any>[]}>(`/api/v1/field/responses?limit=100&offset=${offset}`)
        rows.push(...page.items.map(decorateNativeRow))
        if(page.items.length<100) break
        if(offset===99900) throw new BackendError('Demasiadas respuestas para esta consulta; se necesita paginación.',422)
      }
    } else {
      const pack=await loadNativeFieldPackage()
      const sources:Record<string,Record<string,any>[]>={entities:[pack.entity],families:pack.families,entity_municipalities:pack.municipalities,forms:pack.forms,form_assignments:pack.assignments,observations:pack.observations,user_profiles:pack.team}
      if(!Object.prototype.hasOwnProperty.call(sources,collectionId)) throw new BackendError('Este recurso aún no está habilitado en el backend propio.',503)
      rows=sources[collectionId]
    }
  } catch(error) {
    if(error instanceof NativeApiError) throw new BackendError(error.message,error.status)
    throw error
  }
  let limit=100
  for(const query of instructions) {
    if(query.kind==='equal') rows=rows.filter(row=>Array.isArray(query.value)?query.value.includes(row[columnName(query.field)]):row[columnName(query.field)]===query.value)
    if(query.kind==='limit') limit=Math.max(1,query.value)
    if(query.kind==='order') rows.sort((a,b)=>String(a[columnName(query.field)]??'').localeCompare(String(b[columnName(query.field)]??''))*(query.ascending?1:-1))
  }
  return {documents:rows.slice(0,limit),total:rows.length}
}

function requireLegacyBackend() {
  if(nativeMode()) throw new BackendError('Esta operación aún no está habilitada en el backend propio.',503)
}

export const databases = {
  async listDocuments(_databaseId: string, collectionId: string, queries: QueryInstruction[] = []) {
    if(nativeMode()) return readNativeDocuments(collectionId,queries)
    const base = supabase.from(collectionId).select('*', { count: 'exact' })
    const { data, error, count } = await applyQueries(base, queries)
    if (error) throwBackendError(error)
    return {
      documents: (data || []).map((row: Record<string, any>) => decorateDocument(row)),
      total: count || 0,
    }
  },

  async getDocument(_databaseId: string, collectionId: string, documentId: string) {
    if(nativeMode()) {
      const {documents}=await readNativeDocuments(collectionId,[Query.equal('$id',documentId),Query.limit(1)])
      if(!documents[0]) throw new BackendError('Registro no disponible.',404)
      return decorateDocument(documents[0])
    }
    const { data, error } = await supabase.from(collectionId).select('*').eq('id', documentId).single()
    if (error) throwBackendError(error)
    return decorateDocument(data)
  },

  async createDocument(
    _databaseId: string,
    collectionId: string,
    documentId: string,
    data: Record<string, unknown>,
  ) {
    if(nativeMode()&&nativeAssignments.has(collectionId)) return mutateNativeAssignment(collectionId,'create',documentId==='unique()'?ID.unique():documentId,data)
    requireLegacyBackend()
    const id = documentId === 'unique()' ? ID.unique() : documentId
    const payload = { id, ...cleanPayload(data) }
    const { data: created, error } = await supabase.from(collectionId).insert(payload).select('*').single()
    if (error) throwBackendError(error)
    return decorateDocument(created)
  },

  async updateDocument(
    _databaseId: string,
    collectionId: string,
    documentId: string,
    data: Record<string, unknown>,
  ) {
    if(nativeMode()&&collectionId===COLLECTION_IDS.FORM_ASSIGNMENTS) return mutateNativeAssignment(collectionId,'update',documentId,data)
    if(nativeMode()&&collectionId===COLLECTION_IDS.FORM_RESPONSES) {
      const fields=Object.keys(data)
      if(fields.some(field=>!['status','review_notes','reviewed_by','reviewed_at'].includes(field))) throw new BackendError('Solo se permite revisar esta respuesta.',422)
      const {nativeRequest}=await import('./native-client')
      const {document}=await nativeRequest<{document:Record<string,any>}>('/api/v1/field/reviews','POST',{responseId:documentId,status:data.status,notes:data.review_notes??null})
      return decorateDocument(document)
    }
    requireLegacyBackend()
    const { data: updated, error } = await supabase
      .from(collectionId)
      .update(cleanPayload(data))
      .eq('id', documentId)
      .select('*')
      .single()
    if (error) throwBackendError(error)
    return decorateDocument(updated)
  },

  async deleteDocument(_databaseId: string, collectionId: string, documentId: string) {
    if(nativeMode()&&collectionId===COLLECTION_IDS.PROFESSIONAL_ASSIGNMENTS) {
      await mutateNativeAssignment(collectionId,'delete',documentId)
      return {}
    }
    requireLegacyBackend()
    const { error } = await supabase.from(collectionId).delete().eq('id', documentId)
    if (error) throwBackendError(error)
    return {}
  },
}

function safeFilename(name: string) {
  return name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9._-]/g, '_')
}

export const storage = {
  async createFile(bucketId: string, fileId: string, file: File | Blob, expectedOwner?: { entityId: string; professionalId: string }) {
    requireLegacyBackend()
    const { data: authData } = await supabase.auth.getUser()
    if (!authData.user) throw new BackendError('Debes iniciar sesión para subir archivos.', 401)
    const { data: profile } = await supabase
      .from(COLLECTION_IDS.USER_PROFILES)
      .select('entity_id')
      .eq('user_id', authData.user.id)
      .single()
    // A shared tablet can retain an outbox from another account. Never upload
    // its bytes into the active user's storage namespace before the manifest
    // or response RLS has a chance to reject the mismatched ownership.
    if (expectedOwner && (expectedOwner.professionalId !== authData.user.id || expectedOwner.entityId !== profile?.entity_id)) {
      throw new BackendError('Esta evidencia pertenece a otra cuenta u organización. Inicia sesión con su propietario para sincronizarla.', 403)
    }
    const originalName = file instanceof File ? file.name : 'archivo.bin'
    const path = `${profile?.entity_id || 'global'}/${authData.user.id}/${fileId}/${safeFilename(originalName)}`
    const { data, error } = await supabase.storage.from(bucketId).upload(path, file, {
      // A deterministic path plus upsert makes media recovery idempotent if the
      // app closes after the upload but before IndexedDB records completion.
      upsert: true,
      contentType: file.type || undefined,
    })
    if (error) throw new BackendError(error.message, 500)
    return { $id: data.path, path: data.path }
  },

  async createSignedUrl(bucketId: string, path: string, expiresIn = 3600) {
    if(nativeMode()) {
      const {nativeRequest}=await import('./native-client')
      const evidence=await nativeRequest<{mimeType:string;data:string}>('/api/v1/field/evidence','POST',{bucket:bucketId,path})
      if(!/^(image\/(jpeg|png|webp)|application\/pdf|audio\/(webm|mp4|mpeg|ogg|wav|x-wav))$/.test(evidence.mimeType)) throw new BackendError('Tipo de evidencia no admitido.',422)
      const bytes=Uint8Array.from(atob(evidence.data),char=>char.charCodeAt(0))
      const objectUrl=URL.createObjectURL(new Blob([bytes],{type:evidence.mimeType}))
      setTimeout(()=>URL.revokeObjectURL(objectUrl),Math.min(expiresIn,3600)*1000)
      return objectUrl
    }
    requireLegacyBackend()
    const { data, error } = await supabase.storage.from(bucketId).createSignedUrl(path, expiresIn)
    if (error) throw new BackendError(error.message, 500)
    return data.signedUrl
  },
}

export interface ManagedUserOptions {
  role?: 'admin' | 'coordinator' | 'support' | 'professional'
  entityId?: string | null
}

export const account = {
  async create(
    _userId: string,
    email: string,
    password: string,
    name: string,
    options: ManagedUserOptions = {},
  ) {
    if(nativeMode()) {
      const {nativeRequest}=await import('./native-client')
      const data=await nativeRequest<{user:{id:string;email:string;user_metadata?:{full_name?:string}}}>('/api/v1/management/team','POST',{email:email.trim().toLowerCase(),password,full_name:name.trim(),role:options.role||'professional',entityId:options.entityId??null})
      return {$id:data.user.id,email:data.user.email,name:data.user.user_metadata?.full_name||name}
    }
    const { data, error } = await supabase.rpc('admin_create_user', {
      p_email: email.trim().toLowerCase(),
      p_password: password,
      p_full_name: name.trim(),
      p_role: options.role || 'professional',
      p_entity_id: options.entityId ?? null,
    })
    if (error) throw new BackendError(error.message, 500)
    if (data?.error) throw new BackendError(data.error, data.status || 400)
    return { $id: data.user.id, email: data.user.email, name: data.user.user_metadata?.full_name || name }
  },
}

export const governance = {
  async recordSensitiveAccess(input: {
    action: string
    resourceType: string
    resourceId?: string
    purpose: string
    metadata?: Record<string, unknown>
  }) {
    const { data, error } = await supabase.rpc('record_sensitive_access', {
      p_action: input.action,
      p_resource_type: input.resourceType,
      p_resource_id: input.resourceId || null,
      p_purpose: input.purpose,
      p_metadata: input.metadata || {},
    })
    if (error) throw new BackendError(error.message, 500)
    return data as string
  },

  async runRetentionPolicy(input: { policyId: string; execute?: boolean; confirmation?: string }) {
    const { data, error } = await supabase.rpc('run_retention_policy', {
      p_policy_id: input.policyId,
      p_execute: Boolean(input.execute),
      p_confirmation: input.confirmation || null,
    })
    if (error) throw new BackendError(error.message, 500)
    return data as {
      run_id: string
      status: 'completed' | 'review_required' | 'requires_manual_workflow' | 'failed'
      eligible_count: number
      affected_count: number
      cutoff_at: string
      mode: 'preview' | 'execute'
      action: 'review' | 'anonymize' | 'delete'
    }
  },
}

export const analyticsOperations = {
  async runSnapshots(entityId: string, cutoffAt: string, filterContext: Record<string, unknown>) {
    const { data, error } = await supabase.rpc('run_indicator_snapshots', {
      p_entity_id: entityId,
      p_cutoff_at: cutoffAt,
      p_filter_context: filterContext,
    })
    if (error) throw new BackendError(error.message, 500)
    return data as { entity_id: string; cutoff_at: string; snapshot_count: number; engine: string }
  },
}

export type FormEditorialStatus =
  | 'draft'
  | 'in_review'
  | 'changes_requested'
  | 'approved'
  | 'published'
  | 'withdrawn'

export interface FormChangeResult {
  form_id: string
  change_id: string
  status: FormEditorialStatus
  revision: number
  base_version?: number
  published_version?: number | null
  definition_sha256?: string
}

export const formEditorialOperations = {
  async saveDraft(input: {
    formId?: string | null
    entityId: string
    title: string
    description?: string
    type: string
    definition: string
    changeId?: string | null
    expectedRevision?: number | null
  }) {
    if(nativeMode()) {
      const {nativeRequest}=await import('./native-client')
      return nativeRequest<FormChangeResult>('/api/v1/management/forms/editorial','POST',{action:'save',...input})
    }
    const { data, error } = await supabase.rpc('save_form_change', {
      p_form_id: input.formId || null,
      p_entity_id: input.entityId,
      p_title: input.title,
      p_description: input.description || null,
      p_type: input.type,
      p_definition: input.definition,
      p_change_id: input.changeId || null,
      p_expected_revision: input.expectedRevision ?? null,
    })
    if (error) throwBackendError(error)
    return data as FormChangeResult
  },

  async transition(changeId: string, status: Exclude<FormEditorialStatus, 'draft'>, comment?: string) {
    if(nativeMode()) {
      const {nativeRequest}=await import('./native-client')
      return nativeRequest<FormChangeResult>('/api/v1/management/forms/editorial','POST',{action:'transition',changeId,status,comment})
    }
    const { data, error } = await supabase.rpc('transition_form_change', {
      p_change_id: changeId,
      p_target_status: status,
      p_comment: comment || null,
    })
    if (error) throwBackendError(error)
    return data as FormChangeResult
  },

  async retire(formId: string, comment: string) {
    if(nativeMode()) {
      const {nativeRequest}=await import('./native-client')
      return nativeRequest<{form_id:string;status:'retired';version:number;assignments_retired:number}>('/api/v1/management/forms/editorial','POST',{action:'retire',formId,comment})
    }
    const { data, error } = await supabase.rpc('retire_form', {
      p_form_id: formId,
      p_comment: comment,
    })
    if (error) throwBackendError(error)
    return data as { form_id: string; status: 'retired'; version: number; assignments_retired: number }
  },
}

export type CollectionId = typeof COLLECTION_IDS[keyof typeof COLLECTION_IDS]
export type BucketId = typeof BUCKET_IDS[keyof typeof BUCKET_IDS]
