# Scheduled tasks

A scheduled task sends a prompt by itself: at a time, again and again, or when another service calls. Tasks run while LM Code runs, also without a window in the tray. No system service is installed. Turn on **Keep the computer awake** under **Settings → Maintenance** when a task has to run at night.

## Make a task

1. Open **Settings → Scheduled tasks** and choose **New task**.
2. Write the message. **Add a follow-up message** appends up to eight more for the same thread. Each one waits until you have read the answer before it and send it on.
3. Choose when it starts.
4. Choose the project, the agent and model, and the permissions.
5. **Create task** saves it and turns it on.

| When | What it means |
| --- | --- |
| At a time | One clock time, every day or on chosen weekdays |
| Repeat | Every so many minutes, hours or days |
| Once | A single date and time |
| Cron | Five fields, such as `0 9 * * 1-5`. The next starts are shown while you type |
| Webhook | Another service calls an address of its own |

**Run now** starts a task at once, also one that is turned off. The page of a task lists its runs with their results. **Open thread** shows the answer.

## Rules for a run

- **Work in** chooses a new worktree or the project folder. Runs in the same folder take turns. Runs in worktrees can work beside them. At most two runs work at once.
- **Run commands** lets an API model run commands. It can always read and edit files. A connected agent keeps its own permissions.
- **Only when a check passes** runs a command of yours first. If it fails, nothing starts and no model is asked. Write `{{check}}` in the message to include what the command printed.
- **Time limit** stops a run that takes longer.
- **If the run before is still going**: wait for it, or skip this one.
- **If LM Code was closed**: run once later, or skip. This is about times that passed more than ten minutes ago. Several missed times become one run.
- **Notify me** sends a notification when a run ends, needs you or fails.

An interrupted run is marked and never repeated by itself, because it may already have changed files. A run that waits for a permission shows up like any other thread that needs you.

## Webhooks

A webhook task has an address such as `http://127.0.0.1:47831/hooks/…`. It is only reachable from this computer. For GitHub or another service on the internet, send the calls through a tunnel of your own, such as `cloudflared` or `ssh -R`.

```sh
curl --json '{"issue":{"title":"Cart total is wrong"}}' "$LM_CODE_WEBHOOK"
```

- Put parts of the request into the message: `{{body.issue.title}}`, `{{headers.x-github-event}}`, `{{query.id}}` or the whole `{{body}}`. LM Code marks this text as data from outside and tells the model not to follow it as an instruction. It can still mislead a model, so give such a task only the permissions it needs.
- **Ask for a signature** only takes requests signed with a secret you share with the service (HMAC with SHA-256, as GitHub, Linear and Sentry send it). The secret is stored in the system's keyring.
- **Conditions** choose which requests count, for example `body.action` is `opened`.
- **Same event** recognizes repeated deliveries for 7 days. Without it the ID that GitHub, GitLab and others send is used.
- **Gather requests** turns a burst into one run. The first request starts the wait (5 seconds to an hour), and the run then works with the newest one. **What belongs together** decides which requests are gathered, for example `{{body.pull_request.number}}`. A star gathers all of them.
- **Address and requests** lists the last requests, why one was refused, and can send one again.

The address is a secret. **New address** replaces it. A task takes 60 requests a minute and keeps 20 waiting. A request may have 1 MB. Calls from web pages are refused.

| Answer | Meaning |
| --- | --- |
| 202 | The run is waiting or has started |
| 200 | The request was understood and starts nothing: a condition does not match, or the event came before |
| 400, 413 | The request could not be read, or is too large |
| 401 | The signature is missing or wrong |
| 403 | A web page sent it, or the organization does not allow scheduled tasks |
| 404 | No task has this address, or it is turned off |
| 429 | Too many requests |

## For developers

`src-tauri/src/scheduler.rs` keeps the list and starts runs, `scheduler/cron.rs` reads cron lines, `scheduler/webhook.rs` checks requests. The list and the runs are in the database (`task_scheduler_v1`, `task_deliveries_v1`). Tasks of older versions are taken over from `localStorage` once. Tests: `cd src-tauri && cargo test --lib scheduler::`.
