-- Explicit scoped reads for existing field activities, map layers and geometry.
-- Rollback by revoking and dropping the function in a new migration.
begin;
create function control_auth.territorial_catalog(p_token_hash bytea,p_resource text,p_limit integer,p_offset integer,p_country_profile_id text default null)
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
  case p_resource
  when 'activities' then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) into items from (
      select * from public.activities where actor.role='admin' or (entity_id=actor.entity_id and (actor.role in ('coordinator','support') or professional_id=actor.id)) order by id limit page_limit offset page_offset) x;
  when 'families' then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) into items from (
      select * from public.families where actor.role='admin' or (entity_id=actor.entity_id and (actor.role in ('coordinator','support') or professional_id=actor.id)) order by id limit page_limit offset page_offset) x;
  when 'form_responses' then
    -- Global map and administration use this only after explicit admin check;
    -- field users retain the established per-session response endpoint.
    if actor.role<>'admin' then return null; end if;
    select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) into items from (
      select * from public.form_responses order by id limit page_limit offset page_offset) x;
  when 'professional_assignments' then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) into items from (
      select * from public.professional_assignments where actor.role='admin' or (entity_id=actor.entity_id and (actor.role in ('coordinator','support') or professional_id=actor.id)) order by id limit page_limit offset page_offset) x;
  when 'map_layers' then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) into items from (
      select * from public.map_layers where actor.role='admin' or entity_id=actor.entity_id order by id limit page_limit offset page_offset) x;
  when 'spatial_features' then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) into items from (
      select * from public.spatial_features where actor.role='admin' or (entity_id=actor.entity_id and (actor.role in ('coordinator','support') or professional_id=actor.id)) order by id limit page_limit offset page_offset) x;
  when 'jurisdictions' then
    if p_country_profile_id is null then return null; end if;
    select coalesce(jsonb_agg(to_jsonb(x) order by x.level,x.code,x.id),'[]'::jsonb) into items from (
      select id,country_profile_id,parent_id,level,code,name,local_type,geometry,source_name,source_url,source_version,status,updated_at
      from public.jurisdictions where country_profile_id=p_country_profile_id and status='active' and geometry is not null
      order by level,code,id limit page_limit offset page_offset) x;
  else return null;
  end case;
  return items;
end;
$$;
revoke all on function control_auth.territorial_catalog(bytea,text,integer,integer,text) from public;
commit;
