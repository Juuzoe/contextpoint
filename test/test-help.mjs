// The info button opens a single instructions panel with real content.

import { createRequire } from "node:module";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execSync } from "node:child_process";

const require = createRequire(import.meta.url);
const REPO = fileURLToPath(new URL("..", import.meta.url));

let created = [];
let revealed = 0;
const vscodeMock = {
  workspace: { workspaceFolders: undefined, createFileSystemWatcher: () => ({ onDidChange() {}, onDidCreate() {}, dispose() {} }), textDocuments: [], asRelativePath: (u) => u },
  RelativePattern: class {},
  Uri: { parse: (s) => ({ toString: () => s }), from: () => ({ toString: () => "" }) },
  ViewColumn: { Active: -1 },
  commands: { registerCommand: () => ({ dispose() {} }), executeCommand: async () => {} },
  window: {
    createOutputChannel: () => ({ clear() {}, appendLine() {}, show() {} }),
    showInformationMessage: async () => {}, showWarningMessage: async () => {}, showErrorMessage() {}, showInputBox: async () => undefined,
    setStatusBarMessage() {}, registerWebviewViewProvider: () => ({ dispose() {} }),
    createWebviewPanel: (id, title, col, opts) => {
      const panel = {
        id, title, col, opts,
        webview: { cspSource: "vscode-resource:", html: "" },
        reveal: () => { revealed++; },
        onDidDispose: (fn) => { panel._dispose = fn; },
        dispose: () => panel._dispose && panel._dispose(),
      };
      created.push(panel);
      return panel;
    },
  },
  env: { clipboard: { writeText: async () => {} }, openExternal: async () => true },
};
const orig = Module._resolveFilename;
Module._resolveFilename = function (r, p, ...x) { if (r === "vscode") return "vscode-mock"; return orig.call(this, r, p, ...x); };
require.cache["vscode-mock"] = { id: "vscode-mock", filename: "vscode-mock", loaded: true, exports: vscodeMock };

let pass = 0, fail = 0;
const ok = (m) => { console.log("  ✓ " + m); pass++; };
const bad = (m, e) => { console.error("  ✗ " + m + (e ? "\n      -> " + e : "")); fail++; };
const check = (c, m, e) => c ? ok(m) : bad(m, e);

const { ContextpointSidebarProvider } = require(join(REPO, "dist/views/SidebarProvider.js"));
const { showHelp } = require(join(REPO, "dist/views/helpPanel.js"));

// scratch repo so render has something to show
const ws = join(tmpdir(), "help-" + Date.now());
mkdirSync(ws, { recursive: true });
execSync("git init", { cwd: ws, stdio: "ignore" });
writeFileSync(join(ws, "a.txt"), "x");
execSync("git add -A", { cwd: ws, stdio: "ignore" });
execSync('git commit -m "feat: seed"', { cwd: ws, stdio: "ignore", shell: true,
  env: { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@t" } });
mkdirSync(join(ws, ".contextpoint"), { recursive: true });
writeFileSync(join(ws, ".contextpoint/state.json"), JSON.stringify({
  version: 1, taskId: "t", taskGoal: "Task", status: "active",
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  constraints: [], nonGoals: [], notes: [], failedAttempts: [], importantFiles: [], checkpoints: [],
}));

console.log("\n[help] info button in the sidebar top-right");
{
  const p = new ContextpointSidebarProvider(ws, vscodeMock.Uri.parse(REPO));
  p.hasApiKey = false; p.aiProvider = "code";
  const html = p["getHtml"]({ cspSource: "self" });
  check(/class="topbar"/.test(html), "topbar present");
  check(/class="info-btn"[^>]*data-cmd="showHelp"/.test(html), "info button posts showHelp");
}

console.log("\n[help] showHelp opens one panel with real content");
{
  created = []; revealed = 0;
  showHelp();
  check(created.length === 1, "a webview panel is created");
  const panel = created[0];
  check(panel.title === "Contextpoint — How it works", "panel titled", panel.title);
  const h = panel.webview.html;
  check(h.includes("Send to Claude"), "explains Send");
  check(h.includes("Ctrl+Alt+S"), "documents the shortcut");
  check(h.includes("Failed attempt"), "explains failed attempts");
  check(h.includes("CLAUDE.md"), "explains CLAUDE.md");
  check(h.includes("MCP"), "explains MCP");
  check(!h.includes("Checkpoint"), "no stale 'Checkpoint' name in help", "help still says Checkpoint");
  check(!/—/.test(h.replace(/Contextpoint — How it works/, "")), "no em dashes in body copy");
}

console.log("\n[help] second click reveals the same panel (no duplicate)");
{
  showHelp();
  check(created.length === 1, "still only one panel", "created " + created.length);
  check(revealed === 1, "existing panel revealed");
  // dispose then reopen creates a fresh one
  created[0].dispose();
  showHelp();
  check(created.length === 2, "reopens after dispose");
}

rmSync(ws, { recursive: true, force: true });
console.log(`\n=== ${pass} passed, ${fail} failed ===`);
process.exit(fail ? 1 : 0);
