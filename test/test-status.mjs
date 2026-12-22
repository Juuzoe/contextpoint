// The sidebar shows the saved task status, follows MCP writes, and lets the
// user set active, paused or done from the panel or the command.

import { createRequire } from "node:module";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const require = createRequire(import.meta.url);
const REPO = fileURLToPath(new URL("..", import.meta.url));

const commands = {};
const infos = [];
let pick = async () => undefined;
const disposable = () => ({ dispose: () => {} });
const vscodeMock = {
  workspace: {
    workspaceFolders: undefined,
    textDocuments: [],
    asRelativePath: (u) => u,
    onDidChangeWorkspaceFolders: disposable,
  },
  StatusBarAlignment: { Left: 1 },
  Uri: { parse: (s) => ({ toString: () => s }), from: () => ({ toString: () => "" }) },
  commands: {
    registerCommand: (id, fn) => { commands[id] = fn; return disposable(); },
    executeCommand: async (id, ...args) => commands[id]?.(...args),
  },
  window: {
    createOutputChannel: () => ({ clear: () => {}, appendLine: () => {}, show: () => {} }),
    createStatusBarItem: () => ({ show: () => {}, hide: () => {}, dispose: () => {} }),
    showInformationMessage: async (m) => { infos.push(m); },
    showWarningMessage: async () => undefined,
    showErrorMessage: () => {},
    showQuickPick: (items, opts) => pick(items, opts),
    setStatusBarMessage: () => {},
    onDidChangeWindowState: disposable,
    registerWebviewViewProvider: (_id, provider) => { sidebar = provider; return disposable(); },
  },
  env: { clipboard: { writeText: async () => {} }, openExternal: async () => true },
};
const orig = Module._resolveFilename;
Module._resolveFilename = function (r, p, ...x) { if (r === "vscode") return "vscode-mock"; return orig.call(this, r, p, ...x); };
require.cache["vscode-mock"] = { id: "vscode-mock", filename: "vscode-mock", loaded: true, exports: vscodeMock };

let pass = 0, fail = 0;
const check = (c, m, e) => {
  if (c) { console.log("  ✓ " + m); pass++; }
  else { console.error("  ✗ " + m + (e ? "\n      -> " + e : "")); fail++; }
};

const ws = join(tmpdir(), "status-test-" + Date.now());
const storage = ws + "-storage";
const stateFile = join(ws, ".contextpoint/state.json");
mkdirSync(join(ws, ".contextpoint"), { recursive: true });
mkdirSync(storage, { recursive: true });

const seed = (extra) => writeFileSync(stateFile, JSON.stringify({
  version: 1, taskId: "t", taskGoal: "Task", status: "active",
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  constraints: ["keep me"], nonGoals: [], notes: [], failedAttempts: [], importantFiles: [], checkpoints: [],
  ...extra,
}));
const saved = () => JSON.parse(readFileSync(stateFile, "utf8"));
seed();

// ---- activate the extension and open the panel ----
let sidebar;
let send;
const view = {
  onDidDispose: disposable,
  webview: { cspSource: "self", html: "", options: {}, onDidReceiveMessage: (fn) => { send = fn; return disposable(); } },
};
const context = {
  subscriptions: [],
  globalState: { get: () => undefined, update: async () => {} },
  workspaceState: { get: () => undefined, update: async () => {} },
  secrets: { get: async () => undefined },
  extensionUri: vscodeMock.Uri.parse(REPO),
  extensionPath: REPO,
  globalStorageUri: { fsPath: storage },
};
vscodeMock.workspace.workspaceFolders = [{ name: "ws", uri: { fsPath: ws, toString: () => ws } }];
const { activate } = require(join(REPO, "dist/extension.js"));
await activate(context);
sidebar.resolveWebviewView(view, {}, {});

const shows = (status) =>
  view.webview.html.includes(`<span class="dot ${status}"></span>`) &&
  new RegExp(`<button class="status-btn"[^>]*>${status}</button>`).test(view.webview.html);

