import { Network } from '@capacitor/network'
import { useSyncStore } from '@/stores/syncStore'
import { databases, storage, DATABASE_ID, COLLECTION_IDS, BUCKET_IDS, ID, Query, BackendError } from './backend'
import { localDB, type LocalMedia } from './dexie-db'
import { isOnline } from './network'
import { sha256Blob } from './capture-integrity'
import { organizationCacheValue } from './organization-profile'

export { isOnline } from './network'

let syncInterval: ReturnType<typeof setInterval> | null = null
let networkListener: Awaited<ReturnType<typeof Network.addListener>> | null = null
let syncStartPending = false
let activeSync: Promise<SyncResult> | null = null
const SYNC_INTERVAL_MS = 30_000

export interface SyncResult {
  pendingCount: number
  synced: boolean
  errors: string[]
}

async function pendingCount() {
  const [activities, responses, media] = await Promise.all([
    localDB.activities.filter(item => item.status !== 'synced').count(),
    localDB.formResponses.where('status').equals('completed').count(),
    localDB.mediaQueue.filter(item => item.status !== 'uploaded').count(),
  ])
  let legacy = 0
  try {
    legacy = JSON.parse(localStorage.getItem('cg_offline_queue') || '[]').length
  } catch { /* ignore malformed legacy data */ }
  return activities + responses + media + legacy
}

export async function refreshPendingCount() {
  const count = await pendingCount()
  useSyncStore.getState().setPendingCount(count)
  return count
}

export async function startSyncEngine() {
  if (typeof window === 'undefined' || syncStartPending || syncInterval || networkListener) return
  syncStartPending = true
  try {
    await refreshPendingCount()

    if (await isOnline()) void processSyncQueue()
    else useSyncStore.getState().setStatus('offline')

    networkListener = await Network.addListener('networkStatusChange', (status) => {
      if (status.connected) void processSyncQueue()
      else useSyncStore.getState().setStatus('offline')
    })

    syncInterval = setInterval(() => {
      void isOnline().then(online => {
        if (online) return processSyncQueue()
      })
    }, SYNC_INTERVAL_MS)
  } finally {
    syncStartPending = false
  }
}

export function stopSyncEngine() {
  void networkListener?.remove()
  networkListener = null
  if (syncInterval) clearInterval(syncInterval)
  syncInterval = null
}

function isDuplicate(error: unknown) {
  return error instanceof BackendError && (error.code === 409 || error.code === '23505')
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Error de comunicación con el servidor.'
}

async function syncNativeCaptures(): Promise<string[]> {
  const { nativeRequest, submitNativeCapture } = await import('./native-client')
  const { user }=await nativeRequest<{user:{id:string;entityId:string|null;role:string}}>('/api/v1/auth/session')
  if(user.role!=='professional'||!user.entityId) return ['Las capturas requieren la sesión de su profesional propietario.']
  const errors: string[]=[]
  const pending=await localDB.formResponses.where('status').equals('completed').toArray()
  for(const response of pending) {
    if(response.entityId!==user.entityId||response.professionalId!==user.id) {
      errors.push('Hay capturas de otra cuenta que se conservan en el dispositivo.')
      continue
    }
    try {
      const media=await localDB.mediaQueue.where('activityLocalId').equals(response.localId).toArray()
      await submitNativeCapture(response,media)
      // Outbox acknowledgement is atomic with all evidence acknowledgements;
      // if the app dies first, the exact same capture is retried.
      await localDB.transaction('rw',localDB.formResponses,localDB.mediaQueue,async()=>{
        for(const item of media) await localDB.mediaQueue.update(item.id,{status:'uploaded',remotePath:`${response.entityId}/${response.professionalId}/${item.id}/native`,lastError:''})
        await localDB.formResponses.update(response.localId,{status:'synced',updatedAt:Date.now(),lastError:''})
      })
    } catch(error) {
      const message=errorMessage(error)
      await localDB.formResponses.update(response.localId,{retryCount:(response.retryCount||0)+1,lastError:message,updatedAt:Date.now()})
      errors.push(`Formulario pendiente: ${message}`)
    }
  }
  if(await localDB.activities.filter(item=>item.status!=='synced').count() || JSON.parse(localStorage.getItem('cg_offline_queue')||'[]').length) errors.push('Las actividades anteriores se conservan para la migración de su contrato.')
  return errors
}

