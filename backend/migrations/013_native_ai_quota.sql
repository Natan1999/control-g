-- Keep the existing durable, transactional IA budgets in PostgreSQL.
-- Only the authenticated native session may reserve a generation.
begin;
create function control_auth.reserve_form_ai(p_token_hash bytea,p_entity_id text)
returns boolean language plpgsql security definer
set search_path=pg_catalog,control_auth
set "request.jwt.claim.sub" to ''
set "request.jwt.claims" to '{}'
as $$
declare actor record; reservation jsonb;
begin
  select a.id,a.role,a.entity_id into actor from control_auth.sessions s join control_auth.active_accounts a on a.id=s.account_id
  where s.token_hash=p_token_hash and s.revoked_at is null and s.expires_at>now()
    and (not a.mfa_required or s.aal=2) and a.role in ('admin','coordinator');
  if not found or (actor.role='coordinator' and actor.entity_id is distinct from p_entity_id) then return false; end if;
  if not exists(select 1 from public.entities where id=p_entity_id and status='active') then return false; end if;
  perform set_config('request.jwt.claim.sub',actor.id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor.id,'role','authenticated')::text,true);
  reservation:=public.consume_ai_form_quota(p_entity_id);
  return coalesce((reservation->>'allowed')::boolean,false);
end;
$$;
revoke all on function control_auth.reserve_form_ai(bytea,text) from public;
commit;
