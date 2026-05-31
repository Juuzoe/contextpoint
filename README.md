# Checkpoint

Stop re-explaining your coding task to AI.

## What it does

When you work with Claude, Codex, or Cursor across multiple sessions, you end up re-pasting the same context every time. Checkpoint saves your current task, constraints, and what already failed — then compiles it into a compact prompt you can paste into any AI tool.

## How it works

1. Open a project in VS Code
2. Click `+ task` in the Checkpoint panel and describe what you are building
3. Add constraints (things the AI must not change) and failed attempts (what already broke)
4. Hit `compile prompt` — Checkpoint generates a compact markdown prompt and copies it to clipboard
5. Paste it into Claude, Codex, Cursor, or ChatGPT

The compiled prompt includes your task, constraints, failed attempts, notes, git branch, and changed files. It skips everything that doesn't matter.

## Why

AI tools lose context between sessions. You end up re-explaining the same constraints and re-hitting the same dead ends. Checkpoint keeps a running record of what matters and compresses it on demand.

## Privacy

Everything is local. Checkpoint reads your repo locally and generates a prompt you review before sending anywhere. No account, no backend, no upload.

## Install

Search `Checkpoint` in the VS Code Marketplace or install from the `.vsix` file directly.

## Commands

All commands are available from the panel or via `Ctrl+Shift+P`:

- `Checkpoint: Start New Task`
- `Checkpoint: Add Constraint`
- `Checkpoint: Add Note`
- `Checkpoint: Add Failed Attempt`
- `Checkpoint: Save Checkpoint`
- `Checkpoint: Compile Prompt`

## Local state

Checkpoint saves state to `.checkpoint/state.json` in your project root. This folder is local only — add it to your `.gitignore`.

## Roadmap

- Auto-detect task from recent commit messages
- Branch-change warnings
- MCP server support for Claude Code

## License

MIT
