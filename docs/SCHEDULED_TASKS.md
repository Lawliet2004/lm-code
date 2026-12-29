# Scheduled tasks

LM Code runs scheduled prompts while the desktop process is running, including when its window is hidden in the tray. No system service is installed. Existing saved definitions start inactive.

## Start a schedule

1. Open Settings → Scheduled tasks.
2. Create a task with a registered project, a prompt and a model.
3. Choose the current checkout or a new worktree.
4. Select a new thread per run or reuse the task's own thread.
5. Save the definition.
6. Turn on the task and confirm automatic submission.

**Draft** adds text to the current composer. **Run now** queues an additional execution for an active task. **Cancel** stops a queued or running occurrence. Pause before editing or deleting a schedule. Activation after a pause starts a new schedule and thread association.

LM Code API turns use Ask access with workspace tools. Ordinary permission rules apply. Connected agents receive the prompt unchanged and enforce their own permission policies. A request waiting for input holds its checkout and one of the two scheduled slots. Open its thread to respond. Created worktrees and branches stay on disk for review.

## Approval steps

Use **Add approval step** to append up to eight prompts after the first prompt. The schedule starts only the first step automatically. After a successful step, the run waits for approval. Open its thread to check the result, then select **Review and continue** to confirm the next prompt. Each step uses the same thread and checkout within that run.

Waiting steps survive desktop restarts. **Cancel** ends the remaining steps. A failed or interrupted step stops the sequence. An interrupted operation may already have changed files, so check the thread and checkout before starting another run.

## Timing and recovery

Intervals begin at activation. Fixed times and one-time dates use the computer's local clock. An empty weekday selection means daily. A nonexistent local time on a daylight-saving transition is skipped for recurring schedules. Ambiguous or nonexistent one-time dates are rejected.

The desktop stores active definitions, occurrence IDs and run history in its SQLite settings. Up to two scheduled runs execute at once. Runs in a project's own checkout take turns, and runs in new worktrees can work beside them. A task can have only one outstanding occurrence. Multiple elapsed deadlines are combined into one catch-up occurrence. A missed one-time run fires when the app returns. An interrupted run is marked for review after restart and is never automatically replayed. Check its thread before running it again.

## Local webhook

1. Create and activate a webhook task.
2. Expand **Local webhook**.
3. Copy the private URL into the local integration.
4. POST with an **Idempotency-Key** header unique to the delivery.

For example, with the URL in the environment variable `LM_CODE_WEBHOOK`, send an empty request from a local terminal.

```sh
curl --fail-with-body --request POST --header 'Idempotency-Key: build-124' "$LM_CODE_WEBHOOK"
```

Only the saved prompt is used. Request data never becomes prompt text. The listener binds to 127.0.0.1 on port 47831 while a webhook is active. It rejects browser Origin headers, unexpected Host values, missing keys and transfer encoding. Use a printable ASCII key of 1–128 characters without spaces. Headers must fit in 8 KiB and 32 fields. Treat the URL as a secret. Pausing revokes it and reactivation generates a fresh URL.

HTTP 202 acknowledges a queued or previously accepted delivery. HTTP 400 indicates invalid input, 404 an unknown endpoint and 409 a busy task or queue error. Reuse the key when retrying an uncertain delivery. Duplicate detection lasts while its record remains in the shared history of 500 runs. Check the run log for actual completion.
