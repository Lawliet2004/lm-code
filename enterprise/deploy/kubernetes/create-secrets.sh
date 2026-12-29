#!/bin/bash
# Creates the secrets for the example, with random values.
#   ./create-secrets.sh [namespace]
# Store the printed master key outside the cluster and separate from backups.
set -euo pipefail
namespace=${1:-lmcode}
kubectl=${KUBECTL:-kubectl}
if $kubectl -n "$namespace" get secret lmcode-server >/dev/null 2>&1; then
  echo "The secret lmcode-server exists. It was not changed." >&2
  exit 1
fi
$kubectl create namespace "$namespace" 2>/dev/null || true
password=$(openssl rand -hex 32)
key=$(openssl rand -base64 32)
$kubectl apply -f - <<YAML
apiVersion: v1
kind: Secret
metadata: { name: lmcode-postgres, namespace: $namespace }
stringData: { postgres-password: "$(openssl rand -hex 32)", database-password: "$password" }
---
apiVersion: v1
kind: Secret
metadata: { name: lmcode-server, namespace: $namespace }
stringData:
  database-url: "postgres://lmcode:$password@lmcode-postgres/lmcode"
  master-key: "$key"
  metrics-token: "$(openssl rand -hex 32)"
YAML
echo "Master key: $key"
