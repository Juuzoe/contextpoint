// Bug-hunt suite. Each case asserts the CORRECT behavior.
// Run before the fix -> failures prove the bugs. Run after -> all green.

import { createRequire } from "node:module";
import Module from "node:module";
import { mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execSync } from "node:child_process";

const require = createRequire(import.meta.url);
import { fileURLToPath } from "node:url";
const REPO = fileURLToPath(new URL("..", import.meta.url));

// --- vscode mock with controllable input box ---
const obs = { info: [], warn: [], err: [], inputBoxReturn: undefined };
const vscodeMock = {
  workspace: {
    workspaceFolders: undefined,
    createFileSystemWatcher: () => ({ onDidChange: () => {}, onDidCreate: () => {}, dispose: () => {} }),
    textDocuments: [],
    asRelativePath: (u) => u,
  },
  RelativePattern: class {},
  Uri: { parse: (s) => ({ toString: () => s }), from: (o) => ({ toString: () => `${o.scheme}://${o.authority}${o.path ?? ""}${o.query ? "?" + o.query : ""}` }) },
  commands: { registerCommand: () => ({ dispose: () => {} }), executeCommand: async () => {} },
  window: {
    createOutputChannel: () => ({ clear: () => {}, appendLine: () => {}, show: () => {} }),
    showInformationMessage: async (m) => { obs.info.push(m); return undefined; },
    showWarningMessage: async (m) => { obs.warn.push(m); return undefined; },
    showErrorMessage: (m) => { obs.err.push(m); },
    showInputBox: async () => obs.inputBoxReturn,   // <- controllable
    setStatusBarMessage: () => {},
    registerWebviewViewProvider: () => ({ dispose: () => {} }),
  },
  env: { clipboard: { writeText: async () => {} }, openExternal: async () => true },
};
const orig = Module._resolveFilename;
Module._resolveFilename = function (r, p, ...x) { if (r === "vscode") return "vscode-mock"; return orig.call(this, r, p, ...x); };
require.cache["vscode-mock"] = { id: "vscode-mock", filename: "vscode-mock", loaded: true, exports: vscodeMock };

