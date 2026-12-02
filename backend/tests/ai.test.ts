import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createNativeAi,type NativeAiService} from '../src/ai.js'
import {createApp} from '../src/app.js'
import {hashToken,type AuthRepository,type Profile} from '../src/auth.js'
import type {Pool} from 'pg'

test('native AI uses the shared provider schema and fails closed without a configured key',async()=>{
  const service=await createNativeAi({} as Pool,{})
  assert.deepEqual(service.providers(),[])
  assert.equal(service.parse({provider:'unknown'}).success,false)
  await assert.rejects(service.generate({provider:'gemini',entityId:'fixture'}),/PROVIDER_NOT_CONFIGURED/)
})

test('native AI requires coordinator or admin, scopes quota, and releases its local reservation',async t=>{
  const origin='https://controlg.example.test',coordToken='C'.repeat(43),fieldToken='D'.repeat(43)
  const coordinator:Profile={id:'coord',email:'coordinator@example.test',fullName:'Fixture',role:'coordinator',entityId:'fixture'}
  const field:Profile={...coordinator,id:'field',role:'professional'}
  const auth:AuthRepository={account:async()=>null,createSession:async()=>{},verifyMfa:async()=>false,revokeSession:async()=>{},ready:async()=>true,session:async digest=>digest.equals(hashToken(coordToken))?coordinator:digest.equals(hashToken(fieldToken))?field:null}
  const shared=await createNativeAi({} as Pool,{GEMINI_API_KEY:'synthetic-not-real',OPENROUTER_API_KEY:'synthetic-not-real'})
  let quota=0,generated=0,released=0
  const ai:NativeAiService={...shared,reserveLocal:()=>()=>{released++},reserveQuota:async(digest,entity)=>{assert.ok(digest.equals(hashToken(coordToken)));assert.equal(entity,'fixture');quota++;return true},generate:async input=>{generated++;return {provider:input.provider,draft:{title:'Synthetic'}}}}
  const app=await createApp({auth,ai,origin,production:true})
  t.after(()=>app.close())
  const fixture={entityId:'fixture',provider:'gemini',mode:'create',prompt:'Crear cinco preguntas ficticias de operación comercial',countryCode:'CO',language:'es',questionCount:5,privacyConfirmed:true}
  const send=(token:string,input:unknown)=>app.inject({method:'POST',url:'/api/v1/forms/ai',headers:{origin,cookie:`__Host-cg_session=${token}`},payload:input as Record<string,unknown>})
  assert.equal((await send(fieldToken,fixture)).statusCode,403)
  assert.equal((await send(coordToken,{...fixture,entityId:'other'})).statusCode,403)
  assert.equal((await send(coordToken,{...fixture,provider:'openai'})).statusCode,503)
  assert.equal(quota,0)
  assert.equal((await send(coordToken,fixture)).statusCode,200)
  assert.equal((await send(coordToken,{...fixture,provider:'openrouter'})).statusCode,200)
  assert.equal(quota,2);assert.equal(generated,2);assert.equal(released,2)
})
