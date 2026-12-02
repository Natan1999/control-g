-- Preserve the restored, versioned editorial business rules behind a narrow
-- native session boundary. No generic RPC, JWT or legacy schema is exposed.
-- Rollback: remove the two native functions in a new migration.
begin;
create function control_auth.editorial_catalog(p_token_hash bytea,p_resource text,p_limit integer,p_offset integer)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,control_auth as $$
declare
  actor record;
  page_limit integer := greatest(1,least(coalesce(p_limit,50),100));
  page_offset integer := greatest(0,least(coalesce(p_offset,0),100000));
  items jsonb;
begin
  select a.id,a.role,a.entity_id into actor
    from control_auth.sessions s join control_auth.active_accounts a on a.id=s.account_id
    where s.token_hash=p_token_hash and s.revoked_at is null and s.expires_at>now()
      and (not a.mfa_required or s.aal=2);
  if not found or actor.role not in ('admin','coordinator','support') then return null; end if;
  if p_resource='form_versions' then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) into items
      from (select * from public.form_versions where actor.role='admin' or entity_id=actor.entity_id order by id limit page_limit offset page_offset) x;
  elsif actor.role='support' then return null;
  elsif p_resource='form_change_requests' then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) into items
      from (select * from public.form_change_requests where actor.role='admin' or entity_id=actor.entity_id order by id limit page_limit offset page_offset) x;
  elsif p_resource='form_editorial_events' then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) into items
      from (select * from public.form_editorial_events where actor.role='admin' or entity_id=actor.entity_id order by id limit page_limit offset page_offset) x;
  else return null;
  end if;
  return items;
end;
$$;

create function control_auth.form_editorial(p_token_hash bytea,p_input jsonb)
returns jsonb language plpgsql security definer
set search_path=pg_catalog,control_auth
set "request.jwt.claim.sub" to ''
set "request.jwt.claims" to '{}'
as $$
declare actor record;
begin
  select a.id,a.role,a.entity_id into actor
    from control_auth.sessions s join control_auth.active_accounts a on a.id=s.account_id
    where s.token_hash=p_token_hash and s.revoked_at is null and s.expires_at>now()
      and (not a.mfa_required or s.aal=2) and a.role in ('admin','coordinator');
  if not found then return null; end if;
  -- Existing PostgreSQL editorial routines and triggers obtain their actor
  -- from auth.uid(). Supply only the verified native session subject, locally
  -- for this function call. The settings are restored on function exit.
  perform set_config('request.jwt.claim.sub',actor.id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor.id,'role','authenticated')::text,true);
  case p_input->>'action'
    when 'save' then
      if actor.role='coordinator' and actor.entity_id is distinct from p_input->>'entityId' then return null; end if;
      return public.save_form_change(p_input->>'formId',p_input->>'entityId',p_input->>'title',p_input->>'description',p_input->>'type',p_input->>'definition',p_input->>'changeId',(p_input->>'expectedRevision')::integer);
    when 'transition' then
      if not exists(select 1 from public.form_change_requests where id=p_input->>'changeId' and (actor.role='admin' or entity_id=actor.entity_id)) then return null; end if;
      return public.transition_form_change(p_input->>'changeId',p_input->>'status',p_input->>'comment');
    when 'retire' then
      if not exists(select 1 from public.forms where id=p_input->>'formId' and (actor.role='admin' or entity_id=actor.entity_id)) then return null; end if;
      return public.retire_form(p_input->>'formId',p_input->>'comment');
    else return null;
  end case;
end;
$$;
revoke all on function control_auth.editorial_catalog(bytea,text,integer,integer),control_auth.form_editorial(bytea,jsonb) from public;
commit;
