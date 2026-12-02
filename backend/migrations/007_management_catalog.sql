-- Additive, read-only management catalog. Existing business data is untouched.
-- Rollback: revoke EXECUTE and drop this function in a new migration.
begin;
create function control_auth.management_catalog(p_token_hash bytea,p_resource text,p_limit integer,p_offset integer)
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
  if not found then return null; end if;
  -- Shared reference data is available to authenticated users. All remaining
  -- resources below are exclusively for the platform administrator with MFA.
  if p_resource='country_profiles' then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) into items
      from (select * from public.country_profiles order by id limit page_limit offset page_offset) x;
  elsif actor.role<>'admin' or actor.entity_id is not null then return null;
  elsif p_resource='entities' then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) into items
      from (select * from public.entities order by id limit page_limit offset page_offset) x;
  elsif p_resource='user_profiles' then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) into items
      from (select * from public.user_profiles order by id limit page_limit offset page_offset) x;
  elsif p_resource='forms' then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) into items
      from (select * from public.forms order by id limit page_limit offset page_offset) x;
  elsif p_resource='entity_municipalities' then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) into items
      from (select * from public.entity_municipalities order by id limit page_limit offset page_offset) x;
  elsif p_resource='professional_assignments' then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) into items
      from (select * from public.professional_assignments order by id limit page_limit offset page_offset) x;
  elsif p_resource='form_assignments' then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) into items
      from (select * from public.form_assignments order by id limit page_limit offset page_offset) x;
  else return null;
  end if;
  return items;
end;
$$;
revoke all on function control_auth.management_catalog(bytea,text,integer,integer) from public;
commit;
