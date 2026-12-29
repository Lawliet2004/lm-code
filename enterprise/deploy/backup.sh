#!/bin/bash
# Writes a compressed, checked backup of the database.
#   ./backup.sh [folder]        keeps the newest 14, or LMCODE_KEEP_BACKUPS
# The backup does not contain secrets/master_key. Store that key separately.
set -euo pipefail
folder=${1:-$(dirname "$0")/backups}
keep=${LMCODE_KEEP_BACKUPS:-14}
umask 077
mkdir -p "$folder"
folder=$(cd "$folder" && pwd)
cd "$(dirname "$0")"
file=$folder/lmcode-$(date -u +%Y%m%dT%H%M%SZ).dump
trap 'rm -f "$file.partial"' EXIT
docker compose exec -T database pg_dump -U postgres -Fc lmcode >"$file.partial"
# An interrupted dump has no readable table of contents.
contents=$(docker compose exec -T database pg_restore --list <"$file.partial") || contents=
[[ $contents == *"TABLE DATA public organizations"* ]] || { echo "The backup is not complete." >&2; exit 1; }
mv "$file.partial" "$file"
(cd "$folder" && sha256sum "$(basename "$file")" >"$(basename "$file").sha256")
find "$folder" -maxdepth 1 -name 'lmcode-*.dump' | sort -r | tail -n +"$((keep + 1))" | while read -r old; do rm -f "$old" "$old.sha256"; done
echo "$file"
