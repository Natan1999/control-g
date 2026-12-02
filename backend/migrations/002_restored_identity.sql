-- Alternative initial native identity migration for an already restored
-- Control G database. Do not apply 001 first on this restoration path.
-- No Supabase process is involved: auth.users is retained as a relational
-- identity table so all existing UUID foreign keys and provisioning rules survive.
begin;
do $$ begin
  if current_database() !~ '^control_g(_rehearsal_[0-9]+)?$'
    or to_regclass('auth.users') is null
    or to_regclass('public.user_profiles') is null
    or to_regnamespace('control_auth') is not null then
    raise exception 'This migration requires a new restored Control G database';
  end if;
end $$;

create schema control_auth;
revoke all on schema control_auth from public;
create table control_auth.sessions (
  token_hash bytea primary key check (octet_length(token_hash)=32),
  account_id uuid not null references auth.users(id) on delete cascade,
  aal smallint not null check (aal in (1,2)),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  check (expires_at>created_at)
);
create index control_auth_sessions_expiry_idx on control_auth.sessions(expires_at);
create index control_auth_sessions_account_idx on control_auth.sessions(account_id);

create table control_auth.totp_factors (
  factor_id uuid primary key,
  account_id uuid not null references auth.users(id) on delete cascade,
  ciphertext bytea not null,
  nonce bytea not null check (octet_length(nonce)=12),
  tag bytea not null check (octet_length(tag)=16),
  last_step bigint not null default -1 check (last_step>=-1),
  created_at timestamptz not null default now()
);
create index control_auth_totp_account_idx on control_auth.totp_factors(account_id);

create view control_auth.active_accounts with (security_barrier=true) as
select u.id, lower(btrim(u.email)) as email, p.full_name, p.role, p.entity_id,
       u.encrypted_password as password_hash,
       (p.role='admin' or (p.role in ('coordinator','support') and coalesce(e.require_mfa_for_privileged,false))
        or exists(select 1 from auth.mfa_factors m where m.user_id=u.id and m.status='verified')
        or exists(select 1 from control_auth.totp_factors m where m.account_id=u.id)) as mfa_required
from auth.users u join public.user_profiles p on p.user_id=u.id
left join public.entities e on e.id=p.entity_id
where u.deleted_at is null and (u.banned_until is null or u.banned_until<=now())
  and u.email_confirmed_at is not null and u.email is not null
  and p.status='active' and (p.entity_id is null or e.status='active')
  and ((p.role='admin' and p.entity_id is null) or (p.role in ('coordinator','support','professional') and p.entity_id is not null));

create table control_auth.migration_gate (
  singleton boolean primary key default true check(singleton),
  data_verified boolean not null default false,
  files_verified boolean not null default false,
  authorization_verified boolean not null default false,
  client_compatibility_verified boolean not null default false
);
insert into control_auth.migration_gate(singleton) values(true);

-- Fixed, narrow business API for field instruments. The subject and entity
-- come from the validated session, not from the browser's request parameters.
create function control_auth.assigned_forms(p_token_hash bytea, p_limit integer, p_offset integer)
returns jsonb language sql stable security definer set search_path=pg_catalog,control_auth,public as $$
  with actor as (
    select a.id,a.entity_id from control_auth.sessions s
      join control_auth.active_accounts a on a.id=s.account_id
    where s.token_hash=p_token_hash and s.revoked_at is null and s.expires_at>now()
      and (not a.mfa_required or s.aal=2) and a.role='professional'
  ), eligible as (
    select f.id,f.entity_id,f.title,f.description,f.type,f.definition,f.pages_json,f.status,f.version,f.v,
           a.id as assignment_id,a.starts_at,a.ends_at,a.priority,a.quota,a.completed_count,a.territory_id,a.instructions
    from actor x join public.form_assignments a on a.professional_id=x.id and a.entity_id=x.entity_id
      join public.forms f on f.id=a.form_id and f.entity_id=a.entity_id
    where a.status='active' and f.status='published'
      and (a.starts_at is null or a.starts_at<=now()) and (a.ends_at is null or a.ends_at>=now())
    order by a.priority asc,f.id
    limit greatest(1,least(coalesce(p_limit,50),100)) offset greatest(0,least(coalesce(p_offset,0),100000))
  )
  select coalesce(jsonb_agg(to_jsonb(eligible) order by priority,id),'[]'::jsonb) from eligible;
$$;
revoke all on function control_auth.assigned_forms(bytea,integer,integer) from public;
revoke all on all tables in schema control_auth from public;
commit;
