# Contextpoint

Stop re-explaining your coding task to AI.

## What it does

When you work with Claude, Codex, or Cursor across multiple sessions, you end up re-pasting the same context every time. Contextpoint saves your current task, constraints, and what already failed — then compiles it into a compact prompt you can paste into any AI tool.

## How it works

1. Open a project in VS Code
2. Click `+ task` in the Contextpoint panel and describe what you are building
3. Add constraints (things the AI must not change) and failed attempts (what already broke)
4. Hit `compile prompt` — Contextpoint generates a compact markdown prompt and copies it to clipboard
5. Paste it into Claude, Codex, Cursor, or ChatGPT

The compiled prompt includes your task, constraints, failed attempts, notes, git branch, and changed files. It skips everything that doesn't matter.

## Why

AI tools lose context between sessions. You end up re-explaining the same constraints and re-hitting the same dead ends. Contextpoint keeps a running record of what matters and compresses it on demand.

## Privacy

Everything is local. Contextpoint reads your repo locally and generates a prompt you review before sending anywhere. No account, no backend, no upload.

## Install

Search `Contextpoint` in the VS Code Marketplace or install from the `.vsix` file directly.

## Commands

All commands are available from the panel or via `Ctrl+Shift+P`:

- `Contextpoint: Start New Task`
- `Contextpoint: Add Constraint`
- `Contextpoint: Add Note`
- `Contextpoint: Add Failed Attempt`
- `Contextpoint: Save Snapshot`
- `Contextpoint: Compile Prompt`
- `Contextpoint: Send to Claude` (bound to `Ctrl+Alt+S`)

## Claude Code integration (MCP)

Contextpoint ships an MCP server bundled inside the extension. It is not published to npm, so `npx contextpoint` will not work.

To connect it, pick **Claude Code** as your target and press **Connect Claude Code** in the Contextpoint panel (or run `Contextpoint: Connect Claude Code (MCP)` from the command palette). This writes a project-level `.mcp.json` that points Claude Code at the bundled server. Then open Claude Code in the same project folder and approve the `contextpoint` server when prompted (run `/mcp` if it was already open).

Once connected, Claude Code can call `get_context`, `add_constraint`, `add_failed_attempt`, `add_note`, `save_checkpoint`, and `get_state` on your project state.

## Local state

Contextpoint saves state to `.checkpoint/state.json` in your project root. This folder is local only — add it to your `.gitignore`.

Contextpoint also auto-generates a `CLAUDE.md` at the project root so Claude Code picks up your task, constraints, failed attempts, and last snapshot on every session start.

## Roadmap

- Auto-detect task from recent commit messages ✓
- Branch-change warnings ✓
- MCP server support for Claude Code ✓
- One-click send to Claude subscription (deep link) or API ✓

## License

MIT
