import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { hash } from 'bcryptjs'
import { captureSchema, type CaptureInput } from '../src/capture.js'
import { createApp } from '../src/app.js'
import type { AuthRepository, Profile } from '../src/auth.js'
import type { CaptureResult } from '../src/field.js'

const origin='https://controlg.example.test', password='Synthetic-Password-2026!'
const actor:Profile={id:'d43fa23a-f94b-4202-bc45-6f22c537ac09',email:'field@example.test',fullName:'Synthetic Field',role:'professional',entityId:'fixture-tenant'}
const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l2sAAAAASUVORK5CYII=','base64')
const mediaId='994dfa02-1401-4e10-b5b3-065f4d5e3d72'
const capture={localId:'offline-visit',formId:'assigned-form',entityId:actor.entityId,professionalId:actor.id,familyId:null,municipalityId:null,formVersion:1,capturedAt:'2026-12-02T12:00:00.000Z',latitude:10.4,longitude:-75.5,answers:{note:'Ficticio',photo:{pendingMediaId:mediaId}},media:[{id:mediaId,fieldId:'photo',mimeType:'image/png',sha256:createHash('sha256').update(image).digest('hex'),data:image.toString('base64')}]}

test('validates evidence hash, mime signature, pairing and GPS without requiring connectivity metadata',()=>{
  assert.equal(captureSchema.safeParse(capture).success,true)
  assert.equal(captureSchema.safeParse({...capture,latitude:null}).success,false)
  assert.equal(captureSchema.safeParse({...capture,media:[]}).success,false)
  assert.equal(captureSchema.safeParse({...capture,media:[{...capture.media[0],sha256:'0'.repeat(64)}]}).success,false)
  assert.equal(captureSchema.safeParse({...capture,media:[{...capture.media[0],mimeType:'application/pdf'}]}).success,false)
  assert.equal(captureSchema.safeParse({...capture,media:[capture.media[0],capture.media[0]]}).success,false)
  assert.equal(captureSchema.safeParse({...capture,reviewed_by:actor.id}).success,false)
  assert.equal(captureSchema.safeParse({...capture,latitude:null,longitude:null}).success,true)
})

test('native capture route authenticates before writing and only acknowledges matching durable receipts',async t=>{
  const passwordHash=await hash(password,4), sessions=new Set<string>(), writes=new Map<string,CaptureInput>()
  let calls=0
  const auth:AuthRepository={account:async email=>email===actor.email?{...actor,passwordHash,mfaRequired:false}:null,verifyMfa:async()=>false,createSession:async(_id,digest)=>{sessions.add(digest.toString('hex'))},session:async digest=>sessions.has(digest.toString('hex'))?actor:null,revokeSession:async digest=>{sessions.delete(digest.toString('hex'))},ready:async()=>true}
  const app=await createApp({auth,origin,production:true,field:{assignedForms:async()=>[],capture:async(_digest,input):Promise<CaptureResult>=>{
    calls++
    const previous=writes.get(input.localId)
    if(previous&&JSON.stringify(previous)!==JSON.stringify(input)) return {error:'conflict'}
    writes.set(input.localId,input)
    return {id:'server-record',localId:input.localId,status:'synced',duplicate:Boolean(previous)}
  }}})
  t.after(()=>app.close())
  const route='/api/v1/field/captures'
  assert.equal((await app.inject({method:'POST',url:route,headers:{origin},payload:capture})).statusCode,401)
  const login=await app.inject({method:'POST',url:'/api/v1/auth/login',headers:{origin},payload:{email:actor.email,password}})
  const cookie=String(login.headers['set-cookie']).split(';')[0]!
  const send=(payload:unknown)=>app.inject({method:'POST',url:route,headers:{origin,cookie,'content-type':'application/json'},payload:JSON.stringify(payload)})
  assert.equal((await send({...capture,entityId:'other-tenant'})).statusCode,403)
  assert.equal((await send({...capture,media:[]})).statusCode,422)
  assert.equal(calls,0)
  const first=await send(capture);assert.equal(first.statusCode,201);assert.equal(first.json().localId,capture.localId)
  const retry=await send(capture);assert.equal(retry.statusCode,200);assert.equal(retry.json().duplicate,true)
  assert.equal((await send({...capture,answers:{...capture.answers,note:'Changed'}})).statusCode,409)
  assert.equal(writes.size,1)
})
