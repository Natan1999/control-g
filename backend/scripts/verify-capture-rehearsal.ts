import { randomUUID, randomBytes, createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import type { PoolClient } from 'pg'
import { captureSchema } from '../src/capture.js'
import { hash } from 'bcryptjs'

// Exercise the actual restored schema and restricted runtime role. Everything
// inserted is synthetic and rolled back, even on failure. Never run on the source.
export async function verifyCaptureRehearsal(db:PoolClient) {
  const tenant=randomUUID(), otherTenant=randomUUID(), form=randomUUID(), unassigned=randomUUID(), local=randomUUID(), photo=randomUUID(), layer=randomUUID()
  const professional=randomUUID(), coordinator=randomUUID(), other=randomUUID(), admin=randomUUID()
  const fieldToken=randomBytes(32), coordToken=randomBytes(32), otherToken=randomBytes(32), adminToken=randomBytes(32), weakAdminToken=randomBytes(32)
  const definition=JSON.stringify([{id:'p1',title:'Synthetic',fields:[{id:'note',type:'text'},{id:'photo',type:'photo'}]}])
  await db.query('BEGIN')
  try {
    const guard=await db.query<{safe:boolean}>(`SELECT current_database()='control_g_rehearsal_20261202' AND NOT (data_verified AND files_verified AND authorization_verified AND client_compatibility_verified) AS safe FROM control_auth.migration_gate WHERE singleton`)
    assert.equal(guard.rows[0]?.safe,true)
    for(const id of [tenant,otherTenant]) await db.query(`INSERT INTO public.entities(id,name,contract_number,department,period_start,period_end,require_mfa_for_privileged) VALUES($1,'Native rehearsal fixture',$1,'Fixture',current_date-1,current_date+1,false)`,[id])
    for(const [id,entity,role,token] of [[professional,tenant,'professional',fieldToken],[coordinator,tenant,'coordinator',coordToken],[other,otherTenant,'coordinator',otherToken],[admin,null,'admin',adminToken]] as const) {
      const email=`${id}@native-fixture.invalid`
      await db.query(`INSERT INTO auth.users(instance_id,id,aud,role,email,encrypted_password,email_confirmed_at,confirmation_token,recovery_token,email_change_token_new,email_change,raw_app_meta_data,raw_user_meta_data,created_at,updated_at,phone_change,phone_change_token,email_change_token_current,email_change_confirm_status,reauthentication_token,is_sso_user,is_anonymous) VALUES('00000000-0000-0000-0000-000000000000',$1,'authenticated','authenticated',$2,'',now(),'','','','','{}','{}',now(),now(),'','','',0,'',false,false)`,[id,email])
      await db.query(`INSERT INTO public.user_profiles(user_id,entity_id,full_name,email,role,status,must_change_password) VALUES($1,$2,'Synthetic account',$3,$4,'active',false)`,[id,entity,email,role])
      await db.query(`INSERT INTO control_auth.sessions(token_hash,account_id,aal,expires_at) VALUES($1,$2,$3,now()+interval '10 minutes')`,[token,id,role==='admin'?2:1])
    }
    await db.query("INSERT INTO control_auth.sessions(token_hash,account_id,aal,expires_at) VALUES($1,$2,1,now()+interval '10 minutes')",[weakAdminToken,admin])
    for(const id of [form,unassigned]) await db.query(`INSERT INTO public.forms(id,entity_id,title,type,definition,status) VALUES($1,$2,'Synthetic form','ex_ante',$3,'published')`,[id,tenant,definition])
    await db.query(`INSERT INTO public.form_assignments(entity_id,form_id,professional_id,starts_at) VALUES($1,$2,$3,now()-interval '1 hour')`,[tenant,form,professional])
    await db.query(`INSERT INTO public.map_layers(id,entity_id,name,geojson) VALUES($1,$2,'Synthetic geographic layer','{"type":"FeatureCollection","features":[]}'::jsonb)`,[layer,tenant])
    const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l2sAAAAASUVORK5CYII=','base64')
    const payload=captureSchema.parse({localId:local,formId:form,entityId:tenant,professionalId:professional,familyId:null,municipalityId:null,formVersion:1,capturedAt:new Date().toISOString(),latitude:10.4,longitude:-75.5,answers:{note:'Synthetic offline',photo:{pendingMediaId:photo}},media:[{id:photo,fieldId:'photo',mimeType:'image/png',sha256:createHash('sha256').update(png).digest('hex'),data:png.toString('base64')}]})
    await db.query('SET LOCAL ROLE control_g_runtime')
    const catalog=async(token:Buffer,resource:string)=>(await db.query<{value:any}>('SELECT control_auth.management_catalog($1,$2,100,0) AS value',[token,resource])).rows[0]?.value
    assert.equal(await catalog(fieldToken,'entities'),null)
    assert.equal(await catalog(coordToken,'user_profiles'),null)
    assert.equal(await catalog(weakAdminToken,'entities'),null)
    assert.equal(await catalog(adminToken,'unknown'),null)
    assert.ok(Array.isArray(await catalog(fieldToken,'country_profiles')))
    assert.ok((await catalog(adminToken,'entities')).some((e:{id:string})=>e.id===tenant))
    assert.ok((await catalog(adminToken,'forms')).some((f:{id:string})=>f.id===form))
    const editorial=async(token:Buffer,input:unknown)=>(await db.query<{value:any}>('SELECT control_auth.form_editorial($1,$2::jsonb) AS value',[token,JSON.stringify(input)])).rows[0]?.value
    const draftInput={action:'save',entityId:tenant,title:'Synthetic editorial draft',type:'ex_ante',definition}
    assert.equal(await editorial(fieldToken,draftInput),null)
    assert.equal(await editorial(otherToken,draftInput),null)
    const draft=await editorial(coordToken,draftInput)
    assert.equal(draft.status,'draft')
    const editorialList=async(token:Buffer)=>(await db.query<{value:any}>('SELECT control_auth.editorial_catalog($1,$2,100,0) AS value',[token,'form_change_requests'])).rows[0]?.value
    assert.ok((await editorialList(coordToken)).some((change:{id:string})=>change.id===draft.change_id))
    assert.equal((await editorialList(otherToken)).some((change:{id:string})=>change.id===draft.change_id),false)
    assert.equal(await editorialList(fieldToken),null)
    const transition={action:'transition',changeId:draft.change_id}
    assert.equal(await editorial(otherToken,{...transition,status:'in_review'}),null)
    assert.equal((await editorial(coordToken,{...transition,status:'in_review'})).status,'in_review')
    assert.equal((await editorial(adminToken,{...transition,status:'approved'})).status,'approved')
    assert.equal((await editorial(coordToken,{...transition,status:'published'})).status,'published')
    // A real restored PostgreSQL transaction tests both private companies and
    // the pre-existing scoped account rules without leaving any new account.
    const organizationRequest=randomUUID(), organizationEmail=`${randomUUID()}@native-fixture.invalid`
    const entityInput={name:'Native synthetic company',contract_number:organizationRequest,department:'Fixture',country_code:'CO',entity_kind:'private_company',period_start:'2026-01-01',period_end:'2027-01-01',territories:[{id:'fixture',name:'Fixture'}],require_mfa_for_privileged:true,regional_settings:{entity_kind:'private_company'}}
    const accountsInput=[{key:'coordinator',email:organizationEmail,password:'Synthetic-only-fixture!2026',full_name:'Fixture coordinator',role:'coordinator'}]
    const provision=async(token:Buffer)=>(await db.query<{value:any}>('SELECT control_auth.provision_organization($1,$2,$3::jsonb,$4::jsonb,null) AS value',[token,organizationRequest,JSON.stringify(entityInput),JSON.stringify(accountsInput)])).rows[0]?.value
    assert.equal(await provision(coordToken),null)
    assert.equal(await provision(weakAdminToken),null)
    const created=await provision(adminToken)
    assert.equal(created.accounts.length,1)
    assert.equal((await provision(adminToken)).entity_id,created.entity_id)
    const teamEmail=`${randomUUID()}@native-fixture.invalid`
    const createTeam=async(token:Buffer,role:string,entity:string)=>(await db.query<{value:any}>('SELECT control_auth.create_team_account($1,$2,$3,$4,$5,$6) AS value',[token,teamEmail,'Synthetic-only-fixture!2026','Native fixture member',role,entity])).rows[0]?.value
    assert.equal(await createTeam(fieldToken,'professional',tenant),null)
    assert.equal(await createTeam(coordToken,'professional',otherTenant),null)
    assert.equal(await createTeam(coordToken,'coordinator',tenant),null)
    assert.equal(await createTeam(coordToken,'admin',tenant),null)
    const member=(await createTeam(coordToken,'professional',tenant)).user
    assert.equal(member.email,teamEmail)
    const memberToken=randomBytes(32),memberOtherToken=randomBytes(32)
    for(const token of [memberToken,memberOtherToken]) await db.query("INSERT INTO control_auth.sessions(token_hash,account_id,aal,expires_at) VALUES($1,$2,1,now()+interval '10 minutes')",[token,member.id])
    const old=(await db.query<{password_hash:string}>('SELECT password_hash FROM control_auth.active_accounts WHERE id=$1',[member.id])).rows[0]!.password_hash
    const next=await hash('Another-synthetic-only-fixture!2026',12)
    const changePassword=async(token:Buffer,oldHash:string)=>(await db.query<{changed:boolean}>('SELECT control_auth.change_own_password($1,$2,$3) AS changed',[token,oldHash,next])).rows[0]?.changed
    assert.equal(await changePassword(fieldToken,old),false)
    assert.equal(await changePassword(memberToken,old),true)
    assert.equal((await db.query<{revoked:boolean}>('SELECT revoked_at IS NOT NULL AS revoked FROM control_auth.sessions WHERE token_hash=$1',[memberOtherToken])).rows[0]?.revoked,true)
    const geo=async(token:Buffer,resource:string)=>(await db.query<{value:any}>('SELECT control_auth.territorial_catalog($1,$2,100,0,null) AS value',[token,resource])).rows[0]?.value
    assert.ok((await geo(coordToken,'map_layers')).some((item:{id:string})=>item.id===layer))
    assert.equal((await geo(otherToken,'map_layers')).some((item:{id:string})=>item.id===layer),false)
    assert.equal(await geo(fieldToken,'form_responses'),null)
    assert.ok(Array.isArray(await geo(fieldToken,'activities')))
    const aiQuota=async(token:Buffer,entity:string)=>(await db.query<{allowed:boolean}>('SELECT control_auth.reserve_form_ai($1,$2) AS allowed',[token,entity])).rows[0]?.allowed
    assert.equal(await aiQuota(fieldToken,tenant),false)
    assert.equal(await aiQuota(otherToken,tenant),false)
    assert.equal(await aiQuota(coordToken,tenant),true)
    const assignmentId=randomUUID()
    const assign=async(token:Buffer,input:unknown)=>(await db.query<{value:any}>('SELECT control_auth.mutate_assignment($1,$2::jsonb) AS value',[token,JSON.stringify(input)])).rows[0]?.value
    const assignment={resource:'form_assignments',operation:'create',id:assignmentId,data:{entity_id:tenant,form_id:draft.form_id,professional_id:professional,status:'active'}}
    assert.equal(await assign(fieldToken,assignment),null)
    assert.equal(await assign(otherToken,assignment),null)
    assert.equal((await assign(coordToken,assignment)).assigned_by,coordinator)
    const deactivate={resource:'form_assignments',operation:'update',id:assignmentId,data:{status:'inactive'}}
    assert.equal(await assign(otherToken,deactivate),null)
    assert.equal((await assign(coordToken,deactivate)).status,'inactive')
    const pack=(await db.query<{value:any}>('SELECT control_auth.field_package($1) AS value',[fieldToken])).rows[0]?.value
    assert.deepEqual(pack.forms.map((f:{id:string})=>f.id),[form])
    const submit=async (token:Buffer,input:unknown)=>(await db.query<{value:any}>('SELECT control_auth.capture_response($1,$2::jsonb) AS value',[token,JSON.stringify(input)])).rows[0]?.value
    assert.equal((await submit(fieldToken,{...payload,formId:unassigned})).error,'assignment')
    assert.equal((await submit(otherToken,payload)).error,'forbidden')
    const first=await submit(fieldToken,payload)
    assert.equal(first.status,'synced');assert.equal(first.duplicate,false)
    const again=await submit(fieldToken,payload)
    assert.equal(again.id,first.id);assert.equal(again.duplicate,true)
    assert.equal((await submit(fieldToken,{...payload,answers:{...payload.answers,note:'Changed'}})).error,'conflict')
    const responses=async (token:Buffer)=>(await db.query<{value:any[]}>('SELECT control_auth.responses_for_session($1,100,0) AS value',[token])).rows[0]?.value??[]
    assert.equal((await responses(coordToken)).filter(r=>r.local_id===local).length,1)
    assert.equal((await responses(otherToken)).length,0)
    const evidencePath=`${tenant}/${professional}/${photo}/native`
    const evidence=async(token:Buffer)=>(await db.query<{value:{data:string}|null}>('SELECT control_auth.read_native_evidence($1,$2,$3) AS value',[token,'field-photos',evidencePath])).rows[0]?.value
    assert.deepEqual(Buffer.from((await evidence(coordToken))!.data,'base64'),png)
    assert.equal(await evidence(otherToken),null)
    const review=async(token:Buffer)=>(await db.query<{value:any}>('SELECT control_auth.review_response($1,$2,$3,$4) AS value',[token,first.id,'approved',null])).rows[0]?.value
    assert.equal(await review(fieldToken),null);assert.equal(await review(otherToken),null)
    assert.equal((await review(coordToken)).status,'approved')
    assert.equal((await db.query<{value:any}>('SELECT control_auth.response_overview($1) AS value',[coordToken])).rows[0]?.value.approved,1)
    await db.query('RESET ROLE')
    const persisted=await db.query<{responses:string;files:string;bytes:Buffer;completed:number}>(`SELECT (select count(*) from public.form_responses where local_id=$1)::text as responses,(select count(*) from public.evidence_files where parent_local_id=$1)::text as files,(select bytes from control_auth.evidence_bytes where evidence_id=$2) as bytes,(select completed_count from public.form_assignments where form_id=$3 and professional_id=$4) as completed`,[local,photo,form,professional])
    const row=persisted.rows[0]!
    assert.equal(row.responses,'1');assert.equal(row.files,'1');assert.deepEqual(row.bytes,png);assert.equal(row.completed,1)
  } finally {await db.query('ROLLBACK')}
  const remaining=await db.query<{count:string}>('SELECT count(*)::text AS count FROM public.entities WHERE id IN ($1,$2)',[tenant,otherTenant])
  assert.equal(remaining.rows[0]?.count,'0')
  console.log(JSON.stringify({status:'CAPTURE_TRANSACTION_VERIFIED',synthetic:true,rollback:true,duplicate:false,coordination:true,tenantIsolation:true,evidenceIntegrity:true,managementCatalog:true,editorial:true,organizationProvisioning:true,territorialCatalog:true,assignments:true,passwordChange:true,aiQuota:true}))
}
