# @local/dsh-session-purge

A DSH bundle that adds **Permanently delete session** (彻底删除会话) to the
session right-click menu, directly below the built-in Archive action.

The Host half (`index.js`) mounts two authenticated routes on the shared API
channel — `POST /api/dsh-session-purge/scan` and
`POST /api/dsh-session-purge/delete` — and owns every destructive step:
stopping the session's work, dropping its workspace accounting, removing its
durable log directory and projection-cache document, and unlinking the
attachment objects the user confirmed. Attachment objects are content-addressed
and shared between sessions, so the scan flags any object another session also
references; those rows stay unchecked and undeletable.

The Client half (`client.js`) registers the menu contribution (order 700 with
`afterContent`, which is the footer slot the Archive action occupies), a trash
glyph for the `contextMenu.icon` slot, and one confirmation dialog in
`shell.overlay`: standard modal behaviour (mask and Escape cancel, focus trap,
focus return), a checkbox list of associated files checked by default, and the
two standard actions — confirm or cancel.

Install with **Plugins → Add plugin** pointing at this directory, or with
`plugin_manager install_bundle`. Nothing runs while the page is idle.