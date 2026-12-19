# Session purge

Right-click any session in the sidebar and choose **Permanently delete session** (彻底删除会话), the last entry below **Archive session**. The action opens a confirmation dialog before anything is removed.

## What the dialog shows

- The session title and the size of its durable log directory. The log directory, the session's projection-cache document and its workspace accounting are always removed with the session; they are not optional.
- The full conversation history goes with it. Derived subagent, side and rewound sessions are purged together with the parent and listed by title in the dialog.
- Forks you created are your own copies of the conversation: they survive the purge, and the dialog says how many are kept.
- **Associated files**: every image or file attachment DSH stored for the session or its descendants. Each row shows the name, the stored path and the size. When several files are listed they are all checked by default; uncheck any you want to keep.
- Files whose stored object is also referenced by another session are listed with a "shared, kept" note, stay unchecked and cannot be checked: deleting a shared object would break the sessions that keep referencing it.
- If detection fails, the dialog says so and still allows deleting the session itself; its file list is unavailable and the files are kept.

## What deletion does

1. Cancels a running turn and stops the session's work through the workspace archive machinery, so jobs, schedules and subagents release it.
2. Detaches the session from every workspace, drops its pin and archive entry.
3. Removes the session's durable log directory (all format generations and its lock file) and its projection-cache document.
4. Unlinks the attachment objects you confirmed.

The full-text search index reconciles itself against session storage and drops the removed rows on its next pass; reading state lives in memory only. After the registry write the sidebar refreshes on its own.

## Limits

- The session's files inside your project directories are never touched: this purges DSH's own storage, not your workspace.
- A session open in another tab stays in memory until that tab closes or the app restarts; its storage is already gone and nothing is written back.
- Deletion is immediate and irreversible; there is no recycle bin and no undo.
