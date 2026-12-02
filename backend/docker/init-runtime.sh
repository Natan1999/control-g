#!/bin/sh
set -eu
# This script runs only on initialization of the independent empty database.
# Runtime password stays in the environment, not in shell arguments or logs.
: "${CONTROL_G_DB_RUNTIME_PASSWORD:?Missing runtime password}"
psql -X -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
\getenv runtime_password CONTROL_G_DB_RUNTIME_PASSWORD
CREATE ROLE control_g_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'runtime_password';
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA control_auth TO control_g_runtime;
GRANT SELECT (id,email,password_hash,email_confirmed_at,disabled,banned_until,mfa_required) ON control_auth.accounts TO control_g_runtime;
GRANT SELECT, INSERT ON control_auth.sessions TO control_g_runtime;
GRANT UPDATE (revoked_at) ON control_auth.sessions TO control_g_runtime;
GRANT SELECT ON control_auth.migration_gate TO control_g_runtime;
SQL
