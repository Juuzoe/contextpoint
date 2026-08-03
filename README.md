# Contextpoint

Stop re-explaining your coding task to AI.

## What it does

When you work with Claude, Codex, or Cursor across multiple sessions, you end up re-pasting the same context every time. Contextpoint keeps your current task, your constraints, and what already failed — then compiles it into a compact prompt and sends it where you want it.

It starts working before you type anything: open a git repo and Contextpoint detects your task from your latest commit.

## How it works

1. Open a project in VS Code and click the Contextpoint icon in the activity bar
2. Contextpoint detects a task from your last commit — accept it, or rename it with a click
3. Add constraints (what Claude must not change) and failed attempts (what already broke)
4. Hit **send** (or `Ctrl+Alt+S`) — the prompt is compiled and handed to Claude

The compiled prompt includes your task, constraints, failed attempts, notes, git branch, changed files, and open editor files. It leaves out everything else.

## Where it sends

Pick once on first run, change any time via **Contextpoint: Change AI Provider**:

- **Claude Code** — opens a session rooted in your project folder
- **Claude desktop app**
- **claude.ai** in your browser
- **Anthropic API** — paste a key and get the response inline in VS Code

The first three use your existing Claude subscription. Only the API option needs a key.

## Claude Code integration (MCP)

Contextpoint ships an MCP server, so Claude Code can read and update your context directly — no copy-paste.

**Setup is one click:** run **Contextpoint: Connect Claude Code (MCP)** from the panel or the command palette. It writes a project-scoped `.mcp.json` pointing at the server bundled inside the installed extension, and preserves any other MCP servers you already have configured.

Restart Claude Code and it can call:

| Tool | What Claude can do |
| --- | --- |
| `get_context` | Read your compiled context |
| `add_constraint` | Record a rule it must not break |
| `add_failed_attempt` | Record a dead end so it isn't retried |
| `add_note` | Save reference info |
| `save_checkpoint` | Snapshot progress with branch and commit |
| `get_state` | Read the raw state |

> Contextpoint is not published on npm, so an `npx contextpoint` MCP entry will not work. Use the one-click command above, which wires an absolute path to the bundled server.

## Auto-generated CLAUDE.md

On every compile and every snapshot, Contextpoint writes a `CLAUDE.md` to your project root. Claude Code reads it automatically at session start, so your task, constraints, failed attempts, and last snapshot are already loaded before you type.

## Branch-change detection

Switch branches and Contextpoint notices, warns you that your context may be stale, and offers to save a snapshot before you lose the thread.

## Privacy

Everything is local. Contextpoint reads your repo on your machine and compiles a prompt you review before anything is sent. No account, no backend, no telemetry, no upload. Your Anthropic API key, if you use one, is stored in VS Code's secret storage.

## Install

Search **Contextpoint** in the VS Code Marketplace, or install the `.vsix` directly:

```bash
code --install-extension contextpoint-1.0.0.vsix
```

## Commands

Available from the panel or via `Ctrl+Shift+P`:

| Command | |
| --- | --- |
| `Contextpoint: Send to Claude` | `Ctrl+Alt+S` / `Cmd+Alt+S` |
| `Contextpoint: Compile Prompt` | |
| `Contextpoint: Start New Task` | |
| `Contextpoint: Rename Task` | |
| `Contextpoint: Add Constraint` | |
| `Contextpoint: Add Note` | |
| `Contextpoint: Add Failed Attempt` | |
| `Contextpoint: Save Snapshot` | |
| `Contextpoint: Connect Claude Code (MCP)` | |
| `Contextpoint: Change AI Provider` | |
| `Contextpoint: Set Anthropic API Key` | |
| `Contextpoint: Reset AI Settings` | |
| `Contextpoint: How It Works` | |

## Local state

Contextpoint stores state in `.contextpoint/state.json` in your project root. It's local only — add `.contextpoint/` to your `.gitignore`.

`CLAUDE.md` is written to the project root too. Unlike the state file, you may want to commit that one so your team shares the same context.

## Development

```bash
npm install
npm test     # 230 tests across 11 suites
npm run build
```

## License

MIT

---

Built by [Maksym Gavrylenko](https://github.com/Juuzoe) — [Valten Studio](https://github.com/Juuzoe/contextpoint)
