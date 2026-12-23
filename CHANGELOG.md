# Changelog

## Unreleased

### New

- See your snapshots in the sidebar, view what each one puts into prompts, and delete the ones you don't want.

## 1.2.0 (22 December 2026)

### New

- Browse and restore archived tasks from the panel, with **Contextpoint: Browse Archived Tasks**, or through the `list_archived_tasks` and `restore_archived_task` MCP tools. Starting a new task archives the old one first.
- Edit and delete constraints, notes and failed attempts in the sidebar. Non-goals and key files now appear there too.
- See the task status in the panel and change it with **Contextpoint: Set Task Status**.
- Anthropic API replies appear as they arrive, and you can cancel them. A notice tells you when a reply was cut off.
- Choose the API model with `contextpoint.model` and the reply limit with `contextpoint.maxOutputTokens`.
- Pick which project to use in a multi-root workspace with **Contextpoint: Choose Folder**.
- Changed files show their path and open on click.

### Changed

- Contextpoint asks before it creates `.contextpoint/state.json`, and offers to add the folder to `.gitignore`.
- The provider picker opens on your first send.
- Commits and branch switches leave a committed `CLAUDE.md` unchanged.
- Automatic snapshots are recorded only for commits made in your clone.
- Connect adds `.mcp.json` to `.gitignore`.
- Token savings count only delivered sends. Totals from older versions restart from zero.
- Prompts include the last snapshot's summary, with its date and time in UTC.
- The sidebar's small text is larger and easier to read.

### Fixed

- A prompt trimmed to its token budget keeps your newest notes.
- Commit snapshots no longer push out the snapshots you saved yourself. The latest 25 of each are kept.
- A `CLAUDE.md` that can't be read is left as it is, and you see a warning. A symlinked `CLAUDE.md` stays a symlink.
- A `CLAUDE.md` saved as UTF-16 or in another encoding besides UTF-8 is left as it is, and you see a warning.
- The same applies to `.gitignore` when Contextpoint adds `.contextpoint/`. Connect also leaves a UTF-16 `.gitignore` as it is.
- The extension and the MCP server take turns writing `state.json`, so neither overwrites the other's changes.
- The sidebar updates when Claude Code saves something over MCP.
- Files open from outside the workspace stay out of prompts.
- The MCP server stops looking for project state at the root of your Git repository.
- Git calls during start-up, sends and edits to saved items no longer freeze VS Code.