async function syncLegacyQueue(): Promise<string[]> {
  const errors: string[] = []
  let queue: any[] = []
  try {
    queue = JSON.parse(localStorage.getItem('cg_offline_queue') || '[]')
  } catch {
    localStorage.removeItem('cg_offline_queue')
  }

  const remaining: any[] = []
  for (const item of queue) {
    try {
      if (item.type === 'activity') {
        await databases.createDocument(
          DATABASE_ID,
          COLLECTION_IDS.ACTIVITIES,
          item.id || ID.unique(),
          item.data,
        )
        if (item.familyUpdate && item.familyId) {
          await databases.updateDocument(DATABASE_ID, COLLECTION_IDS.FAMILIES, item.familyId, item.familyUpdate)
        }
      }
    } catch (error) {
      if (!isDuplicate(error)) {
        remaining.push(item)
        errors.push(`Actividad anterior: ${errorMessage(error)}`)
      }
    }
  }

  if (remaining.length) localStorage.setItem('cg_offline_queue', JSON.stringify(remaining))
  else localStorage.removeItem('cg_offline_queue')
  return errors
}

async function syncMediaQueue(): Promise<string[]> {
  const errors: string[] = []
  // Failed entries from earlier versions are deliberately retried too. Field
  // evidence must remain queued until a connection eventually succeeds.
  const pending = await localDB.mediaQueue.filter(item => item.status !== 'uploaded').toArray()
  for (const media of pending) {
    try {
      const bucket = media.bucketId === BUCKET_IDS.SIGNATURES
        ? BUCKET_IDS.SIGNATURES
        : media.bucketId === BUCKET_IDS.FIELD_AUDIO
          ? BUCKET_IDS.FIELD_AUDIO
          : media.bucketId === BUCKET_IDS.EXPORTS
            ? BUCKET_IDS.EXPORTS
            : BUCKET_IDS.FIELD_PHOTOS
      // Recover ownership from a durable parent for pre-metadata outboxes.
      // Never infer it from the currently logged-in user.
      const parent = await localDB.formResponses.get(media.activityLocalId)
      let legacyOwner: { entity_id?: string; professional_id?: string } = {}
      if (!parent && (!media.entityId || !media.professionalId)) {
        const activity = await localDB.activities.get(media.activityLocalId)
        if (activity) legacyOwner = JSON.parse(activity.data)
      }
      const owner = {
        entityId: media.entityId || parent?.entityId || legacyOwner.entity_id,
        professionalId: media.professionalId || parent?.professionalId || legacyOwner.professional_id,
      }
      if (!owner.entityId || !owner.professionalId) throw new BackendError('No se pudo determinar el propietario de esta evidencia. Se conserva en el dispositivo para revisión.', 422)
      if (parent && (parent.entityId !== owner.entityId || parent.professionalId !== owner.professionalId)) throw new BackendError('La evidencia no coincide con el propietario de su captura. Se conserva para revisión.', 422)
      const upload = await storage.createFile(bucket, media.id, media.file, { entityId: owner.entityId, professionalId: owner.professionalId })
      if (owner.entityId && owner.professionalId) {
        const checksum = media.sha256 || await sha256Blob(media.file)
        try {
          await databases.createDocument(DATABASE_ID, COLLECTION_IDS.EVIDENCE_FILES, media.id, {
            entity_id: owner.entityId,
            local_id: media.id,
            parent_type: media.parentType || (parent ? 'form_response' : 'other'),
            parent_local_id: media.activityLocalId,
            field_id: media.answerFieldId || null,
            bucket_id: bucket,
            storage_path: upload.$id,
            media_type: media.mediaType || (bucket === BUCKET_IDS.SIGNATURES ? 'signature' : bucket === BUCKET_IDS.FIELD_AUDIO ? 'audio' : bucket === BUCKET_IDS.EXPORTS ? 'document' : 'photo'),
            mime_type: media.mimeType || media.file.type || 'application/octet-stream',
            size_bytes: media.file.size,
            sha256: checksum,
            captured_at: media.capturedAt || new Date().toISOString(),
            created_by: owner.professionalId,
          })
        } catch (manifestError) {
          if (!isDuplicate(manifestError)) throw manifestError
        }
      }
      await localDB.mediaQueue.update(media.id, { status: 'uploaded', remotePath: upload.$id, entityId: owner.entityId, professionalId: owner.professionalId })
    } catch (error) {
      const attempts = (media.retryCount || 0) + 1
      const message = errorMessage(error)
      await localDB.mediaQueue.update(media.id, {
        retryCount: attempts,
        status: 'pending',
        lastError: message,
      })
      // Original filenames can contain personal data from a previous account.
      errors.push(`Evidencia pendiente: ${message}`)
    }
  }
  return errors
}

