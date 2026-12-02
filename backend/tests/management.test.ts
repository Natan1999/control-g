import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApp } from '../src/app.js'
import { hashToken, type AuthRepository, type Profile } from '../src/auth.js'

test('management catalog requires a valid role, restricts resource names and page size',async t=>{
  const adminToken='A'.repeat(43), fieldToken='B'.repeat(43)
  const admin:Profile={id:'admin',email:'admin@example.test',fullName:'Fixture admin',role:'admin',entityId:null}
  const field:Profile={id:'field',email:'field@example.test',fullName:'Fixture field',role:'professional',entityId:'tenant'}
  const auth:AuthRepository={account:async()=>null,createSession:async()=>{},verifyMfa:async()=>false,revokeSession:async()=>{},ready:async()=>true,session:async digest=>digest.equals(hashToken(adminToken))?admin:digest.equals(hashToken(fieldToken))?field:null}
  const calls:unknown[][]=[]
  const app=await createApp({auth,production:true,origin:'https://controlg.example.test',field:{assignedForms:async()=>[],managementCatalog:async(digest,resource,limit,offset)=>{
    calls.push([digest,resource,limit,offset]); return [{id:'synthetic'}]
  },formEditorial:async(digest,input)=>{calls.push([digest,input]);return {status:'draft'}},territorialCatalog:async()=>[],createTeamAccount:async()=>({user:{id:'fixture'}}),provisionOrganization:async()=>({entity_id:'fixture'}),mutateAssignment:async()=>({id:'fixture',status:'active'})}})
  t.after(()=>app.close())
  const get=(resource:string,token?:string,query='')=>app.inject({method:'GET',url:`/api/v1/management/catalog/${resource}${query}`,headers:token?{cookie:`__Host-cg_session=${token}`}:{}})
  assert.equal((await get('entities')).statusCode,401)
  assert.equal((await get('entities',fieldToken)).statusCode,403)
  assert.equal((await get('user_profiles',fieldToken)).statusCode,403)
  assert.equal((await get('auth.users',adminToken)).statusCode,400)
  assert.equal((await get('entities',adminToken,'?limit=101')).statusCode,400)
  assert.equal((await get('entities',adminToken,'?entity_id=other')).statusCode,400)
  assert.equal(calls.length,0)
  const result=await get('entities',adminToken,'?limit=10&offset=20')
  assert.equal(result.statusCode,200)
  assert.deepEqual(result.json(),{items:[{id:'synthetic'}],limit:10,offset:20})
  assert.equal(result.headers['cache-control'],'no-store')
  assert.deepEqual(calls[0],[hashToken(adminToken),'entities',10,20])
  assert.equal((await get('country_profiles',fieldToken)).statusCode,200)
  const send=(token:string,input:unknown)=>app.inject({method:'POST',url:'/api/v1/management/forms/editorial',headers:{origin:'https://controlg.example.test',cookie:`__Host-cg_session=${token}`},payload:input as Record<string,unknown>})
  const draft={action:'save',entityId:'fixture',title:'Fixture form',type:'ex_ante',definition:'[]'}
  assert.equal((await send(fieldToken,draft)).statusCode,403)
  assert.equal((await send(adminToken,{...draft,actorId:'other'})).statusCode,422)
  assert.equal((await send(adminToken,draft)).statusCode,200)
  const geo=(resource:string,token:string,query='')=>app.inject({method:'GET',url:`/api/v1/geo/catalog/${resource}${query}`,headers:{cookie:`__Host-cg_session=${token}`}})
  assert.equal((await geo('form_responses',fieldToken)).statusCode,403)
  assert.equal((await geo('jurisdictions',fieldToken)).statusCode,400)
  assert.equal((await geo('jurisdictions',fieldToken,'?countryProfileId=test')).statusCode,200)
  assert.equal((await geo('activities',fieldToken,'?entity_id=other')).statusCode,400)
  const teamInput={email:'fixture@example.test',password:'Synthetic-only-test!2026',full_name:'Fixture',role:'professional',entityId:'test'}
  const team=(token:string,payload:unknown)=>app.inject({method:'POST',url:'/api/v1/management/team',headers:{origin:'https://controlg.example.test',cookie:`__Host-cg_session=${token}`},payload:payload as Record<string,unknown>})
  assert.equal((await team(fieldToken,teamInput)).statusCode,403)
  assert.equal((await team(adminToken,{...teamInput,role:'admin'})).statusCode,422)
  assert.equal((await team(adminToken,teamInput)).statusCode,201)
  const assign=(token:string,payload:unknown)=>app.inject({method:'POST',url:'/api/v1/management/assignments',headers:{origin:'https://controlg.example.test',cookie:`__Host-cg_session=${token}`},payload:payload as Record<string,unknown>})
  const assignment={resource:'form_assignments',operation:'create',id:'fixture',data:{entity_id:'fixture',form_id:'form',professional_id:'97484087-a454-467e-b63e-360a6571fce1',status:'active'}}
  assert.equal((await assign(fieldToken,assignment)).statusCode,403)
  assert.equal((await assign(adminToken,{...assignment,data:{...assignment.data,assigned_by:'another'}})).statusCode,422)
  assert.equal((await assign(adminToken,assignment)).statusCode,200)
})
