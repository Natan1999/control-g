-- Native password rotation for the authenticated account; no administrative
-- reset or MFA weakening. Rollback via a new migration removing this function.
begin;
create function control_auth.change_own_password(p_token_hash bytea,p_expected_hash text,p_new_hash text)
returns boolean language plpgsql security definer set search_path=pg_catalog,control_auth as $$
declare actor_id uuid;
begin
  select a.id into actor_id from control_auth.sessions s join control_auth.active_accounts a on a.id=s.account_id
  where s.token_hash=p_token_hash and s.revoked_at is null and s.expires_at>now() and (not a.mfa_required or s.aal=2);
  if not found or p_new_hash is null or p_new_hash !~ '^\$2[aby]\$12\$[./A-Za-z0-9]{53}$' then return false; end if;
  update auth.users set encrypted_password=p_new_hash,updated_at=now(),raw_user_meta_data=coalesce(raw_user_meta_data,'{}'::jsonb)||jsonb_build_object('must_change_password',false)
    where id=actor_id and encrypted_password=p_expected_hash;
  if not found then return false; end if;
  update public.user_profiles set must_change_password=false where user_id=actor_id;
  update control_auth.sessions set revoked_at=now() where account_id=actor_id and token_hash<>p_token_hash and revoked_at is null;
  return true;
end;
$$;
revoke all on function control_auth.change_own_password(bytea,text,text) from public;
commit;
