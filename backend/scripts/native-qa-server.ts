import { createApp } from '../src/app.js'
import { hash } from 'bcryptjs'
import type { AuthRepository, Profile } from '../src/auth.js'
import type { CaptureInput } from '../src/capture.js'
import type { CaptureResult } from '../src/field.js'
import { randomUUID } from 'node:crypto'

// No production credentials, no database or network dependencies. This server
// exists only on loopback to exercise the real Android HTTP and IndexedDB UI.
const actor:Profile={id:'d43fa23a-f94b-4202-bc45-6f22c537ac09',email:'nativeqa@example.test',fullName:'Profesional de ensayo',role:'professional',entityId:'fixture-tenant'}
const passwordHash=await hash('ControlG-QA-Only-2026!',4)
const sessions=new Map<string,number>(), captures=new Map<string,{id:string;input:CaptureInput}>()
const auth:AuthRepository={
  account:async email=>email===actor.email?{...actor,passwordHash,mfaRequired:false}:null,
  verifyMfa:async()=>false,
  createSession:async(_id,digest,expiry)=>{sessions.set(digest.toString('hex'),expiry.getTime())},
  session:async digest=>(sessions.get(digest.toString('hex'))??0)>Date.now()?actor:null,
  revokeSession:async digest=>{sessions.delete(digest.toString('hex'))},ready:async()=>true,
}
const stamp=new Date().toISOString()
const entity={id:actor.entityId,name:'Ensayo Control G',department:'Bolívar',country_code:'CO',regional_settings:{entity_kind:'private_company',capture_unit:'record',organization_sector:'other'}}
const profile={id:'profile-fixture',user_id:actor.id,entity_id:actor.entityId,full_name:actor.fullName,email:actor.email,status:'active',role:'professional',created_at:stamp,updated_at:stamp}
const form={id:'fixture-form',entity_id:actor.entityId,title:'Visita QA sin conexión',type:'ex_ante',status:'published',v:1,version:1,created_at:stamp,updated_at:stamp,definition:JSON.stringify([{id:'page-1',title:'Visita de prueba',fields:[{id:'note',type:'text',label:'Nota de prueba',required:true},{id:'photo',type:'photo',label:'Evidencia de prueba',required:false}]}])}
const assignment={id:'fixture-assignment',entity_id:actor.entityId,professional_id:actor.id,form_id:form.id,status:'active',priority:3,completed_count:0,created_at:stamp,updated_at:stamp}
const app=await createApp({auth,origin:'http://127.0.0.1:8765',production:false,field:{
  assignedForms:async()=>[form],profile:async digest=>await auth.session(digest)?profile:null,
  package:async digest=>await auth.session(digest)?{entity,assignments:[assignment],forms:[form],families:[],municipalities:[],observations:[],team:[profile]}:null,
  capture:async(digest,input):Promise<CaptureResult>=>{
    if(!await auth.session(digest)||input.formId!==form.id) return {error:'assignment'}
    const prior=captures.get(input.localId)
    if(prior) return JSON.stringify(prior.input)===JSON.stringify(input)?{id:prior.id,localId:input.localId,status:'synced',duplicate:true}:{error:'conflict'}
    const id=randomUUID();captures.set(input.localId,{id,input})
    console.log(JSON.stringify({status:'QA_CAPTURE_RECEIVED',total:captures.size,media:input.media.length,coordinates:input.latitude!=null&&input.longitude!=null}))
    return {id,localId:input.localId,status:'synced',duplicate:false}
  },responses:async()=>[],
}})
await app.listen({host:'127.0.0.1',port:8765})
console.log('Native QA ready on loopback; synthetic data only')