function mkRepo() {
  const ws = join(tmpdir(), "bug-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7));
  mkdirSync(ws, { recursive: true });
  execSync("git init", { cwd: ws, stdio: "ignore" });
  writeFileSync(join(ws, "a.txt"), "x");
  execSync("git add -A", { cwd: ws, stdio: "ignore" });
  execSync('git commit -m "feat: seed commit here"', { cwd: ws, stdio: "ignore", shell: true,
    env: { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@t" } });
  return ws;
}
function writeStateRaw(ws, raw) {
  mkdirSync(join(ws, ".contextpoint"), { recursive: true });
  writeFileSync(join(ws, ".contextpoint/state.json"), raw);
}
const fullState = (over = {}) => JSON.stringify({
  version: 1, taskId: "t", taskGoal: "Task", status: "active",
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  constraints: [], nonGoals: [], notes: [], failedAttempts: [],
  importantFiles: [], checkpoints: [], ...over,
});

let pass = 0, fail = 0;
const ok = (m) => { console.log("  ✓ " + m); pass++; };
const bad = (m, e) => { console.error("  ✗ " + m + (e ? "\n      -> " + e : "")); fail++; };
const check = (c, m, e) => c ? ok(m) : bad(m, e);

const { loadState } = require(join(REPO, "dist/core/state/store.js"));
const { savePoint } = require(join(REPO, "dist/commands/savePoint.js"));
const { startTask } = require(join(REPO, "dist/commands/startTask.js"));

// ============ BUG 1: corrupt JSON crashes loadState ============
console.log("\n[bug1] loadState on corrupt JSON should not throw");
{
  const ws = mkRepo();
  writeStateRaw(ws, "{ this is not valid json ]]");
  try {
    const s = loadState(ws);
    check(s === null, "returns null instead of throwing", "got: " + JSON.stringify(s));
  } catch (e) {
    bad("returns null instead of throwing", "THREW: " + e.message);
  }
  rmSync(ws, { recursive: true, force: true });
}

// ============ BUG 2: state missing arrays -> .push() crashes ============
console.log("\n[bug2] loadState should normalize missing array fields");
{
  const ws = mkRepo();
  // A hand-edited / older state.json with no `checkpoints` and no `constraints`
  writeStateRaw(ws, JSON.stringify({
    version: 1, taskId: "t", taskGoal: "Task", status: "active",
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }));
  try {
    const s = loadState(ws);
    check(Array.isArray(s?.checkpoints), "checkpoints defaulted to []", "got: " + JSON.stringify(s?.checkpoints));
    check(Array.isArray(s?.constraints), "constraints defaulted to []", "got: " + JSON.stringify(s?.constraints));
    check(Array.isArray(s?.notes), "notes defaulted to []");
    check(Array.isArray(s?.failedAttempts), "failedAttempts defaulted to []");
    check(Array.isArray(s?.nonGoals), "nonGoals defaulted to []");
    check(Array.isArray(s?.importantFiles), "importantFiles defaulted to []");
    // and pushing must not explode
    try { s.checkpoints.push({ id: "x" }); ok("can push to checkpoints without TypeError"); }
    catch (e) { bad("can push to checkpoints without TypeError", "THREW: " + e.message); }
  } catch (e) {
    bad("loadState on partial state", "THREW: " + e.message);
  }
  rmSync(ws, { recursive: true, force: true });
}

// ============ BUG 3: savePoint saves even when user cancels ============
console.log("\n[bug3] savePoint should abort when the input box is cancelled (Esc)");
{
  const ws = mkRepo();
  writeStateRaw(ws, fullState());
  obs.inputBoxReturn = undefined;          // simulate pressing Escape
  obs.info = [];
  await savePoint(ws);
  const after = JSON.parse(readFileSync(join(ws, ".contextpoint/state.json"), "utf8"));
  check(after.checkpoints.length === 0,
    "cancelling adds NO snapshot",
    `snapshot was saved anyway: ${JSON.stringify(after.checkpoints)}`);
  check(obs.info.length === 0, "no 'saved' toast on cancel", "toast: " + JSON.stringify(obs.info));
  rmSync(ws, { recursive: true, force: true });
}

console.log("\n[bug3b] savePoint with an EMPTY string (user hit Enter) should still save");
{
  const ws = mkRepo();
  writeStateRaw(ws, fullState());
  obs.inputBoxReturn = "";                 // user pressed Enter with no text
  obs.info = [];
  await savePoint(ws);
  const after = JSON.parse(readFileSync(join(ws, ".contextpoint/state.json"), "utf8"));
  check(after.checkpoints.length === 1, "empty summary still saves a snapshot");
  rmSync(ws, { recursive: true, force: true });
}

// ============ BUG 4: startTask does not write CLAUDE.md ============
console.log("\n[bug4] startTask should sync CLAUDE.md like every other mutation");
{
  const ws = mkRepo();
  obs.inputBoxReturn = "Brand new task";
  await startTask(ws);                     // no prior state -> no replace prompt
  check(existsSync(join(ws, "CLAUDE.md")), "CLAUDE.md created by startTask",
    "CLAUDE.md missing - other commands write it, startTask does not");
  if (existsSync(join(ws, "CLAUDE.md"))) {
    const md = readFileSync(join(ws, "CLAUDE.md"), "utf8");
    check(md.includes("Brand new task"), "CLAUDE.md contains the new task");
  }
  rmSync(ws, { recursive: true, force: true });
}

// ============ BUG 5: stale in-memory panel data survives reset ============
console.log("\n[bug5] resetSettings should clear the cached API response / send stats");
{
  const askMod = require(join(REPO, "dist/commands/askClaude.js"));
  const sendMod = require(join(REPO, "dist/commands/send.js"));
  const { resetSettings } = require(join(REPO, "dist/commands/resetSettings.js"));

  // simulate a previous API answer + a previous send still cached in memory
  sendMod.setLastSend({ provider: "api", beforeLines: 4000, afterLines: 20, reductionPercent: 99, at: new Date().toISOString() });
  const hadSend = !!sendMod.getLastSend();

  const ctx = {
    globalState: { get: () => undefined, update: async () => {} },
    secrets: { get: async () => undefined, store: async () => {}, delete: async () => {} },
  };
  // showWarningMessage returns undefined in our mock -> would abort.
  // Force the "Reset" answer:
  const prevWarn = vscodeMock.window.showWarningMessage;
  vscodeMock.window.showWarningMessage = async () => "Reset";
  await resetSettings(ctx);
  vscodeMock.window.showWarningMessage = prevWarn;

  check(hadSend, "precondition: a send was cached");
  check(sendMod.getLastSend() === null,
    "reset clears cached send stats",
    "stale stats still shown in the panel after a full settings reset");
  check(askMod.getLastAsk() === null, "reset clears cached API response");
}

// ============ BUG 6: MCP get_state on missing state ============
console.log("\n[bug6] loadState missing file returns null (baseline sanity)");
{
  const ws = mkRepo();
  check(loadState(ws) === null, "no state file -> null");
  rmSync(ws, { recursive: true, force: true });
}

// ============ BUG 7: startTask replaces old tasks / damaged files silently ============
console.log("\n[bug7] startTask archives any old task and backs up a damaged state.json");
{
  const { readdirSync } = await import("node:fs");
  const statePath = (ws) => join(ws, ".contextpoint/state.json");
  const archives = (ws) => {
    const dir = join(ws, ".contextpoint/archive");
    return existsSync(dir) ? readdirSync(dir).map((f) => join(dir, f)) : [];
  };

  for (const status of ["paused", "done", "active"]) {
    const ws = mkRepo();
    const old = fullState({
      taskId: "task_old", taskGoal: "Old " + status, status,
      constraints: ["Keep the API"],
      checkpoints: [{ id: "cp_1", createdAt: new Date().toISOString(), changedFiles: [], summary: "half way" }],
    });
    writeStateRaw(ws, old);
    obs.inputBoxReturn = "Next task";
    const prevWarn = vscodeMock.window.showWarningMessage;
    vscodeMock.window.showWarningMessage = async () => "Replace";
    await startTask(ws);
    vscodeMock.window.showWarningMessage = prevWarn;

    const list = archives(ws);
    check(list.length === 1, `${status} task archived before replacing`, "archives: " + JSON.stringify(list));
    if (list.length === 1) {
      check(readFileSync(list[0], "utf8") === old, `${status} archive holds the original file`);
      const back = JSON.parse(readFileSync(list[0], "utf8"));
      check(back.constraints[0] === "Keep the API" && back.checkpoints[0].summary === "half way",
        `${status} constraints and snapshots recoverable`);
    }
    check(loadState(ws)?.taskGoal === "Next task", `new task started after archiving ${status}`);
    rmSync(ws, { recursive: true, force: true });
  }

  // Damaged file: copied with original bytes, then replaced.
  {
    const ws = mkRepo();
    const damaged = "{ not json ]] keep me";
    writeStateRaw(ws, damaged);
    obs.inputBoxReturn = "After damage";
    await startTask(ws);
    const backups = readdirSync(join(ws, ".contextpoint")).filter((f) => f.startsWith("state.json.corrupt-"));
    check(backups.length === 1, "damaged state.json backed up");
    if (backups.length === 1) {
      check(readFileSync(join(ws, ".contextpoint", backups[0]), "utf8") === damaged, "backup has the original contents");
    }
    check(loadState(ws)?.taskGoal === "After damage", "new task started after backup");
    rmSync(ws, { recursive: true, force: true });
  }

  // Backup of a damaged file fails -> file untouched, no task, error shown.
  {
    const ws = mkRepo();
    const damaged = "{ broken";
    writeStateRaw(ws, damaged);
    const realNow = Date.now;
    const fixed = realNow();
    Date.now = () => fixed;
    mkdirSync(statePath(ws) + ".corrupt-" + fixed);   // occupies the backup name
    obs.inputBoxReturn = "Should not start";
    obs.err = [];
    try { await startTask(ws); } finally { Date.now = realNow; }
    check(readFileSync(statePath(ws), "utf8") === damaged, "failed backup leaves damaged file unchanged");
    check(obs.err.length === 1, "failed backup reports an error", JSON.stringify(obs.err));
    check(!existsSync(join(ws, "CLAUDE.md")), "failed backup starts no task");
    rmSync(ws, { recursive: true, force: true });
  }

  // Archive of a valid task fails -> file untouched, no task, error shown.
  {
    const ws = mkRepo();
    const old = fullState({ taskGoal: "Keep me", status: "paused" });
    writeStateRaw(ws, old);
    writeFileSync(join(ws, ".contextpoint/archive"), "not a folder");
    obs.inputBoxReturn = "Should not start";
    obs.err = [];
    await startTask(ws);
    check(readFileSync(statePath(ws), "utf8") === old, "failed archive leaves state.json unchanged");
    check(obs.err.length === 1, "failed archive reports an error", JSON.stringify(obs.err));
    rmSync(ws, { recursive: true, force: true });
  }
}

console.log(`\n=== ${pass} passed, ${fail} failed ===`);
process.exit(fail ? 1 : 0);
