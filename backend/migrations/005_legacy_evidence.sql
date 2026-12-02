begin;
-- Preserve the exact historical object identities and paths. Existing records
-- without an evidence manifest are not assigned a fabricated capture history.
create table control_auth.legacy_evidence_bytes (
  storage_object_id uuid primary key references storage.objects(id) on delete restrict,
  manifest_id text references public.evidence_files(id) on delete set null,
  entity_id text not null references public.entities(id) on delete restrict,
  account_id uuid not null references auth.users(id) on delete restrict,
  bucket text not null,
  path text not null,
  mime_type text not null,
  sha256 text not null check(sha256~'^[a-f0-9]{64}$'),
  bytes bytea not null check(octet_length(bytes)>0 and octet_length(bytes)<=26214400),
  unique(bucket,path)
);
revoke all on control_auth.legacy_evidence_bytes from public;

create or replace function control_auth.read_native_evidence(p_token_hash bytea,p_bucket text,p_path text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,control_auth as $$
declare actor record; evidence record; resource_type text:='evidence_file';
begin
  select a.id,a.entity_id,a.role into actor from control_auth.sessions s join control_auth.active_accounts a on a.id=s.account_id
  where s.token_hash=p_token_hash and s.revoked_at is null and s.expires_at>now() and (not a.mfa_required or s.aal=2);
  if not found or actor.entity_id is null then return null; end if;
  select e.id,e.mime_type,e.sha256,e.size_bytes,b.bytes into evidence from public.evidence_files e join control_auth.evidence_bytes b on b.evidence_id=e.id
  where e.bucket_id=p_bucket and e.storage_path=p_path and e.entity_id=actor.entity_id and (actor.role in ('coordinator','support') or (actor.role='professional' and e.created_by=actor.id));
  if not found then
    select coalesce(b.manifest_id,b.storage_object_id::text) as id,b.mime_type,b.sha256,octet_length(b.bytes)::bigint as size_bytes,b.bytes into evidence
    from control_auth.legacy_evidence_bytes b where b.bucket=p_bucket and b.path=p_path and b.entity_id=actor.entity_id
    and (actor.role in ('coordinator','support') or (actor.role='professional' and b.account_id=actor.id));
    if not found then return null; end if;
    resource_type:='restored_evidence';
  end if;
  if evidence.size_bytes<>octet_length(evidence.bytes) or evidence.sha256<>encode(extensions.digest(evidence.bytes,'sha256'),'hex') then return null; end if;
  insert into public.sensitive_access_log(entity_id,user_id,action,resource_type,resource_id,purpose)
    values(actor.entity_id,actor.id,'view',resource_type,evidence.id,'Revisión de evidencia de campo');
  return jsonb_build_object('mimeType',evidence.mime_type,'data',replace(encode(evidence.bytes,'base64'),E'\n',''));
end;
$$;
revoke all on function control_auth.read_native_evidence(bytea,text,text) from public;
commit;
