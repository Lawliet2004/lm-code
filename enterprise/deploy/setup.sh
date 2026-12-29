#!/bin/bash
# Creates the secrets and the .env file for compose.yml. Existing secrets are
# never replaced.
#   ./setup.sh ai.example.com            certificate from ./certs/tls.crt and tls.key
#   ./setup.sh ai.example.com internal   certificate from a local authority (for a trial)
#   ./setup.sh ai.example.com public     certificate from a public ACME authority
set -euo pipefail
cd "$(dirname "$0")"
host=${1:?Enter the host name people will use, such as: ./setup.sh ai.example.com}
tls=${2:-files}
port=${LMCODE_HTTPS_PORT:-443}
case $tls in
  files) value="tls /certs/tls.crt /certs/tls.key" ;;
  internal) value="tls internal" ;;
  public) value= ;;
  *) echo "Choose files, internal or public." >&2; exit 1 ;;
esac
# Containers read the files as another user. The folder keeps other people out.
mkdir -p secrets certs
chmod 700 secrets
secret() { [ -s "secrets/$1" ] || { (umask 077; printf '%s' "$2" >"secrets/$1"); chmod 444 "secrets/$1"; }; }
secret postgres_password "$(openssl rand -hex 32)"
secret database_password "$(openssl rand -hex 32)"
secret database_url "postgres://lmcode:$(cat secrets/database_password)@database/lmcode"
secret master_key "$(openssl rand -base64 32)"
secret metrics_token "$(openssl rand -hex 32)"
if [ -e .env ]; then
  echo ".env exists and was not changed."
else
  cat >.env <<ENV
LMCODE_HOST=$host
LMCODE_PUBLIC_URL=https://$host$([ "$port" = 443 ] || echo ":$port")
LMCODE_HTTPS_PORT=$port
LMCODE_TLS="$value"
# "internal" allows connections only to the hosts in LMCODE_INTERNAL_HOSTS.
LMCODE_OUTBOUND=public
LMCODE_INTERNAL_HOSTS=
ENV
fi
[ "$tls" != files ] || [ -s certs/tls.crt ] || echo "Put your certificate chain in certs/tls.crt and its key in certs/tls.key."
cat <<'NEXT'
Store a copy of secrets/master_key in a safe place that is separate from the
backups. Without it, stored credentials and signing keys cannot be read.

Start:                docker compose up -d --wait
First organization:   docker compose exec server lmcode-enterprise-server create-organization acme "Acme" you@example.com
NEXT
