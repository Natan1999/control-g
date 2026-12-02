import { Capacitor, CapacitorHttp } from '@capacitor/core'
import type { LocalFormResponse, LocalMedia } from './dexie-db'

// Explicit rehearsal flag: never silently move existing clients to an
// incomplete backend or fall back to Supabase after a native write.
export const useNativeBackend = import.meta.env?.VITE_CONTROL_G_BACKEND === 'native'
const url = import.meta.env?.VITE_CONTROL_G_NATIVE_API_URL || ''
const localQa=import.meta.env?.VITE_CONTROL_G_NATIVE_QA==='true'&&url==='http://127.0.0.1:8765'

export class NativeApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) { super(message); this.name='NativeApiError' }
}

export async function nativeRequest<T>(path: string, method: 'GET'|'POST'='GET', body?: unknown): Promise<T> {
  if(!path.startsWith('/api/v1/')||path.includes('..')||path.includes('//')) throw new Error('Ruta de API no válida.')
  let status: number, data: any
  if(Capacitor.isNativePlatform()) {
    if(!localQa&&(!url || !/^https:\/\/[^/]+$/.test(url))) throw new Error('Configura un origen HTTPS para la API propia.')
    // Android uses its platform-managed HTTPS cookie jar. Keep the installed
    // WebView origin unchanged so the existing IndexedDB outbox survives.
    const response=await CapacitorHttp.request({url:`${url}${path}`,method,headers:{Origin:new URL(url).origin,'Content-Type':'application/json'},data:body,disableRedirects:true,connectTimeout:15000,readTimeout:60000,responseType:'json'})
    status=response.status; data=response.data
  } else {
    // Browser deployment must use a same-origin reverse proxy. No bearer
    // tokens or passwords are persisted into localStorage or IndexedDB.
    const response=await fetch(path,{method,credentials:'same-origin',redirect:'error',cache:'no-store',headers:body?{'Content-Type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(60000)})
    status=response.status; data=await response.json().catch(()=>null)
  }
  if(status<200||status>=300) throw new NativeApiError(data?.error||'No fue posible conectar con el backend propio.',status,data?.code)
  return data as T
}

export type NativeCaptureReceipt = {id:string;localId:string;status:'synced';duplicate:boolean}

type Row=Record<string,any>
export function decorateNativeRow(row:Row):Row {
  return {...row,$id:row.id,$createdAt:row.created_at,$updatedAt:row.updated_at}
}
export async function loadNativeFieldPackage() {
  const pack=await nativeRequest<{entity:Row;assignments:Row[];forms:Row[];families:Row[];municipalities:Row[];observations:Row[];team:Row[]}>('/api/v1/field/package')
  if(!pack?.entity || ![pack.assignments,pack.forms,pack.families,pack.municipalities,pack.observations,pack.team].every(Array.isArray)) throw new Error('Paquete de campo incompleto.')
  return {entity:decorateNativeRow(pack.entity),assignments:pack.assignments.map(decorateNativeRow),forms:pack.forms.map(decorateNativeRow),families:pack.families.map(decorateNativeRow),municipalities:pack.municipalities.map(decorateNativeRow),observations:pack.observations.map(decorateNativeRow),team:pack.team.map(decorateNativeRow)}
}

export async function createNativeCapturePayload(response: LocalFormResponse, media: LocalMedia[]) {
  if(response.status!=='completed') throw new Error('La captura todavía no está completa.')
  const answers=structuredClone(response.answers)
  const files=[]
  let total=0
  for(const item of [...media].sort((a,b)=>a.id.localeCompare(b.id))) {
    if(item.activityLocalId!==response.localId || (item.entityId && item.entityId!==response.entityId) || (item.professionalId && item.professionalId!==response.professionalId) || !item.answerFieldId) throw new Error('La evidencia no corresponde a la captura.')
    total+=item.file.size
    if(total>25*1024*1024) throw new Error('Las evidencias superan el límite del servidor; se conservan en el dispositivo.')
    const bytes=new Uint8Array(await item.file.arrayBuffer())
    const checksum=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),byte=>byte.toString(16).padStart(2,'0')).join('')
    if(item.sha256 && checksum!==item.sha256) throw new Error('La evidencia local no coincide con su huella; se conserva para revisión.')
    // Reconstruct the original durable marker even when the previous version
    // had already uploaded this file but had not confirmed the response.
    answers[item.answerFieldId]={pendingMediaId:item.id}
    let binary=''
    for(let i=0;i<bytes.length;i+=32768) binary+=String.fromCharCode(...bytes.subarray(i,i+32768))
    files.push({id:item.id,fieldId:item.answerFieldId,mimeType:(item.mimeType||item.file.type).split(';')[0],sha256:checksum,data:btoa(binary)})
  }
  const metadata=answers._metadata||{}
  return {localId:response.localId,formId:response.formId,entityId:response.entityId,professionalId:response.professionalId,familyId:response.familyId||null,municipalityId:response.municipalityId||null,formVersion:response.formVersion||1,answers,
    capturedAt:new Date(metadata.capturedAt||response.createdAt).toISOString(),latitude:metadata.lat??metadata.latitude??null,longitude:metadata.lng??metadata.longitude??null,
    accuracyM:response.geo?.accuracyM??metadata.accuracyM??null,altitudeM:response.geo?.altitudeM??metadata.altitudeM??null,locationProvider:response.geo?.provider??metadata.provider??null,deviceTimestamp:response.geo?.deviceTimestamp??metadata.deviceTimestamp??null,mockedSignal:response.geo?.mockedSignal??metadata.mockedSignal??null,geoQualityStatus:response.geo?.qualityStatus??metadata.geoQualityStatus??'unknown',geoQualityNotes:response.geo?.qualityNotes??metadata.geoQualityNotes??null,originalLatitude:response.geo?.originalLatitude??metadata.lat??metadata.latitude??null,originalLongitude:response.geo?.originalLongitude??metadata.lng??metadata.longitude??null,media:files}
}

export async function submitNativeCapture(response: LocalFormResponse,media: LocalMedia[]) {
  const receipt=await nativeRequest<NativeCaptureReceipt>('/api/v1/field/captures','POST',await createNativeCapturePayload(response,media))
  if(receipt?.localId!==response.localId||receipt?.status!=='synced'||typeof receipt.id!=='string'||!receipt.id) throw new Error('El servidor todavía no confirmó la captura.')
  return receipt
}
