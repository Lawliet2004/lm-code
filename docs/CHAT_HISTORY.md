# Thread history and recovery

## Find a message

Press **Ctrl+K** to search every thread, or **Ctrl+F** to find text in the open one.

**Ctrl+K** filters by project, model, message type and date. The date filter uses the thread's last update. The model filter uses the model saved for that thread. Filters also work without any text. A file path can match text in a tool record. The names of attached files are searched, but their images, PDFs and videos are not. This search does not scan files on disk.

Choose **Save search** to keep the current text and filters under a name. You can keep 30, and they stay on this device. A window such as "last 7 days" moves with today's date.

**Ctrl+F** counts matches in the whole thread, including parts that are not loaded. **Enter** and **Shift+Enter** move between them and load older messages as needed. While a response is running, a match in an unloaded part opens when it finishes. Tool output and private reasoning are not searched.

The first search of three or more characters builds a local index. This can take time on a large history. Shorter searches scan message text. **Settings → Storage → Clear search cache** removes the index and keeps the threads. The next eligible search rebuilds it.

Opening a long thread loads its latest 60 turns. Load earlier turns to read further back. An older search result or bookmark opens the turns around it. Retry, review and undo wait until the latest messages are loaded again. **Jump to latest message** loads them, and so does sending a message.

## Save or branch from a reply

Use the bookmark icon on a prompt or reply and enter a name. The command palette lists bookmarks for the open thread and finds the ones of other threads when you type. Bookmark labels and message IDs stay on this device.

**Browse bookmarks** in the command palette lists the bookmarks of every thread. It searches their names, the message text, and thread and project names. Open, rename or remove a bookmark there. Threads in the Trash and side chats are left out. A bookmark whose message was deleted can only be removed.

The notebook icon beside it is different: it saves a summary you edit to [project memory](LOCAL_CODE_SEARCH.md).

- **Export bookmarked messages** saves the selected messages from the current thread.
- **Export project threads and tool history** excludes side chats and Trash. Review tool output before sharing a file.
- **Duplicate thread through latest reply** branches at the last completed assistant reply. Pending prompts after it stay in the original.
- **Edit and resend** and **Edit in a new thread** keep the attachments of the original prompt. Remove the ones you no longer need before sending.

Exports support Markdown and JSON and have a 64 MiB limit.

## Recover a thread or project

**Settings → Archive and Trash** lists archived threads and Trash separately. Restore a thread from either one. An archived thread moves to Trash first; only Trash offers **Delete permanently**, which cannot be undone.

Removing a project leaves files on disk. Choose **Keep threads** to move the threads to No Project. The Archive and Trash page keeps up to 20 removed project entries. Restoring a project can reconnect threads that have not been moved elsewhere. Custom project settings are excluded. **Delete threads permanently** bypasses Trash.

## Queued messages

The sidebar shows how many messages wait in each thread, and marks a queue that is paused. A queue is also held when the last response failed.

## Reopen editors

Enable **Restore open editors at startup** in **Settings → Maintenance**. It remembers up to 20 editor paths for the last workspace. Save edits before closing the app. Unsaved text, terminals and running commands are excluded.

## Manage storage and startup

**Settings → Storage → Tool artifacts per thread** lets you choose 64, 128, 256, 512 or 1024 MiB. The default is 256 MiB. Review the number of threads above your chosen limit before saving. The next new artifact in each thread triggers cleanup. This can permanently remove the full contents of older tool results, so a link in an old message may no longer open. Messages, compaction archives and the latest output stay available. Compaction archives retain their separate 256 MiB safety ceiling. SQLite can reuse freed pages without shrinking the database file.

**Settings → Maintenance → Lightweight startup** takes effect on the next launch. It delays automatic account checks by two seconds and skips the initial external-editor scan. Manual account refresh still works. The app waits for account selection before sending a prompt. Thread recovery and the separate restore-editors preference still run.

Long transcripts mount a window of nearby turns. Use **Ctrl+F**, **Ctrl+K** or the turn navigator to reach offscreen content. Text selection can only cover mounted text. Use export for a complete copy.
