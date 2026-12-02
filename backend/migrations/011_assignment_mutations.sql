-- Assignments use existing constraints and immutable response history. Only
-- organization administrators/coordinators may change their own team scope.
-- Rollback: remove this function through a new migration.
begin;
create function control_auth.mutate_assignment(p_token_hash bytea,p_input jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,control_auth as $$
declare
  actor record;
  resource text:=p_input->>'resource'; operation text:=p_input->>'operation'; key text:=p_input->>'id';
  data jsonb:=p_input->'data'; target_entity text; form_row public.form_assignments%rowtype; territory_row public.professional_assignments%rowtype;
begin
  select a.id,a.role,a.entity_id into actor from control_auth.sessions s join control_auth.active_accounts a on a.id=s.account_id
  where s.token_hash=p_token_hash and s.revoked_at is null and s.expires_at>now()
    and (not a.mfa_required or s.aal=2) and a.role in ('admin','coordinator');
  if not found then return null; end if;
  if resource='form_assignments' then
    if operation='create' then
      target_entity:=data->>'entity_id';
      if target_entity is null or (actor.role<>'admin' and target_entity is distinct from actor.entity_id) then return null; end if;
      insert into public.form_assignments(id,entity_id,form_id,professional_id,assigned_by,status,starts_at,ends_at,priority,quota,territory_id,group_code,instructions)
      values(key,target_entity,data->>'form_id',(data->>'professional_id')::uuid,actor.id,coalesce(data->>'status','active'),(data->>'starts_at')::timestamptz,(data->>'ends_at')::timestamptz,coalesce((data->>'priority')::integer,3),(data->>'quota')::integer,data->>'territory_id',data->>'group_code',data->>'instructions')
      returning * into form_row;
    elsif operation='update' then
      select * into form_row from public.form_assignments where id=key for update;
      if not found or (actor.role<>'admin' and form_row.entity_id is distinct from actor.entity_id) then return null; end if;
      update public.form_assignments set
        assigned_by=actor.id,
        status=coalesce(data->>'status',status),
        starts_at=case when data?'starts_at' then (data->>'starts_at')::timestamptz else starts_at end,
        ends_at=case when data?'ends_at' then (data->>'ends_at')::timestamptz else ends_at end,
        priority=coalesce((data->>'priority')::integer,priority),
        quota=case when data?'quota' then (data->>'quota')::integer else quota end,
        territory_id=case when data?'territory_id' then data->>'territory_id' else territory_id end,
        group_code=case when data?'group_code' then data->>'group_code' else group_code end,
        instructions=case when data?'instructions' then data->>'instructions' else instructions end
      where id=key returning * into form_row;
    else return null; end if;
    insert into public.audit_log(entity_id,user_id,action,table_name,record_id,metadata)
      values(form_row.entity_id,actor.id,'assignment_'||operation,'form_assignments',key,jsonb_build_object('status',form_row.status));
    return to_jsonb(form_row);
  elsif resource='professional_assignments' then
    if operation='create' then
      target_entity:=data->>'entity_id';
      if target_entity is null or (actor.role<>'admin' and target_entity is distinct from actor.entity_id) then return null; end if;
      if not exists(select 1 from public.entity_municipalities where id=data->>'municipality_id' and entity_id=target_entity)
        or not exists(select 1 from public.user_profiles where user_id=(data->>'professional_id')::uuid and entity_id=target_entity and role='professional' and status='active') then return null; end if;
      insert into public.professional_assignments(id,entity_id,professional_id,municipality_id)
        values(key,target_entity,(data->>'professional_id')::uuid,data->>'municipality_id') returning * into territory_row;
    elsif operation='delete' then
      select * into territory_row from public.professional_assignments where id=key for update;
      if not found or (actor.role<>'admin' and territory_row.entity_id is distinct from actor.entity_id) then return null; end if;
      -- Deactivate dependent active form assignments first, preserving history.
      update public.form_assignments set status='inactive',assigned_by=actor.id where entity_id=territory_row.entity_id and professional_id=territory_row.professional_id and territory_id=territory_row.municipality_id and status='active';
      delete from public.professional_assignments where id=key;
    else return null; end if;
    insert into public.audit_log(entity_id,user_id,action,table_name,record_id,metadata)
      values(territory_row.entity_id,actor.id,'assignment_'||operation,'professional_assignments',key,jsonb_build_object('municipality_id',territory_row.municipality_id));
    return to_jsonb(territory_row);
  end if;
  return null;
end;
$$;
revoke all on function control_auth.mutate_assignment(bytea,jsonb) from public;
commit;