console.log("\n[status] the panel shows the saved status");
for (const status of ["active", "paused", "done"]) {
  seed({ status });
  sidebar.refresh();
  check(shows(status), `dot and label show ${status}`);
  check(view.webview.html.includes(`.dot.${status} {`), `${status} dot has a color`);
}
seed({ status: "nonsense" });
sidebar.refresh();
check(shows("active"), "an unknown saved status shows active");

console.log("\n[status] set each status from the panel");
seed();
sidebar.refresh();
let offered;
for (const status of ["paused", "done", "active"]) {
  pick = async (items) => { offered = items.map((i) => i.label); return items.find((i) => i.label === status); };
  await send({ command: "setStatus" });
  check(saved().status === status, `${status} is saved`, "saved: " + saved().status);
  check(shows(status), `panel shows ${status}`);
}
check(offered?.join() === "active,paused,done", "picker offers all three", "offered: " + offered);
check(saved().constraints[0] === "keep me", "other task data is kept");

console.log("\n[status] set each status with the command");
check(!!require(join(REPO, "package.json")).contributes.commands.find((c) => c.command === "contextpoint.setStatus"),
  "command is listed in package.json");
for (const status of ["paused", "done", "active"]) {
  await commands["contextpoint.setStatus"](status);
  check(saved().status === status && shows(status), `command sets and shows ${status}`);
}

console.log("\n[status] nothing changes when there is no valid choice");
seed({ status: "paused" });
let before = readFileSync(stateFile, "utf8");
pick = async () => undefined;
await commands["contextpoint.setStatus"]();
check(readFileSync(stateFile, "utf8") === before, "cancelled picker writes nothing");
await commands["contextpoint.setStatus"]("finished");
check(readFileSync(stateFile, "utf8") === before, "unknown value writes nothing");
pick = async (items) => {
  seed({ taskId: "other", taskGoal: "Other task" });
  return items.find((i) => i.label === "done");
};
await commands["contextpoint.setStatus"]();
check(saved().status === "active", "a task replaced while the picker was open is left alone");
await rm(stateFile);
infos.length = 0;
await commands["contextpoint.setStatus"]("done");
check(!existsSync(stateFile) && infos.length === 1, "with no task it says so and creates nothing");

console.log("\n[status] the panel follows changes made over MCP");
seed();
sidebar.refresh();
const server = spawn(process.execPath, [join(REPO, "dist/mcp/index.js")], { stdio: ["pipe", "pipe", "ignore"] });
let buffer = "";
const pending = new Map();
server.stdout.on("data", (b) => {
  buffer += b.toString();
  const lines = buffer.split("\n");
  buffer = lines.pop() ?? "";
  for (const line of lines) {
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    pending.get(msg.id)?.(msg);
  }
});
let nextId = 1;
const call = (method, params) => new Promise((resolve, reject) => {
  const id = nextId++;
  const timer = setTimeout(() => reject(new Error("timeout: " + method)), 10000);
  pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
  server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
});
const until = async (cond) => {
  const deadline = Date.now() + 10000;
  while (!cond() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
  return cond();
};

await call("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1" } });
// The panel is never refreshed by hand here: the state.json watcher must do it.
for (const status of ["paused", "active", "done"]) {
  await call("tools/call", { name: "set_task_status", arguments: { root: ws, status } });
  check(await until(() => shows(status)), `set_task_status ${status} reaches the panel`);
}
await call("tools/call", { name: "set_task_status", arguments: { root: ws, status: "active" } });
await until(() => shows("active"));
await call("tools/call", { name: "complete_task", arguments: { root: ws, summary: "shipped" } });
check(await until(() => shows("done")), "complete_task shows done");

server.kill();
context.subscriptions.forEach((d) => d.dispose?.()); // the mock output channel has none
await rm(ws, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
await rm(storage, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });

console.log(`\n=== ${pass} passed, ${fail} failed ===`);
process.exit(fail ? 1 : 0);
