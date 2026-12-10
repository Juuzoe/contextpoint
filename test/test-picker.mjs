// Proves the "set up claude" button chain: the button must be clickable
// (not disabled) and must post a command the handler actually routes.

import { createRequire } from "node:module";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execSync } from "node:child_process";

const require = createRequire(import.meta.url);
const REPO = fileURLToPath(new URL("..", import.meta.url));

const quickPickCalls = [];
let quickPickReturns = [];
const vscodeMock = {
  workspace: { workspaceFolders: undefined, createFileSystemWatcher: () => ({ onDidChange: () => {}, onDidCreate: () => {}, dispose: () => {} }), textDocuments: [], asRelativePath: (u) => u },
  RelativePattern: class {},
  Uri: { parse: (s) => ({ toString: () => s }), from: () => ({ toString: () => "" }) },
  commands: { registerCommand: () => ({ dispose: () => {} }), executeCommand: async () => {} },
  window: {
    createOutputChannel: () => ({ clear: () => {}, appendLine: () => {}, show: () => {} }),
    showInformationMessage: async () => undefined,
    showWarningMessage: async () => undefined,
    showErrorMessage: () => {},
    showInputBox: async () => undefined,
    showQuickPick: async (items, opts) => {
      quickPickCalls.push({ items, opts });
      return quickPickReturns.shift();
    },
    setStatusBarMessage: () => {},
    registerWebviewViewProvider: () => ({ dispose: () => {} }),
  },
  env: { clipboard: { writeText: async () => {} }, openExternal: async () => true },
};
const orig = Module._resolveFilename;
Module._resolveFilename = function (r, p, ...x) { if (r === "vscode") return "vscode-mock"; return orig.call(this, r, p, ...x); };
require.cache["vscode-mock"] = { id: "vscode-mock", filename: "vscode-mock", loaded: true, exports: vscodeMock };

