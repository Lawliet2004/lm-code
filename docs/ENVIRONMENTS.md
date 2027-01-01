# Environments

**Settings → Environments** shows the computer your agents work on: its system, the programs LM Code uses with their versions, and what is missing.

## Where programs are found

An app started from the desktop gets a shorter `PATH` than a terminal. Programs from Homebrew, nvm, mise or a folder of your own would then be missing. LM Code therefore asks your shell for its `PATH`:

- The first start from the desktop waits up to 2.5 seconds for the shell. Later starts use what was found then, and ask again in the background for the next start.
- Folders you add with **Add folder** come first, then those of the shell, then those of the system.
- Started from a terminal, LM Code keeps that terminal's order first, so an active virtual environment stays active.
- Windows gives every program the same `PATH`, so only your own folders are added there.

A change counts after a restart. The page offers one. The choice is stored in `environment.json` in the data folder, because it is needed before the database is open.

## Other computers

**Other computers** opens LM Code on another machine in the browser panel. Paste a pairing link of that computer, or write what you would write after `ssh`, such as `me@studio`, `me@studio:2222` or a name from your SSH configuration.

- LM Code uses your own `ssh` with its keys and known hosts. It never asks for a password. If the first sign-in needs you, the page shows the command to run in a terminal.
- **Ports** in the menu brings servers of the other computer here under the same number, so `localhost:3000` there is `localhost:3000` here. Only this computer can use them.
- A lost connection is opened again. **Connect at start** opens it with LM Code. All connections end with LM Code.
- Pairing links made for "This computer only" work here once the SSH connection is open.

**Open a thread from another computer** opens a `.lmthread` file made with **Continue elsewhere** in the menu of a thread there. It carries the messages and, if you want, unpushed commits and uncommitted edits.

## For developers

`src-tauri/src/tunnels.rs` runs one `ssh` for each computer, `thread_file.rs` writes and opens thread files.

`src-tauri/src/environment.rs`. `environment::adopt()` is the first line of `run()`, before other threads exist. Tests: `cargo test --lib environment::`.