async function uploadedMedia(parentLocalId: string): Promise<LocalMedia[]> {
  return localDB.mediaQueue.where('activityLocalId').equals(parentLocalId).filter(item => item.status === 'uploaded').toArray()
}

async function hasUnresolvedMedia(parentLocalId: string) {
  return (await localDB.mediaQueue
    .where('activityLocalId')
    .equals(parentLocalId)
    .filter(item => item.status !== 'uploaded')
    .count()) > 0
}

async function syncActivities(): Promise<string[]> {
  const errors: string[] = []
  const pending = await localDB.activities.filter(item => item.status !== 'synced').toArray()
  for (const activity of pending) {
    try {
      if (await hasUnresolvedMedia(activity.localId)) continue
      const payload = JSON.parse(activity.data)
      const media = await uploadedMedia(activity.localId)
      const photo = media.find(item => item.bucketId !== BUCKET_IDS.SIGNATURES)
      const signature = media.find(item => item.bucketId === BUCKET_IDS.SIGNATURES)
      if (photo?.remotePath) payload.photo_url = photo.remotePath
      if (signature?.remotePath) payload.beneficiary_signature_url = signature.remotePath

      try {
        await databases.createDocument(DATABASE_ID, COLLECTION_IDS.ACTIVITIES, ID.unique(), payload)
      } catch (error) {
        if (!isDuplicate(error)) throw error
      }

      if (activity.familyUpdate && activity.familyId) {
        await databases.updateDocument(
          DATABASE_ID,
          COLLECTION_IDS.FAMILIES,
          activity.familyId,
          JSON.parse(activity.familyUpdate),
        )
      }
      await localDB.activities.update(activity.localId, { status: 'synced' })
    } catch (error) {
      const attempts = (activity.retryCount || 0) + 1
      await localDB.activities.update(activity.localId, {
        retryCount: attempts,
        status: 'pending',
      })
      errors.push(`Actividad pendiente: ${errorMessage(error)}`)
    }
  }
  return errors
}

