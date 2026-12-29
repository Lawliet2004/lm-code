# Measuring LM Code memory on Linux

**Settings → Diagnostics** shows the backend's current and peak resident memory. The peak covers the lifetime of that process. WebKit uses separate processes.

## Sample the desktop application

Run `scripts/profile-native.py PID --samples 30 --interval 2` with the PID of the running `lm-code` process. The script reads Linux process accounting and prints CSV. It samples the backend and direct WebKit children. It excludes tools, terminals, other descendants and the development server. RSS counts resident pages in one process. PSS divides shared pages between the processes using them, so use the total PSS column to compare samples.

For a repeatable comparison, use the same build, workspace, conversation and window size. Sample after startup, scroll through a long chat, switch to a fresh conversation, then let the application settle. Repeat the sequence to check whether the settled baseline continues to grow. Short samples cannot establish whether memory leaks.

## Compare database reads

Run `scripts/profile-transcript.sh` from the checkout. It launches separate Rust test processes for a full read and the initial 60-turn page. Each builds a temporary database with 4,000 prompts and 4,000 replies of 8 KiB each. The fixture never opens your chat database. Compare loaded RSS minus pre-read RSS. The final reading is taken after dropping the message vector. Allocator and mapped database pages may remain resident.

Two local debug runs produced the following results.

| Read | Additional RSS | Read time |
| --- | ---: | ---: |
| Full history | 71.0–71.6 MiB | 55.8–66.1 ms |
| Latest page | 2.0–2.6 MiB | 0.9–1.7 ms |

These measurements cover SQLite reads into Rust objects. Rendering, IPC, startup and opening a search hit are separate costs. An independent 15-second observation of the running development app and three WebKit helpers measured 413–421 MiB combined PSS. It had no controlled interaction workload.

## Repeat native navigation with fixture data

Use an embedded Tauri build containing the current frontend. The launcher requires Linux, Xvfb, D-Bus, AT-SPI, Pillow and the X11 utilities. Use a fresh output directory. The script opens a private display and creates a separate database for synthetic chats.

```sh
LMCODE_NATIVE_BINARY=/path/to/embedded/lm-code \
LMCODE_REVIEW_HISTORY=500 LMCODE_REVIEW_CYCLES=30 \
LMCODE_REVIEW_PENDING=1 node scripts/native-response-review.mjs .local/qa/navigation-run
```

Each cycle opens the chat, loads an older page, jumps to the first and last loaded turn and returns home. The launcher records one backend and WebKit sample per cycle in `navigation-memory.csv`. It also exercises reasoning, command details, file review and sources. Use at least 120 earlier turns and 1–100 cycles. Omit the cycle count for the shorter UI check.

Compare the later cycles under similar memory pressure. Starting or closing other WebKit apps can change proportional memory, and swapping can lower resident memory even while allocations grow.

## Distinguish WebKit growth from swap activity

For a 20-minute observation, run the following against a single LM Code PID.

```sh
python3 scripts/profile-native.py PID --processes --samples 241 --interval 5 > processes.csv
```

Group samples by PID. A new WebKit process starts a new series. Compare the sum of anonymous PSS and swap PSS across the same WebKit children at equivalent points in each cycle. A rise in resident pages accompanied by a similar fall in swap can indicate pages moving back into RAM. This sum approximates the anonymous memory footprint. It includes allocator reserves and does not measure live JavaScript objects. Missing kernel counters are blank.

Set `LMCODE_REVIEW_PAUSE_SECONDS=10` for the navigation run above to let WebKit settle at home before each sample. The default is zero. Use 80 cycles for about 20 minutes on a machine taking five seconds per navigation. Check elapsed time on your machine. Compare medians over later cycles and record system memory pressure, display settings and whether the app is a development build.
