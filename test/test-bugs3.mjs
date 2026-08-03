// Round 3: data integrity + MCP contract edge cases.

import { createRequire } from "node:module";
import Module from "node:module";
import { mkdirSync, writeFileSync, rmSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execSync, spawn } from "node:child_process";

const require = createRequire(import.meta.url);
import { fileURLToPath } from "node:url";
const REPO = fileURLToPath(new URL("..", import.meta.url));

const vscodeMock = {
  workspace: { workspaceFolders: undefined, createFileSystemWatcher: () => ({ onDidChange: () => {}, onDidCreate: () => {}, dispose: () => {} }), textDocuments: [], asRelativePath: (u) => u },
  RelativePattern: class {},
  Uri: { parse: (s) => ({ toString: () => s }), from: (o) => ({ toString: () => "" }) },
  commands: { registerCommand: () => ({ dispose: () => {} }), executeCommand: async () => {} },
  window: { createOutputChannel: () => ({ clear: () => {}, appendLine: () => {}, show: () => {} }), showInformationMessage: async () => {}, showWarningMessage: async () => {}, showErrorMessage: () => {}, showInputBox: async () => undefined, setStatusBarMessage: () => {}, registerWebviewViewProvider: () => ({ dispose: () => {} }) },
  env: { clipboard: { writeText: async () => {} }, openExternal: async () => true },
};
const orig = Module._resolveFilename;
Module._resolveFilename = function (r, p, ...x) { if (r === "vscode") return "vscode-mock"; return orig.call(this, r, p, ...x); };
require.cache["vscode-mock"] = { id: "vscode-mock", filename: "vscode-mock", loaded: true, exports: vscodeMock };

function mkRepo() {
  const ws = join(tmpdir(), "bug3-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7));
  mkdirSync(ws, { recursive: true });
  execSync("git init", { cwd: ws, stdio: "ignore" });
  writeFileSync(join(ws, "a.txt"), "x");
  execSync("git add -A", { cwd: ws, stdio: "ignore" });
  execSync('git commit -m "feat: seed commit here"', { cwd: ws, stdio: "ignore", shell: true,
    env: { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@t" } });
  return ws;
}

let pass = 0, fail = 0;
const ok = (m) => { console.log("  ✓ " + m); pass++; };
const bad = (m, e) => { console.error("  ✗ " + m + (e ? "\n      -> " + e : "")); fail++; };
const check = (c, m, e) => c ? ok(m) : bad(m, e);

const { saveState, loadState, initState } = require(join(REPO, "dist/core/state/store.js"));

// ===== BUG 10: state.json write is not atomic =====
console.log("\n[bug10] saveState must write atomically (no truncated file on crash)");
{
  const src = readFileSync(join(REPO, "src/core/state/store.ts"), "utf8");
  check(/rename|tmp|\.tmp/i.test(src),
    "saveState writes via a temp file + rename",
    "writeFileSync writes in place - a crash/power-loss mid-write truncates state.json and the user loses their entire task, constraints and failed-attempt history");
}

// ===== BUG 11: saveState must not leave stray temp files behind =====
console.log("\n[bug11] saveState leaves no stray files in .contextpoint/");
{
  const ws = mkRepo();
  const s = initState(ws, "Task");
  s.constraints.push("c");
  saveState(ws, s);
  const files = readdirSync(join(ws, ".contextpoint"));
  check(files.length === 1 && files[0] === "state.json",
    "only state.json in .contextpoint/",
    "found: " + JSON.stringify(files));
  rmSync(ws, { recursive: true, force: true });
}

// ===== BUG 12: round-trip integrity =====
console.log("\n[bug12] save -> load round-trips every field");
{
  const ws = mkRepo();
  const s = initState(ws, "My task");
  s.constraints.push("c1", "c2");
  s.failedAttempts.push("f1");
  s.notes.push("n1");
  s.checkpoints.push({ id: "cp1", createdAt: new Date().toISOString(), branch: "main", commit: "abc", changedFiles: ["a.txt"], summary: "did stuff" });
  saveState(ws, s);
  const back = loadState(ws);
  check(back.taskGoal === "My task", "taskGoal round-trips");
  check(back.constraints.length === 2, "constraints round-trip");
  check(back.failedAttempts.length === 1, "failedAttempts round-trip");
  check(back.checkpoints.length === 1, "checkpoints round-trip");
  check(back.checkpoints[0].summary === "did stuff", "checkpoint summary round-trips");
  rmSync(ws, { recursive: true, force: true });
}

// ===== BUG 13: MCP get_state on a project with no state =====
console.log("\n[bug13] MCP get_state on a project with no task gives a usable answer");
{
  const ws = mkRepo();  // git repo, but NO .contextpoint/state.json
  const child = spawn(process.execPath, [join(REPO, "dist/mcp/index.js")], { stdio: ["pipe", "pipe", "pipe"] });
  let buf = "";
  const pend = new Map();
  child.stdout.on("data", (b) => {
    buf += b.toString();
    const lines = buf.split("\n"); buf = lines.pop() ?? "";
    for (const l of lines) { if (!l.trim()) continue; try { const m = JSON.parse(l); const p = pend.get(m.id); if (p) { pend.delete(m.id); p(m); } } catch {} }
  });
  let id = 1;
  const call = (method, params) => new Promise((res, rej) => {
    const i = id++;
    pend.set(i, res);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: i, method, params }) + "\n");
    setTimeout(() => { if (pend.has(i)) { pend.delete(i); rej(new Error("timeout")); } }, 5000);
  });

  await call("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } });
  const gs = await call("tools/call", { name: "get_state", arguments: { root: ws } });
  const txt = gs.result?.content?.[0]?.text ?? "";
  check(txt !== "null",
    "get_state does not return the bare string 'null'",
    `returned "${txt}" - Claude has to guess what that means; it should say there is no task yet`);
  check(/no .*(task|state)/i.test(txt) || gs.result?.isError,
    "get_state explains that no task exists",
    `returned: ${JSON.stringify(txt).slice(0, 120)}`);

  child.stdin.end();
  await new Promise((r) => child.on("exit", r));
  rmSync(ws, { recursive: true, force: true });
}

console.log(`\n=== ${pass} passed, ${fail} failed ===`);
process.exit(fail ? 1 : 0);
