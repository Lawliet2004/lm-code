#!/bin/bash
# Installs the Compose deployment under a disposable name, uses it, backs it
# up, restores it and removes it. Needs the server image and openssl.
set -euo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/lmcode-deploy.XXXXXX")
export COMPOSE_PROJECT_NAME=lmcode-check-$$ LMCODE_HTTPS_PORT=${LMCODE_CHECK_PORT:-18443} LMCODE_BIND=127.0.0.1
cp -r "$here/deploy/." "$work/"
rm -rf "$work/secrets" "$work/certs" "$work/backups" "$work/.env"
cd "$work"
server="docker compose exec -T server lmcode-enterprise-server"
cleanup() {
  status=$?
  [ $status = 0 ] || docker compose logs --tail 30 2>&1 | tail -60
  docker compose down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$work"
  [ $status = 0 ] || echo "FAILED: ${reason:-line $line}" >&2
  exit $status
}
line=?
trap 'line=$LINENO' ERR
trap cleanup EXIT
step() { echo "ok: $*"; }
fail() { reason=$*; exit 1; }

./setup.sh localhost internal >/dev/null
before=$(sha256sum secrets/*)
./setup.sh localhost internal >/dev/null
[ "$before" = "$(sha256sum secrets/*)" ] || fail "a second setup changed the secrets"
[ "$(stat -c %a secrets)" = 700 ] || fail "other users can open the secrets"
docker compose up -d --wait --quiet-pull >/dev/null 2>&1 || fail "the services did not start"
step "all services are healthy"

docker compose exec -T proxy cat /data/caddy/pki/authorities/local/root.crt >ca.crt
base=https://localhost:$LMCODE_HTTPS_PORT
web() { curl -sS --fail-with-body --max-time 10 --cacert ca.crt "$@"; }
web "$base/readyz" >/dev/null
page=$(web -D headers "$base/budgets")
grep -q '<div id="root">' <<<"$page" || fail "the console page is missing"
grep -qi "^content-security-policy: .*script-src 'self'" headers || fail "the content security policy is missing"
grep -qi "^strict-transport-security" headers || fail "HSTS is missing"
web "$base$(grep -oE '/assets/[^"]+\.js' <<<"$page" | head -1)" >/dev/null
[ "$(curl -s -o /dev/null -w '%{http_code}' --cacert ca.crt "$base/metrics")" = 404 ] || fail "metrics are public"
step "TLS, console and headers"

[ "$(docker compose exec -T server id -u)" = 10001 ] || fail "the server runs as root"
! docker compose exec -T server touch /usr/local/bin/x 2>/dev/null || fail "the file system is writable"
! docker compose exec -T database bash -c 'timeout 3 bash -c "</dev/tcp/1.1.1.1/443"' 2>/dev/null || fail "the database can reach the internet"
! docker inspect "$(docker compose ps -q server)" --format '{{json .Config.Env}}' | grep -qF "$(cat secrets/master_key)" || fail "the master key is in the environment"
step "container limits"

code=$($server create-organization acme "Acme Test" owner@acme.test | grep -oE 'lmcsetup_[A-Za-z0-9_-]+')
api() { web -b jar -c jar -H 'x-lmcode-request: 1' -H 'content-type: application/json' "$@"; }
api -X POST "$base/v1/auth/code" -d "{\"organization\":\"acme\",\"code\":\"$code\"}" >/dev/null
api "$base/v1/me" | grep -q '"owner@acme.test"' || fail "sign-in"
api -X POST "$base/v1/teams" -d '{"name":"Before backup"}' >/dev/null
step "first organization and sign-in"

file=$(./backup.sh backups)
[ "$(stat -c %a "$file")" = 600 ] || fail "other users can read the backup"
api -X POST "$base/v1/teams" -d '{"name":"After backup"}' >/dev/null
! ./restore.sh "$file" 2>/dev/null || fail "restore did not ask for --replace"
cp "$file" broken.dump; printf x >>broken.dump; sed 's/ .*/  broken.dump/' "$file.sha256" >broken.dump.sha256
! ./restore.sh broken.dump --replace >/dev/null 2>&1 || fail "a changed backup was accepted"
./restore.sh "$file" --replace >/dev/null 2>&1 || fail "restore"
teams=$(api "$base/v1/teams")
grep -q "Before backup" <<<"$teams" || fail "the backup is missing data"
! grep -q "After backup" <<<"$teams" || fail "the restore kept newer data"
$server verify-audit acme | grep -q '"ok": true' || fail "the audit trail does not verify after the restore"
step "backup and restore"

mv secrets/master_key old_key
(umask 077; openssl rand -base64 32 >secrets/master_key); chmod 444 secrets/master_key
docker compose up -d --force-recreate --no-deps server >/dev/null 2>&1
for _ in $(seq 40); do docker compose logs --tail 5 server 2>&1 | grep -q "does not open the stored data" && refused=1 && break; sleep 0.25; done
[ "${refused:-}" ] || fail "the server started with the wrong master key"
mv -f old_key secrets/master_key
docker compose up -d --force-recreate --no-deps --wait server >/dev/null 2>&1
step "a wrong master key stops the start"

docker compose stop server >/dev/null 2>&1
[ "$(docker inspect "$(docker compose ps -aq server)" --format '{{.State.ExitCode}}')" = 0 ] || fail "the server did not stop cleanly"
step "graceful shutdown"
