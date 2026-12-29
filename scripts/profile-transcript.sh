#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../src-tauri"
[[ -r /proc/self/status ]] || { echo "Linux procfs is required" >&2; exit 1; }
for mode in full paged; do
  LM_PROFILE="$mode" cargo test --locked --lib store::transcript::profile_transcript -- --exact --ignored --nocapture
done
