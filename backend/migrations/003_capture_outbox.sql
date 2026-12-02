-- Additive native capture transaction; existing source/imported rows remain untouched.
begin;
create table control_auth.capture_receipts (
  local_id text primary key references public.form_responses(local_id) on delete restrict,
  account_id uuid not null references auth.users(id) on delete restrict,
  entity_id text not null references public.entities(id) on delete restrict,
  request_sha256 bytea not null check (octet_length(request_sha256)=32),
  created_at timestamptz not null default now()
);
create table control_auth.evidence_bytes (
  evidence_id text primary key references public.evidence_files(id) on delete cascade,
  bytes bytea not null check (octet_length(bytes)>0 and octet_length(bytes)<=26214400)
);
revoke all on control_auth.capture_receipts,control_auth.evidence_bytes from public;

create function control_auth.capture_response(p_token_hash bytea,p_capture jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,control_auth as $$
declare
  actor record;
  existing record;
  media_item jsonb;
  payload_hash bytea;
  response_id text;
  local_key text := p_capture->>'localId';
  form_key text := p_capture->>'formId';
  assigned_version integer := (p_capture->>'formVersion')::integer;
  capture_time timestamptz := (p_capture->>'capturedAt')::timestamptz;
  result_answers jsonb := p_capture->'answers';
  media_bytes bytea;
  media_total bigint := 0;
  media_id text;
  media_field text;
  mime text;
  bucket text;
  kind text;
  path text;
  instrument jsonb;
  field_type text;
begin
  select a.id,a.entity_id into actor from control_auth.sessions s join control_auth.active_accounts a on a.id=s.account_id
  where s.token_hash=p_token_hash and s.revoked_at is null and s.expires_at>now()
    and (not a.mfa_required or s.aal=2) and a.role='professional';
  if not found or actor.entity_id is null or actor.entity_id is distinct from p_capture->>'entityId'
    or actor.id::text is distinct from p_capture->>'professionalId' then
    return jsonb_build_object('error','forbidden');
  end if;
  if local_key is null or length(local_key)>200 or capture_time is null or capture_time>now()+interval '5 minutes'
    or jsonb_typeof(result_answers) is distinct from 'object' or jsonb_typeof(p_capture->'media') is distinct from 'array'
    or jsonb_array_length(p_capture->'media')>20 then return jsonb_build_object('error','invalid'); end if;

  -- Serialize concurrent retries with the same durable identifier, even if a
  -- previous request committed successfully but its acknowledgement was lost.
  perform pg_advisory_xact_lock(hashtextextended(local_key,17));
  payload_hash := extensions.digest(convert_to(p_capture::text,'UTF8'),'sha256');
  select r.id,c.account_id,c.entity_id,c.request_sha256 into existing
    from public.form_responses r left join control_auth.capture_receipts c on c.local_id=r.local_id
    where r.local_id=local_key;
  if found then
    if existing.account_id=actor.id and existing.entity_id=actor.entity_id and existing.request_sha256=payload_hash then
      return jsonb_build_object('id',existing.id,'localId',local_key,'status','synced','duplicate',true);
    end if;
    -- Imported/other-owner/mismatched records are never silently acknowledged.
    return jsonb_build_object('error','conflict');
  end if;

  select v.definition::jsonb into instrument from public.form_versions v join public.forms f on f.id=v.form_id and f.entity_id=v.entity_id
  where v.form_id=form_key and v.entity_id=actor.entity_id and v.version=assigned_version
  and v.published_at<=capture_time+interval '5 minutes';
  if not found then return jsonb_build_object('error','version'); end if;
  if not exists(select 1 from public.form_assignments a where a.entity_id=actor.entity_id and a.form_id=form_key and a.professional_id=actor.id
    and (a.starts_at is null or a.starts_at<=capture_time) and (a.ends_at is null or a.ends_at>=capture_time)
    and (a.territory_id is null or a.territory_id=p_capture->>'municipalityId')) then return jsonb_build_object('error','assignment'); end if;
  if p_capture->>'familyId' is not null and not exists(select 1 from public.families f where f.id=p_capture->>'familyId' and f.entity_id=actor.entity_id and f.professional_id=actor.id) then return jsonb_build_object('error','forbidden'); end if;
  if p_capture->>'municipalityId' is not null and not exists(select 1 from public.entity_municipalities m where m.id=p_capture->>'municipalityId' and m.entity_id=actor.entity_id) then return jsonb_build_object('error','forbidden'); end if;

  -- Only media tied to fields in the immutable form and authenticated capture
  -- is written. Bytes, manifest, response and receipt commit together.
  for media_item in select value from jsonb_array_elements(p_capture->'media') loop
    media_id:=media_item->>'id'; media_field:=media_item->>'fieldId'; mime:=media_item->>'mimeType';
    select f->>'type' into field_type from jsonb_array_elements(instrument) p
      cross join lateral jsonb_array_elements(coalesce(p->'fields','[]'::jsonb)) f where f->>'id'=media_field limit 1;
    if field_type='signature' and mime in ('image/jpeg','image/png','image/webp') then bucket:='signatures'; kind:='signature';
    elsif field_type='photo' and mime in ('image/jpeg','image/png','image/webp') then bucket:='field-photos'; kind:='photo';
    elsif field_type='file' and mime='application/pdf' then bucket:='exports'; kind:='document';
    elsif field_type='audio' and mime in ('audio/webm','audio/mp4','audio/mpeg','audio/ogg','audio/wav','audio/x-wav') then bucket:='field-audio'; kind:='audio';
    else raise exception using errcode='22023',message='Invalid media field'; end if;
    if (result_answers->media_field->>'pendingMediaId') is distinct from media_id then raise exception using errcode='22023',message='Invalid media linkage'; end if;
    media_bytes:=decode(media_item->>'data','base64'); media_total:=media_total+octet_length(media_bytes);
    if media_total>26214400 or octet_length(media_bytes)=0 or encode(extensions.digest(media_bytes,'sha256'),'hex') is distinct from media_item->>'sha256' then raise exception using errcode='22023',message='Invalid media integrity'; end if;
    path:=actor.entity_id||'/'||actor.id::text||'/'||media_id||'/native';
    insert into public.evidence_files(id,entity_id,local_id,parent_type,parent_local_id,field_id,bucket_id,storage_path,media_type,mime_type,size_bytes,sha256,captured_at,created_by)
      values(media_id,actor.entity_id,media_id,'form_response',local_key,media_field,bucket,path,kind,mime,octet_length(media_bytes),media_item->>'sha256',capture_time,actor.id);
    insert into control_auth.evidence_bytes(evidence_id,bytes) values(media_id,media_bytes);
    result_answers:=jsonb_set(result_answers,array[media_field],to_jsonb(path));
  end loop;

  insert into public.form_responses(form_id,entity_id,family_id,professional_id,municipality_id,local_id,answers,answers_json,latitude,longitude,status,captured_at,form_version,accuracy_m,altitude_m,location_provider,device_timestamp,mocked_signal,geo_quality_status,geo_quality_notes,original_latitude,original_longitude)
  values(form_key,actor.entity_id,p_capture->>'familyId',actor.id,p_capture->>'municipalityId',local_key,result_answers,result_answers::text,
    (p_capture->>'latitude')::double precision,(p_capture->>'longitude')::double precision,'synced',capture_time,assigned_version,(p_capture->>'accuracyM')::double precision,(p_capture->>'altitudeM')::double precision,p_capture->>'locationProvider',(p_capture->>'deviceTimestamp')::timestamptz,(p_capture->>'mockedSignal')::boolean,p_capture->>'geoQualityStatus',p_capture->>'geoQualityNotes',(p_capture->>'originalLatitude')::double precision,(p_capture->>'originalLongitude')::double precision)
  returning id into response_id;
  insert into control_auth.capture_receipts(local_id,account_id,entity_id,request_sha256) values(local_key,actor.id,actor.entity_id,payload_hash);
  return jsonb_build_object('id',response_id,'localId',local_key,'status','synced','duplicate',false);
exception when unique_violation then return jsonb_build_object('error','conflict');
end;
$$;
revoke all on function control_auth.capture_response(bytea,jsonb) from public;

-- Read-side for coordination, without trusting a tenant identifier from the caller.
create function control_auth.responses_for_session(p_token_hash bytea,p_limit integer,p_offset integer)
returns jsonb language sql stable security definer set search_path=pg_catalog,control_auth as $$
  with actor as (select a.id,a.entity_id,a.role from control_auth.sessions s join control_auth.active_accounts a on a.id=s.account_id
    where s.token_hash=p_token_hash and s.revoked_at is null and s.expires_at>now() and (not a.mfa_required or s.aal=2)),
  rows as (select r.* from actor a join public.form_responses r on r.entity_id=a.entity_id
    where a.role in ('coordinator','support') or (a.role='professional' and r.professional_id=a.id)
    order by r.captured_at desc,r.id limit greatest(1,least(p_limit,100)) offset greatest(0,least(p_offset,100000)))
  select coalesce(jsonb_agg(to_jsonb(rows) order by captured_at desc,id),'[]'::jsonb) from rows;
$$;
revoke all on function control_auth.responses_for_session(bytea,integer,integer) from public;

create function control_auth.profile_for_session(p_token_hash bytea)
returns jsonb language sql stable security definer set search_path=pg_catalog,control_auth as $$
  select to_jsonb(p) from control_auth.sessions s join control_auth.active_accounts a on a.id=s.account_id
  join public.user_profiles p on p.user_id=a.id
  where s.token_hash=p_token_hash and s.revoked_at is null and s.expires_at>now() and (not a.mfa_required or s.aal=2);
$$;
revoke all on function control_auth.profile_for_session(bytea) from public;

create function control_auth.field_package(p_token_hash bytea)
returns jsonb language sql stable security definer set search_path=pg_catalog,control_auth as $$
  with actor as (select a.id,a.entity_id,a.role from control_auth.sessions s join control_auth.active_accounts a on a.id=s.account_id
    where s.token_hash=p_token_hash and s.revoked_at is null and s.expires_at>now() and (not a.mfa_required or s.aal=2) and a.role in ('professional','coordinator','support')),
  assignments as (select x.* from actor a join public.form_assignments x on x.entity_id=a.entity_id
    join public.forms f on f.id=x.form_id and f.entity_id=x.entity_id
    where a.role in ('coordinator','support') or (x.professional_id=a.id and x.status='active' and f.status='published' and (x.starts_at is null or x.starts_at<=now()) and (x.ends_at is null or x.ends_at>=now()))),
  forms as (select f.* from actor a join public.forms f on f.entity_id=a.entity_id where a.role in ('coordinator','support') or exists(select 1 from assignments x where x.form_id=f.id)),
  families as (select f.* from actor a join public.families f on f.entity_id=a.entity_id where a.role in ('coordinator','support') or f.professional_id=a.id),
  municipalities as (select m.* from actor a join public.entity_municipalities m on m.entity_id=a.entity_id),
  observations as (select o.* from actor a join public.observations o on o.entity_id=a.entity_id where a.role in ('coordinator','support') or o.from_user_id=a.id or o.to_user_id=a.id),
  team as (select p.* from actor a join public.user_profiles p on p.entity_id=a.entity_id where a.role in ('coordinator','support') or p.user_id=a.id)
  select jsonb_build_object('entity',(select to_jsonb(e) from actor a join public.entities e on e.id=a.entity_id),
    'assignments',coalesce((select jsonb_agg(to_jsonb(x) order by x.id) from assignments x),'[]'::jsonb),
    'forms',coalesce((select jsonb_agg(to_jsonb(f) order by f.id) from forms f),'[]'::jsonb),
    'families',coalesce((select jsonb_agg(to_jsonb(f) order by f.id) from families f),'[]'::jsonb),
    'municipalities',coalesce((select jsonb_agg(to_jsonb(m) order by m.id) from municipalities m),'[]'::jsonb),
    'observations',coalesce((select jsonb_agg(to_jsonb(o) order by o.id) from observations o),'[]'::jsonb),
    'team',coalesce((select jsonb_agg(to_jsonb(t) order by t.id) from team t),'[]'::jsonb))
  from actor;
$$;
revoke all on function control_auth.field_package(bytea) from public;

create function control_auth.response_overview(p_token_hash bytea)
returns jsonb language sql stable security definer set search_path=pg_catalog,control_auth as $$
  with actor as (select a.entity_id from control_auth.sessions s join control_auth.active_accounts a on a.id=s.account_id
    where s.token_hash=p_token_hash and s.revoked_at is null and s.expires_at>now() and (not a.mfa_required or s.aal=2) and a.role in ('coordinator','support')),
  responses as (select r.* from actor a join public.form_responses r on r.entity_id=a.entity_id),
  per_form as (select f.title,count(r.id) as count from actor a join public.forms f on f.entity_id=a.entity_id left join responses r on r.form_id=f.id group by f.id,f.title)
  select jsonb_build_object('total',(select count(*) from responses),'approved',(select count(*) from responses where status='approved'),
    'located',(select count(*) from responses where latitude is not null and longitude is not null),
    'forms',coalesce((select jsonb_agg(to_jsonb(p) order by p.count desc,p.title) from per_form p),'[]'::jsonb)) from actor;
$$;
revoke all on function control_auth.response_overview(bytea) from public;
commit;
