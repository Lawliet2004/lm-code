#!/bin/bash
# Replaces the database with a backup.
#   ./restore.sh <file> --replace
# The current database is kept as lmcode_before_restore until the next restore.
set -euo pipefail
file=$(realpath "${1:?Name the backup file.}")
[ "${2:-}" = --replace ] || { echo "This replaces the current database. Add --replace to continue." >&2; exit 1; }
[ ! -e "$file.sha256" ] || (cd "$(dirname "$file")" && sha256sum --quiet -c "$(basename "$file").sha256")
cd "$(dirname "$0")"
sql() { docker compose exec -T database psql -v ON_ERROR_STOP=1 -qU postgres "$@"; }
docker compose up -d --wait database
docker compose stop server
# Load it completely before anything is replaced.
sql -c "DROP DATABASE IF EXISTS lmcode_restoring WITH (FORCE)" -c "CREATE DATABASE lmcode_restoring OWNER lmcode"
docker compose exec -T database pg_restore -U postgres --exit-on-error --single-transaction -d lmcode_restoring <"$file"
sql -c "REVOKE ALL ON DATABASE lmcode_restoring FROM PUBLIC" -c "DROP DATABASE IF EXISTS lmcode_before_restore WITH (FORCE)" \
    -c "ALTER DATABASE lmcode RENAME TO lmcode_before_restore" -c "ALTER DATABASE lmcode_restoring RENAME TO lmcode"
docker compose up -d --wait
echo "Restored. Check it with: docker compose exec server lmcode-enterprise-server verify-audit <organization>"