async function syncFormResponses(): Promise<string[]> {
  const errors: string[] = []
  const pending = await localDB.formResponses.where('status').equals('completed').toArray()
  for (const response of pending) {
    try {
      if (await hasUnresolvedMedia(response.localId)) continue
      const answers = structuredClone(response.answers)
      const media = await uploadedMedia(response.localId)
      for (const item of media) {
        if (item.answerFieldId && item.remotePath) answers[item.answerFieldId] = item.remotePath
      }
      const metadata = answers._metadata || {}
      const payload = {
        form_id: response.formId,
        professional_id: response.professionalId,
        entity_id: response.entityId,
        family_id: response.familyId || null,
        municipality_id: response.municipalityId || null,
        local_id: response.localId,
        answers,
        answers_json: JSON.stringify(answers),
        latitude: metadata.lat ?? metadata.latitude ?? null,
        longitude: metadata.lng ?? metadata.longitude ?? null,
        status: 'synced',
        captured_at: metadata.capturedAt ? new Date(metadata.capturedAt).toISOString() : new Date(response.createdAt).toISOString(),
        form_version: response.formVersion || 1,
        accuracy_m: response.geo?.accuracyM ?? metadata.accuracyM ?? null,
        altitude_m: response.geo?.altitudeM ?? metadata.altitudeM ?? null,
        location_provider: response.geo?.provider ?? metadata.provider ?? null,
        device_timestamp: response.geo?.deviceTimestamp ?? metadata.deviceTimestamp ?? null,
        mocked_signal: response.geo?.mockedSignal ?? metadata.mockedSignal ?? null,
        geo_quality_status: response.geo?.qualityStatus ?? metadata.geoQualityStatus ?? 'unknown',
        geo_quality_notes: response.geo?.qualityNotes ?? metadata.geoQualityNotes ?? null,
        original_latitude: response.geo?.originalLatitude ?? metadata.lat ?? metadata.latitude ?? null,
        original_longitude: response.geo?.originalLongitude ?? metadata.lng ?? metadata.longitude ?? null,
      }
      try {
        await databases.createDocument(DATABASE_ID, COLLECTION_IDS.FORM_RESPONSES, ID.unique(), payload)
      } catch (error) {
        if (!isDuplicate(error)) throw error
      }
      await localDB.formResponses.update(response.localId, {
        status: 'synced',
        updatedAt: Date.now(),
        lastError: '',
      })
    } catch (error) {
      const message = errorMessage(error)
      await localDB.formResponses.update(response.localId, {
        retryCount: (response.retryCount || 0) + 1,
        lastError: message,
        updatedAt: Date.now(),
      })
      errors.push(`Formulario pendiente: ${message}`)
    }
  }
  return errors
}

async function runSyncQueue(): Promise<SyncResult> {
  const store = useSyncStore.getState()
  if (!(await isOnline())) {
    store.setStatus('offline')
    const count = await refreshPendingCount()
    return { pendingCount: count, synced: count === 0, errors: count > 0 ? ['Sin conexión. Los registros siguen protegidos en este dispositivo.'] : [] }
  }

  store.setStatus('syncing')
  const errors: string[] = []
  try {
    if(import.meta.env?.VITE_CONTROL_G_BACKEND==='native') {
      errors.push(...await syncNativeCaptures())
    } else {
      errors.push(...await syncLegacyQueue())
      errors.push(...await syncMediaQueue())
      errors.push(...await syncActivities())
      errors.push(...await syncFormResponses())
    }
  } catch (error) {
    errors.push(errorMessage(error))
  }

  const count = await pendingCount()
  if (count === 0) store.setSyncComplete()
  else {
    store.setPendingCount(count)
    store.setStatus(errors.length > 0 ? 'error' : 'offline')
  }
  return { pendingCount: count, synced: count === 0, errors }
}

export function processSyncQueue(): Promise<SyncResult> {
  if (activeSync) return activeSync
  activeSync = runSyncQueue().finally(() => { activeSync = null })
  return activeSync
}

export function getCachedFamilies(entityId?: string): any[] {
  if (!entityId) return []
  try { return JSON.parse(localStorage.getItem(`cg_families_${entityId}`) || '[]') }
  catch { return [] }
}

export function getCachedForms(entityId?: string): any[] {
  if (!entityId) return []
  try { return JSON.parse(localStorage.getItem(`cg_forms_${entityId}`) || '[]') }
  catch { return [] }
}

export function getCachedFormAssignments(entityId?: string, professionalId?: string): any[] {
  if (!entityId || !professionalId) return []
  try {
    const assignments = JSON.parse(localStorage.getItem(`cg_form_assignments_${entityId}_${professionalId}`) || '[]')
    return Array.isArray(assignments) ? assignments.filter(assignmentIsCurrent) : []
  }
  catch { return [] }
}

