#!/bin/bash
# Runs once, when the database is created. The server uses an ordinary role,
# because superusers skip row-level security.
set -euo pipefail
psql -v ON_ERROR_STOP=1 -U postgres -v password="$(cat /run/secrets/lmcode/database-password)" <<'SQL'
CREATE ROLE lmcode LOGIN PASSWORD :'password' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
CREATE DATABASE lmcode OWNER lmcode;
REVOKE ALL ON DATABASE lmcode FROM PUBLIC;
SQL