function mkRepo(withState) {
  const ws = join(tmpdir(), "pick-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7));
  mkdirSync(ws, { recursive: true });
  execSync("git init", { cwd: ws, stdio: "ignore" });
  writeFileSync(join(ws, "a.txt"), "x");
  execSync("git add -A", { cwd: ws, stdio: "ignore" });
  execSync('git commit -m "feat: seed commit here"', { cwd: ws, stdio: "ignore", shell: true,
    env: { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@t" } });
  if (withState) {
    mkdirSync(join(ws, ".contextpoint"), { recursive: true });
    writeFileSync(join(ws, ".contextpoint/state.json"), JSON.stringify({
      version: 1, taskId: "t", taskGoal: "Task", status: "active",
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      constraints: [], nonGoals: [], notes: [], failedAttempts: [], importantFiles: [], checkpoints: [],
    }));
  }
  return ws;
}

let pass = 0, fail = 0;
const ok = (m) => { console.log("  ✓ " + m); pass++; };
const bad = (m, e) => { console.error("  ✗ " + m + (e ? "\n      -> " + e : "")); fail++; };
const check = (c, m, e) => c ? ok(m) : bad(m, e);

const { ContextpointSidebarProvider } = require(join(REPO, "dist/views/SidebarProvider.js"));
const { chooseProvider } = require(join(REPO, "dist/commands/chooseProvider.js"));

function render(ws, provider) {
  const p = new ContextpointSidebarProvider(ws, vscodeMock.Uri.parse(REPO));
  p.hasApiKey = false;
  p.aiProvider = provider;
  return p["getHtml"]({ cspSource: "self" });
}

// Pull out just the SEND button tag.
const sendBtn = (html) => (html.match(/<button class="send-btn"[^>]*>[^<]*<\/button>/) ?? [""])[0];

// ===== The reported bug =====
console.log('\n[fix1] "set up claude" button must be clickable');
{
  // Fresh workspace: task auto-exists in most real repos, but a user who
  // cleared their task sees no-task + no-provider.
  const ws = mkRepo(false);
  const html = render(ws, undefined);
  const btn = sendBtn(html);
  console.log("      button: " + btn);
  check(!/disabled/.test(btn),
    "no-task + no-provider button is NOT disabled",
    "button renders with the HTML disabled attribute, so clicking it fires NO event at all - this is why it 'does nothing'");
  // No task yet, so the honest next step is naming one — the button says
  // "name a task first" and posts startTask.
  check(/data-cmd="startTask"/.test(btn),
    "no-task button posts startTask (matches its label)");
  await rm(ws, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}

console.log('\n[fix1b] task exists, no provider -> "set up claude" clickable');
{
  const ws = mkRepo(true);
  const html = render(ws, undefined);
  const btn = sendBtn(html);
  console.log("      button: " + btn);
  check(/set up claude/.test(btn), 'label reads "set up claude →"');
  check(!/disabled/.test(btn), "not disabled", "disabled => click never fires");
  await rm(ws, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}

console.log("\n[fix1c] the command the button posts is handled by the switch");
{
  const src = require("node:fs").readFileSync(join(REPO, "src/views/SidebarProvider.ts"), "utf8");
  // every data-cmd="X" in the rendered HTML must have a `case "X":` in the handler
  const posted = [...src.matchAll(/data-cmd="([A-Za-z]+)"/g)].map((m) => m[1]);
  const handled = [...src.matchAll(/case "([A-Za-z]+)":/g)].map((m) => m[1]);
  const orphans = [...new Set(posted)].filter((c) => !handled.includes(c));
  check(orphans.length === 0,
    "every data-cmd has a matching case in onDidReceiveMessage",
    "orphaned commands (posted but never handled): " + orphans.join(", "));
}

console.log("\n[fix1d] every command the handler executes is registered in extension.ts");
{
  const fs = require("node:fs");
  const sidebar = fs.readFileSync(join(REPO, "src/views/SidebarProvider.ts"), "utf8");
  const ext = fs.readFileSync(join(REPO, "src/extension.ts"), "utf8");
  const executed = [...sidebar.matchAll(/executeCommand\("(contextpoint\.[A-Za-z]+)"/g)].map((m) => m[1]);
  const registered = [...ext.matchAll(/registerCommand\("(contextpoint\.[A-Za-z]+)"/g)].map((m) => m[1]);
  const missing = [...new Set(executed)].filter((c) => !registered.includes(c));
  check(missing.length === 0,
    "every executeCommand target is registered",
    "executed but NOT registered: " + missing.join(", "));
}

// ===== Fix 2: showQuickPick =====
console.log("\n[fix2] provider picker uses showQuickPick, not showInformationMessage");
{
  const src = require("node:fs").readFileSync(join(REPO, "src/commands/chooseProvider.ts"), "utf8");
  check(/showQuickPick/.test(src), "uses showQuickPick");
  check(!/showInformationMessage/.test(src), "no longer uses showInformationMessage toast");
  check(/ignoreFocusOut:\s*true/.test(src), "sets ignoreFocusOut so it can't be dismissed by a stray click");
}

console.log("\n[fix2b] subscription -> Claude Code saves provider 'code'");
{
  let saved;
  const ctx = { globalState: { get: () => undefined, update: async (k, v) => { saved = v; } }, secrets: { get: async () => undefined } };
  quickPickCalls.length = 0;
  quickPickReturns = [{ value: "subscription" }, { value: "code" }];
  const got = await chooseProvider(ctx);
  check(quickPickCalls.length === 2, "two quick picks shown", `shown ${quickPickCalls.length}`);
  check(got === "code", "returns 'code'", "got: " + got);
  check(saved === "code", "saved 'code' to globalState", "saved: " + saved);
  check(/title/i.test(JSON.stringify(quickPickCalls[0].opts)), "step 1 has a title");
}

console.log("\n[fix2c] escape on step 1 saves nothing");
{
  let saved = "UNTOUCHED";
  const ctx = { globalState: { get: () => undefined, update: async (k, v) => { saved = v; } }, secrets: { get: async () => undefined } };
  quickPickReturns = [undefined];
  const got = await chooseProvider(ctx);
  check(got === undefined, "returns undefined");
  check(saved === "UNTOUCHED", "globalState untouched", "saved: " + saved);
}

console.log("\n[fix2d] escape on step 2 saves nothing");
{
  let saved = "UNTOUCHED";
  const ctx = { globalState: { get: () => undefined, update: async (k, v) => { saved = v; } }, secrets: { get: async () => undefined } };
  quickPickReturns = [{ value: "subscription" }, undefined];
  const got = await chooseProvider(ctx);
  check(got === undefined, "returns undefined");
  check(saved === "UNTOUCHED", "globalState untouched", "saved: " + saved);
}

console.log("\n[fix2e] api path with an existing key saves 'api'");
{
  let saved = "UNTOUCHED";
  const ctx = { globalState: { get: () => undefined, update: async (k, v) => { saved = v; } }, secrets: { get: async () => "sk-ant-existing" } };
  quickPickReturns = [{ value: "api" }];
  const got = await chooseProvider(ctx);
  check(got === "api", "returns 'api'");
  check(saved === "api", "saved 'api'", "saved: " + saved);
}

console.log("\n[fix2e2] api path, key prompt cancelled -> nothing persisted");
{
  // Persisting "api" before a key exists left a sticky broken provider —
  // cancelling the key prompt must leave provider unset.
  let saved = "UNTOUCHED";
  const ctx = { globalState: { get: () => undefined, update: async (k, v) => { saved = v; } }, secrets: { get: async () => undefined, store: async () => {}, delete: async () => {} } };
  quickPickReturns = [{ value: "api" }];
  const got = await chooseProvider(ctx); // showInputBox mock returns undefined = cancel
  check(got === undefined, "returns undefined on cancelled key prompt");
  check(saved === "UNTOUCHED", "provider NOT persisted without a key", "saved: " + saved);
}

console.log("\n[fix2f] desktop and browser still route");
{
  for (const want of ["desktop", "browser"]) {
    let saved;
    const ctx = { globalState: { get: () => undefined, update: async (k, v) => { saved = v; } }, secrets: { get: async () => undefined } };
    quickPickReturns = [{ value: "subscription" }, { value: want }];
    const got = await chooseProvider(ctx);
    check(got === want && saved === want, `'${want}' saves and returns correctly`, `got ${got} / saved ${saved}`);
  }
}

console.log("\n[fix3] activation never opens the picker; the first send does");{
  const ws = mkRepo(true);
  const storage = mkRepo(false);
  const commands = {};
  const opened = [];
  const disposable = () => ({ dispose: () => {} });
  vscodeMock.workspace.workspaceFolders = [{ name: "ws", uri: { fsPath: ws, toString: () => ws } }];
  vscodeMock.workspace.onDidChangeWorkspaceFolders = disposable;
  vscodeMock.window.onDidChangeWindowState = disposable;
  vscodeMock.window.createStatusBarItem = () => ({ show: () => {}, hide: () => {}, dispose: () => {} });
  vscodeMock.StatusBarAlignment = { Left: 1 };
  vscodeMock.commands.registerCommand = (id, fn) => { commands[id] = fn; return disposable(); };
  vscodeMock.env.openExternal = async (uri) => { opened.push(String(uri)); return true; };

  const { activate } = require(join(REPO, "dist/extension.js"));
  const gs = new Map();
  const context = {
    subscriptions: [],
    globalState: { get: (k) => gs.get(k), update: async (k, v) => { gs.set(k, v); } },
    workspaceState: { get: () => undefined, update: async () => {} },
    secrets: { get: async () => undefined },
    extensionUri: vscodeMock.Uri.parse(REPO),
    extensionPath: REPO,
    globalStorageUri: { fsPath: storage },
  };

  quickPickCalls.length = 0;
  quickPickReturns = [{ value: "subscription" }, { value: "browser" }];
  await activate(context);
  check(quickPickCalls.length === 0, "no picker on activation", `shown ${quickPickCalls.length}`);

  await commands["contextpoint.send"]();
  check(quickPickCalls.length === 2, "first send opens the picker", `shown ${quickPickCalls.length}`);
  check(gs.get("contextpoint.aiProvider") === "browser", "choice saved");
  check(opened.length === 1 && opened[0].includes("claude.ai"), "chosen provider handles that message", "opened: " + opened);

  await commands["contextpoint.send"]();
  check(quickPickCalls.length === 2, "later sends don't ask again", `shown ${quickPickCalls.length}`);

  context.subscriptions.forEach((d) => d.dispose?.()); // the mock output channel has none
  await rm(ws, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  await rm(storage, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}

console.log(`\n=== ${pass} passed, ${fail} failed ===`);
process.exit(fail ? 1 : 0);
