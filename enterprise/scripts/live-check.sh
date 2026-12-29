#!/bin/bash
# Checks the desktop client and the console against a real server with a
# disposable database. Nothing outside this computer is contacted.
#
#   LMCODE_TEST_DATABASE_URL  a role that owns the disposable database
#   PSQL                      a psql command with the right to create databases
#   LMCODE_SERVER_BIN         the server binary (default: target/debug)
#   LMCODE_DESKTOP_TEST_BIN   the desktop test binary (default: newest build)
#   usage: live-check.sh [desktop|console|all]
set -euo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
root=$(dirname "$here")
what=${1:-all}
server=${LMCODE_SERVER_BIN:-${CARGO_TARGET_DIR:-$here/target}/debug/lmcode-enterprise-server}
psql=${PSQL:?Set PSQL to a psql command, such as: psql postgres://postgres@127.0.0.1/postgres}
base=${LMCODE_TEST_DATABASE_URL:?Set LMCODE_TEST_DATABASE_URL}
name=lmcode_live_$$
port=${LMCODE_LIVE_PORT:-18787}
work=$(mktemp -d)
role=$(sed -E 's#^[^:]+://([^:@/]+).*#\1#' <<<"$base")
pid=
cleanup() {
  if [ -n "$pid" ]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  $psql -qtAc "DROP DATABASE IF EXISTS $name WITH (FORCE)" >/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT
$psql -qtAc "CREATE DATABASE $name OWNER $role" >/dev/null
export DATABASE_URL=${base%/*}/$name LMCODE_PUBLIC_URL=http://127.0.0.1:$port LMCODE_LISTEN=127.0.0.1:$port LMCODE_LOG_FORMAT=text LMCODE_DATA_DIR=$work
LMCODE_MASTER_KEY=$("$server" generate-key | tail -1); export LMCODE_MASTER_KEY
"$server" migrate >/dev/null
code() { grep -oE 'lmcsetup_[A-Za-z0-9_-]+' "$1" | head -1; }
"$server" create-organization acme "Acme Test" owner@acme.test >"$work/one" 2>&1
"$server" create-organization console "Console Test" owner@console.test >"$work/two" 2>&1
"$server" serve >"$work/server.log" 2>&1 & pid=$!
for _ in $(seq 100); do curl -sf "http://127.0.0.1:$port/readyz" >/dev/null 2>&1 && break; sleep 0.1; done
curl -sf "http://127.0.0.1:$port/readyz" >/dev/null || { echo "The server did not start:"; tail -20 "$work/server.log"; exit 1; }
status=0
if [ "$what" != console ]; then
  bin=${LMCODE_DESKTOP_TEST_BIN:-$(find "$root/src-tauri/target/debug/deps" -maxdepth 1 -name 'tauri_app_lib-*' -perm -u+x -type f -printf '%T@ %p\n' | sort -rn | head -1 | cut -d' ' -f2-)}
  (cd "$root/src-tauri" && LMCODE_E2E="http://127.0.0.1:$port acme $(code "$work/one")" timeout 60 "$bin" --ignored --test-threads=1 enterprise::sync) || status=1
fi
if [ "$what" != desktop ]; then
  (cd "$root" && LMCODE_LIVE="http://127.0.0.1:$port console $(code "$work/two")" npx vitest run enterprise/admin/src/live.test.tsx) || status=1
fi
if grep -E ' (ERROR|WARN) ' "$work/server.log"; then echo "The server logged the problems above."; fi
exit $status
