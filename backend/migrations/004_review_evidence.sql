begin;

create function control_auth.review_response(p_token_hash bytea,p_response_id text,p_status text,p_notes text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,control_auth as $$
declare actor record; reviewed public.form_responses%rowtype;
begin
  select a.id,a.entity_id into actor from control_auth.sessions s join control_auth.active_accounts a on a.id=s.account_id
  where s.token_hash=p_token_hash and s.revoked_at is null and s.expires_at>now() and (not a.mfa_required or s.aal=2) and a.role in ('coordinator','support');
  if not found or actor.entity_id is null then return null; end if;
  if p_status not in ('reviewed','approved','rejected') or length(coalesce(p_notes,''))>2000 or (p_status='rejected' and nullif(trim(p_notes),'') is null) then return null; end if;
  update public.form_responses set status=p_status,review_notes=nullif(trim(p_notes),''),reviewed_by=actor.id,reviewed_at=now(),updated_at=now()
  where id=p_response_id and entity_id=actor.entity_id returning * into reviewed;
  if not found then return null; end if;
  insert into public.audit_log(entity_id,user_id,action,table_name,record_id,metadata)
    values(actor.entity_id,actor.id,'review_response','form_responses',reviewed.id,jsonb_build_object('status',p_status));
  return to_jsonb(reviewed);
end;
$$;
revoke all on function control_auth.review_response(bytea,text,text,text) from public;

-- Native files are stored with their manifest in the same transaction. Legacy
-- restored files will have a separate verified import; never read arbitrary paths.
create function control_auth.read_native_evidence(p_token_hash bytea,p_bucket text,p_path text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,control_auth as $$
declare actor record; evidence record;
begin
  select a.id,a.entity_id,a.role into actor from control_auth.sessions s join control_auth.active_accounts a on a.id=s.account_id
  where s.token_hash=p_token_hash and s.revoked_at is null and s.expires_at>now() and (not a.mfa_required or s.aal=2);
  if not found or actor.entity_id is null then return null; end if;
  select e.id,e.mime_type,e.sha256,e.size_bytes,b.bytes into evidence from public.evidence_files e join control_auth.evidence_bytes b on b.evidence_id=e.id
  where e.bucket_id=p_bucket and e.storage_path=p_path and e.entity_id=actor.entity_id and (actor.role in ('coordinator','support') or (actor.role='professional' and e.created_by=actor.id));
  if not found or evidence.size_bytes<>octet_length(evidence.bytes) or evidence.sha256<>encode(extensions.digest(evidence.bytes,'sha256'),'hex') then return null; end if;
  insert into public.sensitive_access_log(entity_id,user_id,action,resource_type,resource_id,purpose)
    values(actor.entity_id,actor.id,'view','evidence_file',evidence.id,'Revisión de evidencia de campo');
  return jsonb_build_object('mimeType',evidence.mime_type,'data',replace(encode(evidence.bytes,'base64'),E'\n',''));
end;
$$;
revoke all on function control_auth.read_native_evidence(bytea,text,text) from public;
commit;
