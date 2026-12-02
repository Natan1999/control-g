-- Apply to the NEW, isolated PostgreSQL database only.
-- The legacy auth IDs and bcrypt hashes are imported, never plaintext passwords.
-- The application runtime is not the owner of this schema.
begin;
create schema if not exists control_auth;
revoke all on schema control_auth from public;

create table control_auth.accounts (
  id uuid primary key,
  email text not null check (email = lower(btrim(email)) and length(email) <= 320),
  password_hash text not null,
  email_confirmed_at timestamptz,
  disabled boolean not null default false,
  banned_until timestamptz,
  mfa_required boolean not null default false,
  created_at timestamptz not null,
  unique(email)
);

create table control_auth.sessions (
  token_hash bytea primary key check (octet_length(token_hash) = 32),
  account_id uuid not null references control_auth.accounts(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  check (expires_at > created_at)
);
create index control_auth_sessions_account_idx on control_auth.sessions(account_id);
create index control_auth_sessions_expiry_idx on control_auth.sessions(expires_at);

-- Explicit cutover gate. A missing/single false row always prevents readiness.
create table control_auth.migration_gate (
  singleton boolean primary key default true check (singleton),
  data_verified boolean not null default false,
  files_verified boolean not null default false,
  authorization_verified boolean not null default false,
  client_compatibility_verified boolean not null default false
);
insert into control_auth.migration_gate(singleton) values (true);
revoke all on all tables in schema control_auth from public;
commit;