function assignmentIsCurrent(assignment: any) {
  const now = Date.now()
  return assignment.status === 'active'
    && (!assignment.starts_at || new Date(assignment.starts_at).getTime() <= now)
    && (!assignment.ends_at || new Date(assignment.ends_at).getTime() >= now)
}

export async function updateLocalCache(entityId?: string, professionalId?: string, role?: string) {
  if (!(await isOnline()) || !entityId) return
  try {
    if(import.meta.env?.VITE_CONTROL_G_BACKEND==='native') {
      if(role!=='professional'||!professionalId) return
      const { loadNativeFieldPackage } = await import('./native-client')
      const pack=await loadNativeFieldPackage()
      if(pack.entity?.id!==entityId||pack.assignments.some(item=>item.professional_id!==professionalId||item.entity_id!==entityId)||pack.forms.some(item=>item.entity_id!==entityId)||pack.families.some(item=>item.entity_id!==entityId||item.professional_id!==professionalId)||pack.municipalities.some(item=>item.entity_id!==entityId)) throw new Error('Paquete de campo no corresponde a esta sesión.')
      localStorage.setItem(`cg_operation_profile_${entityId}`,JSON.stringify(organizationCacheValue(pack.entity)))
      localStorage.setItem(`cg_form_assignments_${entityId}_${professionalId}`,JSON.stringify(pack.assignments))
      localStorage.setItem(`cg_families_${entityId}`,JSON.stringify(pack.families))
      localStorage.setItem(`cg_municipalities_${entityId}`,JSON.stringify(pack.municipalities))
      localStorage.setItem(`cg_forms_${entityId}`,JSON.stringify(pack.forms))
      return
    }
    const [families, municipalities, entity] = await Promise.all([
      databases.listDocuments(DATABASE_ID, COLLECTION_IDS.FAMILIES, [
        Query.equal('entity_id', entityId), Query.limit(2000),
      ]),
      databases.listDocuments(DATABASE_ID, COLLECTION_IDS.ENTITY_MUNICIPALITIES, [
        Query.equal('entity_id', entityId), Query.limit(500),
      ]),
      databases.getDocument(DATABASE_ID, COLLECTION_IDS.ENTITIES, entityId).catch(() => null),
    ])
    if (entity) localStorage.setItem(`cg_operation_profile_${entityId}`, JSON.stringify(organizationCacheValue(entity)))

    let formDocuments: any[] = []
    if (role === 'professional' && professionalId) {
      const assignmentResult = await databases.listDocuments(DATABASE_ID, COLLECTION_IDS.FORM_ASSIGNMENTS, [
        Query.equal('entity_id', entityId),
        Query.equal('professional_id', professionalId),
        Query.equal('status', 'active'),
        Query.limit(500),
      ])
      const assignments = assignmentResult.documents.filter(assignmentIsCurrent)
      const assignedIds = assignments.map((assignment: any) => assignment.form_id)
      if (assignedIds.length > 0) {
        const forms = await databases.listDocuments(DATABASE_ID, COLLECTION_IDS.FORMS, [
          Query.equal('$id', assignedIds),
          Query.equal('status', 'published'),
          Query.limit(500),
        ])
        formDocuments = forms.documents
      }
      localStorage.setItem(`cg_form_assignments_${entityId}_${professionalId}`, JSON.stringify(assignments))
    } else {
      const forms = await databases.listDocuments(DATABASE_ID, COLLECTION_IDS.FORMS, [
        Query.equal('entity_id', [entityId, 'global']), Query.equal('status', 'published'), Query.limit(500),
      ])
      formDocuments = forms.documents
    }

    localStorage.setItem(`cg_families_${entityId}`, JSON.stringify(families.documents))
    localStorage.setItem(`cg_municipalities_${entityId}`, JSON.stringify(municipalities.documents))
    localStorage.setItem(`cg_forms_${entityId}`, JSON.stringify(formDocuments))
  } catch {
    // Keep the previous cache; losing connectivity must never erase field data.
  }
}

export function getQueueCount(): number {
  return useSyncStore.getState().pendingCount
}
