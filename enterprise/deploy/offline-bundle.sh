#!/bin/bash
# Packs everything an air-gapped server needs into one file. Run it on a
# computer with internet access, after building the server image.
#   ./offline-bundle.sh [output.tar]
set -euo pipefail
cd "$(dirname "$0")"
out=$(realpath -m "${1:-lmcode-enterprise-offline.tar}")
images=("${LMCODE_IMAGE:-lmcode-enterprise-server:0.1.0}" "${LMCODE_POSTGRES_IMAGE:-postgres:18}" "${LMCODE_PROXY_IMAGE:-caddy:2}")
for image in "${images[@]}"; do docker image inspect "$image" >/dev/null 2>&1 || docker pull "$image"; done
work=$(mktemp -d "$(dirname "$out")/.offline.XXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/lmcode-enterprise/docs"
cp -r compose.yml Caddyfile ./*.sh kubernetes "$work/lmcode-enterprise/"
cp ../../docs/ENTERPRISE_*.md "$work/lmcode-enterprise/docs/" 2>/dev/null || true
docker save "${images[@]}" | gzip -1 >"$work/lmcode-enterprise/images.tar.gz"
cat >"$work/lmcode-enterprise/install.sh" <<'INSTALL'
#!/bin/bash
# Checks the bundle and loads the images. Then continue with ./setup.sh.
set -euo pipefail
cd "$(dirname "$0")"
sha256sum --quiet -c SHA256SUMS
docker load -i images.tar.gz
echo "Continue with: ./setup.sh <host name>"
INSTALL
chmod +x "$work/lmcode-enterprise/install.sh"
(cd "$work/lmcode-enterprise" && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum >SHA256SUMS)
tar -C "$work" -cf "$out" lmcode-enterprise
sha256sum "$out"
