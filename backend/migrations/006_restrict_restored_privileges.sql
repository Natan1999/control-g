begin;
-- pg_restore --no-privileges preserves data and ownership isolation but does
-- not replay legacy REVOKE statements. Remove implicit PUBLIC access to all
-- imported application schemas; only the native API's explicit grants remain.
revoke all on schema public,auth,storage,extensions from public;
revoke all on all tables in schema public,auth,storage from public;
revoke all on all sequences in schema public,auth,storage from public;
revoke execute on all functions in schema public,auth,storage,extensions from public;
alter default privileges for role control_g_owner in schema public,auth,storage,extensions revoke execute on functions from public;
create table control_auth.restored_privilege_lock (
  singleton boolean primary key default true check(singleton),
  applied_at timestamptz not null default now()
);
insert into control_auth.restored_privilege_lock(singleton) values(true);
revoke all on control_auth.restored_privilege_lock from public;
commit;
