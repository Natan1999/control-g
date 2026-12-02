-- Narrow, session-authorized entry points for the restored onboarding rules.
-- No changes to original records; rollback via new migration dropping functions.
begin;
create function control_auth.provision_organization(p_token_hash bytea,p_request_id uuid,p_entity jsonb,p_accounts jsonb,p_demo jsonb)
returns jsonb language plpgsql security definer
set search_path=pg_catalog,control_auth
set "request.jwt.claim.sub" to ''
set "request.jwt.claims" to '{}'
as $$
declare actor_id uuid;
begin
  select a.id into actor_id from control_auth.sessions s join control_auth.active_accounts a on a.id=s.account_id
  where s.token_hash=p_token_hash and s.revoked_at is null and s.expires_at>now() and s.aal=2
    and a.role='admin' and a.entity_id is null;
  if not found then return null; end if;
  if jsonb_typeof(p_accounts) is distinct from 'array' or exists(select 1 from jsonb_array_elements(p_accounts) a where octet_length(a->>'password')>72) then
    raise exception using errcode='22023',message='Invalid account password';
  end if;
  perform set_config('request.jwt.claim.sub',actor_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor_id,'role','authenticated')::text,true);
  return public.provision_entity(p_request_id,p_entity,p_accounts,nullif(p_demo,'null'::jsonb));
end;
$$;

create function control_auth.create_team_account(p_token_hash bytea,p_email text,p_password text,p_name text,p_role text,p_entity_id text)
returns jsonb language plpgsql security definer
set search_path=pg_catalog,control_auth
set "request.jwt.claim.sub" to ''
set "request.jwt.claims" to '{}'
as $$
declare actor record;
begin
  select a.id,a.role,a.entity_id into actor from control_auth.sessions s join control_auth.active_accounts a on a.id=s.account_id
  where s.token_hash=p_token_hash and s.revoked_at is null and s.expires_at>now()
    and (not a.mfa_required or s.aal=2) and a.role in ('admin','coordinator');
  if not found or p_role not in ('coordinator','support','professional') or p_entity_id is null then return null; end if;
  if actor.role='coordinator' and (p_role not in ('support','professional') or p_entity_id is distinct from actor.entity_id) then return null; end if;
  if not exists(select 1 from public.entities where id=p_entity_id and status='active') then return null; end if;
  if octet_length(p_password)>72 or length(p_password)<12 then raise exception using errcode='22023',message='Invalid account password'; end if;
  perform set_config('request.jwt.claim.sub',actor.id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor.id,'role','authenticated')::text,true);
  return public.admin_create_user(p_email,p_password,p_name,p_role,p_entity_id);
end;
$$;
revoke all on function control_auth.provision_organization(bytea,uuid,jsonb,jsonb,jsonb),control_auth.create_team_account(bytea,text,text,text,text,text) from public;
commit;
