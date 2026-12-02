import { readdir,lstat,readFile } from 'node:fs/promises'
import { join,relative } from 'node:path'
import { createHash } from 'node:crypto'
import type { PoolClient } from 'pg'

const root='/run/controlg-storage/files'
async function filesUnder(directory:string):Promise<string[]> {
  const entries=await readdir(directory,{withFileTypes:true})
  const files:string[]=[]
  for(const entry of entries) {
    const child=join(directory,entry.name)
    if(entry.isDirectory()) files.push(...await filesUnder(child))
    else if(entry.isFile()) files.push(child)
    else throw new Error('Unexpected restored file type')
  }
  return files
}
interface LegacyObject { id:string; bucket:string; path:string; version:string; size:string; mime:string; entity:string; account:string; manifest:string|null; manifestSha:string|null; manifestSize:string|null }
export async function importRestoredEvidence(db:PoolClient) {
  const marker=await lstat('/run/controlg-storage/RESTORED_VERIFIED')
  if(!marker.isFile()) throw new Error('Storage restore not verified')
  const files=await filesUnder(root),matched=new Set<string>()
  await db.query('BEGIN')
  try {
    const objects=await db.query<LegacyObject>(`SELECT o.id::text,o.bucket_id as bucket,o.name as path,o.version::text,o.metadata->>'size' as size,o.metadata->>'mimetype' as mime,p.entity_id as entity,p.user_id::text as account,e.id as manifest,e.sha256 as "manifestSha",e.size_bytes::text as "manifestSize" FROM storage.objects o LEFT JOIN public.user_profiles p on p.entity_id=split_part(o.name,'/',1) and p.user_id::text=split_part(o.name,'/',2) LEFT JOIN public.evidence_files e on e.bucket_id=o.bucket_id and e.storage_path=o.name ORDER BY o.id`)
    let manifests=0
    for(const o of objects.rows) {
      if(!o.entity||!o.account||!o.version||!['field-photos','field-audio','signatures','exports'].includes(o.bucket)||!o.path||o.path.split('/').some(s=>s===''||s==='.'||s==='..')||!/^(image\/(jpeg|png|webp)|application\/pdf|audio\/(webm|mp4|mpeg|ogg|wav|x-wav))$/.test(o.mime)) throw new Error('Unsupported historical object')
      const suffix=`/${o.bucket}/${o.path}/${o.version}`
      const candidates=files.filter(file=>`/${relative(root,file)}`.endsWith(suffix))
      if(candidates.length!==1||matched.has(candidates[0]!)) throw new Error('Storage object has no unique file')
      const file=candidates[0]!,stat=await lstat(file),size=Number(o.size)
      if(!Number.isSafeInteger(size)||size<=0||size>26214400||stat.size!==size||!stat.isFile()) throw new Error('Historical object size mismatch')
      const bytes=await readFile(file),sha=createHash('sha256').update(bytes).digest('hex')
      if(o.manifest&&(o.manifestSha!==sha||Number(o.manifestSize)!==size)) throw new Error('Historical evidence checksum mismatch')
      if(o.manifest) manifests++
      const inserted=await db.query(`INSERT INTO control_auth.legacy_evidence_bytes(storage_object_id,manifest_id,entity_id,account_id,bucket,path,mime_type,sha256,bytes) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(storage_object_id) DO NOTHING`,[o.id,o.manifest,o.entity,o.account,o.bucket,o.path,o.mime,sha,bytes])
      if(inserted.rowCount===0) {
        const existing=await db.query<{matches:boolean}>(`SELECT manifest_id IS NOT DISTINCT FROM $2::text AND entity_id=$3 AND account_id=$4::uuid AND bucket=$5 AND path=$6 AND mime_type=$7 AND sha256=$8 AND bytes=$9::bytea AS matches FROM control_auth.legacy_evidence_bytes WHERE storage_object_id=$1`,[o.id,o.manifest,o.entity,o.account,o.bucket,o.path,o.mime,sha,bytes])
        if(!existing.rows[0]?.matches) throw new Error('Restored file differs from existing native copy')
      }
      matched.add(file)
    }
    if(matched.size!==files.length||matched.size!==objects.rowCount) throw new Error('Unmatched restored file')
    await db.query('COMMIT')
    console.log(JSON.stringify({status:'LEGACY_EVIDENCE_IMPORTED',files:matched.size,originalManifests:manifests,storagePathsPreserved:true}))
  } catch(error) {await db.query('ROLLBACK');throw error}
}
