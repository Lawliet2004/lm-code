#!/usr/bin/env bash
# Uses only the installed, verified model. Corpus and timings stay local.
set -euo pipefail
revision=516f4baf13dec4ddddda8631e019b5737c8bc250
export LMCODE_JINA_MODEL="${LMCODE_JINA_MODEL:-${XDG_DATA_HOME:-$HOME/.local/share}/app.lmcode.desktop/retrieval/$revision}"
export TMPDIR="${TMPDIR:-${XDG_CACHE_HOME:-$HOME/.cache}/lm-code-jina/tmp}"
mkdir -p "$TMPDIR"
cd "$(dirname "$0")/../../src-tauri"
log=$(mktemp -d)
echo "Measurement directory $log"
cargo test --lib --config 'profile.test.package.lm-code.opt-level=1' --no-run --message-format=json > "$log/build.json"
bin=$(python3 - "$log/build.json" <<'PY'
import json,sys
print(next(x['executable'] for x in map(json.loads,open(sys.argv[1])) if x.get('executable') and x.get('target',{}).get('name')=='tauri_app_lib'))
PY
)
"$bin" --ignored --exact retrieval::tests::cpu_reference --nocapture
nvidia-smi --query-gpu=timestamp,memory.used --format=csv,noheader -lms 200 > "$log/gpu" &
monitor=$!
nvidia-smi --query-compute-apps=pid,used_memory --format=csv,noheader,nounits -lms 200 > "$log/compute" &
compute=$!
trap 'kill "$monitor" "$compute" 2>/dev/null || true' EXIT
/usr/bin/time -v -o "$log/time" "$bin" --ignored --exact retrieval::benchmark::local_benchmark --nocapture > "$log/report" 2>&1 &
timer=$!
while kill -0 "$timer" 2>/dev/null; do
  pid=$(pgrep -P "$timer" | head -n 1) || true
  if [[ -n "$pid" && -r "/proc/$pid/maps" ]]; then
    grep -Ei 'lib(cuda|nvidia|rocm|hip|vulkan|OpenCL)' "/proc/$pid/maps" >> "$log/libs" || true
    ls -l "/proc/$pid/fd" | grep -E '/dev/(dri|nvidia|kfd)' >> "$log/devices" || true
  fi
  sleep 0.5
done
wait "$timer" || { cat "$log/report"; exit 1; }
cat "$log/report" "$log/time"
test -s "$log/gpu"
kill -0 "$compute"
pid=$(sed -n 's/^snapshot=.* pid=//p' "$log/report")
test -n "$pid"
awk -F, -v pid="$pid" '$1+0==pid {print}' "$log/compute" > "$log/allocations"
cut -d, -f2 "$log/gpu" | sort | uniq -c
wc -l "$log/libs" "$log/devices" "$log/allocations"
for trace in libs devices allocations; do
  test ! -s "$log/$trace" || { echo "Unexpected GPU activity in $trace" >&2; exit 1; }
done
