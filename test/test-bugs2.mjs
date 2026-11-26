// Round 2 bug hunt: concurrency, hangs, and lying return values.

import { createRequire } from "node:module";
import Module from "node:module";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execSync } from "node:child_process";

const require = createRequire(import.meta.url);
import { fileURLToPath } from "node:url";
const REPO = fileURLToPath(new URL("..", import.meta.url));

let openExternalCalls = 0;
let openExternalDelayMs = 0;
const obs = { info: [], warn: [], err: [] };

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
    showInputBox: async () => undefined,
    setStatusBarMessage: () => {},
    registerWebviewViewProvider: () => ({ dispose: () => {} }),
  },
  env: {
    clipboard: { writeText: async () => {} },
    openExternal: async () => {
      openExternalCalls++;
      if (openExternalDelayMs) await new Promise((r) => setTimeout(r, openExternalDelayMs));
      return true;
    },
  },
};
const orig = Module._resolveFilename;
Module._resolveFilename = function (r, p, ...x) { if (r === "vscode") return "vscode-mock"; return orig.call(this, r, p, ...x); };
require.cache["vscode-mock"] = { id: "vscode-mock", filename: "vscode-mock", loaded: true, exports: vscodeMock };

function mkRepo() {
  const ws = join(tmpdir(), "bug2-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7));
  mkdirSync(ws, { recursive: true });
  execSync("git init", { cwd: ws, stdio: "ignore" });
  writeFileSync(join(ws, "a.txt"), "x");
  execSync("git add -A", { cwd: ws, stdio: "ignore" });
  execSync('git commit -m "feat: seed commit here"', { cwd: ws, stdio: "ignore", shell: true,
    env: { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@t" } });
  mkdirSync(join(ws, ".contextpoint"), { recursive: true });
  writeFileSync(join(ws, ".contextpoint/state.json"), JSON.stringify({
    version: 1, taskId: "t", taskGoal: "Task", status: "active",
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    constraints: ["c1"], nonGoals: [], notes: ["n1"], failedAttempts: ["f1"],
    importantFiles: [], checkpoints: [],
  }));
  return ws;
}

let pass = 0, fail = 0;
const ok = (m) => { console.log("  ✓ " + m); pass++; };
const bad = (m, e) => { console.error("  ✗ " + m + (e ? "\n      -> " + e : "")); fail++; };
const check = (c, m, e) => c ? ok(m) : bad(m, e);

const sendMod = require(join(REPO, "dist/commands/send.js"));
const { compile } = require(join(REPO, "dist/core/compiler/compile.js"));
const { getGitContext } = require(join(REPO, "dist/core/git/context.js"));

const ctx = (provider) => ({
  globalState: { get: () => provider, update: async () => {} },
  secrets: { get: async () => undefined, store: async () => {}, delete: async () => {} },
});
const channel = { clear: () => {}, appendLine: () => {}, show: () => {} };
const noop = () => {};

// ===== BUG 7: double-click SEND fires twice (double cost / double tab) =====
console.log("\n[bug7] rapid double-click on SEND must only fire ONE send");
{
  const ws = mkRepo();
  openExternalCalls = 0;
  openExternalDelayMs = 60;             // make the send slow enough to overlap
  // fire two sends concurrently, like an impatient double-click
  await Promise.all([
    sendMod.send(ws, ctx("browser"), channel, noop),
    sendMod.send(ws, ctx("browser"), channel, noop),
  ]);
  openExternalDelayMs = 0;
  check(openExternalCalls === 1,
    "only one browser tab / API call is made",
    `openExternal fired ${openExternalCalls}x - a double-click double-sends (on the API path this is double billing)`);
  rmSync(ws, { recursive: true, force: true });
}

// ===== BUG 8: compile() lies about includedSections =====
console.log("\n[bug8] compile() must report which sections it actually included");
{
  const ws = mkRepo();
  const git = getGitContext(ws);
  const state = {
    version: 1, taskId: "t", taskGoal: "Task", status: "active",
    createdAt: "", updatedAt: "",
    constraints: ["c1"], nonGoals: [], notes: ["n1"], failedAttempts: ["f1"],
    importantFiles: [], checkpoints: [],
  };
  const r = compile(state, git, []);
  check(r.includedSections.length > 0,
    "includedSections is populated",
    `always returns [] even though the prompt has task/constraints/notes/failed - the field is dead`);
  check(r.includedSections.includes("constraints"), "reports 'constraints'");
  check(r.includedSections.includes("failed attempts"), "reports 'failed attempts'");
  check(r.includedSections.includes("notes"), "reports 'notes'");
  rmSync(ws, { recursive: true, force: true });
}

// ===== BUG 9: git calls must not hang the extension host forever =====
console.log("\n[bug9] git helper must use a timeout (no unbounded execSync)");
{
  const src = require("node:fs").readFileSync(join(REPO, "src/core/git/context.ts"), "utf8");
  check(/timeout\s*:/.test(src),
    "run() passes a timeout to execSync",
    "execSync has NO timeout - a hung git (credential prompt, huge repo, network remote) freezes the whole extension host, and getGitContext runs on EVERY sidebar render");
  check(/maxBuffer\s*:/.test(src),
    "run() caps maxBuffer",
    "default 1MB maxBuffer can be blown by a big diff --stat");
}

console.log(`\n=== ${pass} passed, ${fail} failed ===`);
process.exit(fail ? 1 : 0);
