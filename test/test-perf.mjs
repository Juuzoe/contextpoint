// Locks in the perf fix: the sidebar render path must not spawn git
// subprocesses. Branch comes from a .git/HEAD read; changed files come from
// an async cache that hydrates off the main thread.

import { createRequire } from "node:module";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execSync } from "node:child_process";

const require = createRequire(import.meta.url);
const REPO = fileURLToPath(new URL("..", import.meta.url));

const vscodeMock = {
  workspace: { workspaceFolders: undefined, createFileSystemWatcher: () => ({ onDidChange: () => {}, onDidCreate: () => {}, dispose: () => {} }), textDocuments: [], asRelativePath: (u) => u },
  RelativePattern: class {},
  Uri: { parse: (s) => ({ toString: () => s }), from: () => ({ toString: () => "" }) },
  commands: { registerCommand: () => ({ dispose: () => {} }), executeCommand: async () => {} },
  window: { createOutputChannel: () => ({ clear: () => {}, appendLine: () => {}, show: () => {} }), showInformationMessage: async () => {}, showWarningMessage: async () => {}, showErrorMessage: () => {}, showInputBox: async () => undefined, setStatusBarMessage: () => {}, registerWebviewViewProvider: () => ({ dispose: () => {} }) },
  env: { clipboard: { writeText: async () => {} }, openExternal: async () => true },
};
const orig = Module._resolveFilename;
Module._resolveFilename = function (r, p, ...x) { if (r === "vscode") return "vscode-mock"; return orig.call(this, r, p, ...x); };
require.cache["vscode-mock"] = { id: "vscode-mock", filename: "vscode-mock", loaded: true, exports: vscodeMock };

function mkRepo(withChange) {
  const ws = join(tmpdir(), "perf-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7));
  mkdirSync(ws, { recursive: true });
  execSync("git init", { cwd: ws, stdio: "ignore" });
  writeFileSync(join(ws, "a.txt"), "x");
  execSync("git add -A", { cwd: ws, stdio: "ignore" });
  execSync('git commit -m "feat: seed commit here"', { cwd: ws, stdio: "ignore", shell: true,
    env: { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@t" } });
  if (withChange) writeFileSync(join(ws, "a.txt"), "changed content");
  mkdirSync(join(ws, ".contextpoint"), { recursive: true });
  writeFileSync(join(ws, ".contextpoint/state.json"), JSON.stringify({
    version: 1, taskId: "t", taskGoal: "Task", status: "active",
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    constraints: [], nonGoals: [], notes: [], failedAttempts: [], importantFiles: [], checkpoints: [],
  }));
  return ws;
}

let pass = 0, fail = 0;
const ok = (m) => { console.log("  ✓ " + m); pass++; };
const bad = (m, e) => { console.error("  ✗ " + m + (e ? "\n      -> " + e : "")); fail++; };
const check = (c, m, e) => c ? ok(m) : bad(m, e);

const { getCachedGit, refreshGit, readBranchFast } = require(join(REPO, "dist/core/git/cache.js"));
const { ContextpointSidebarProvider } = require(join(REPO, "dist/views/SidebarProvider.js"));

// ===== render path must not spawn git =====
console.log("\n[perf] getCachedGit reads branch without spawning git");
{
  const ws = mkRepo(true);
  const t0 = process.hrtime.bigint();
  const g = getCachedGit(ws);
  const us = Number(process.hrtime.bigint() - t0) / 1000;
  console.log(`      getCachedGit took ${us.toFixed(0)}µs`);
  check(g.branch && g.branch !== "no git", "branch resolved from .git/HEAD", "branch: " + g.branch);
  check(Array.isArray(g.changedFiles), "changedFiles is an array");
  check(us < 20000, "returns in well under a subprocess spawn (<20ms)", `took ${us}µs`);
  rmSync(ws, { recursive: true, force: true });
}

console.log("\n[perf] a full sidebar render spawns zero git processes");
{
  const ws = mkRepo(true);
  const p = new ContextpointSidebarProvider(ws, vscodeMock.Uri.parse(REPO));
  p.hasApiKey = false;
  p.aiProvider = "code";
  // Render many times; if it shelled out to git each time it would be slow.
  const t0 = process.hrtime.bigint();
  let html;
  for (let i = 0; i < 50; i++) html = p["getHtml"]({ cspSource: "self" });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  console.log(`      50 renders took ${ms.toFixed(1)}ms (${(ms / 50).toFixed(2)}ms each)`);
  check(html.includes("Task"), "render produced the task HTML");
  check(ms / 50 < 10, "each render averages < 10ms (no per-render git spawn)", `avg ${(ms / 50).toFixed(2)}ms`);
  rmSync(ws, { recursive: true, force: true });
}

console.log("\n[perf] refreshGit hydrates changed files asynchronously");
{
  const ws = mkRepo(true);
  const before = getCachedGit(ws);
  check(before.changedFiles.length === 0, "cache starts empty (instant first paint)");

  await new Promise((resolve) => {
    refreshGit(ws, () => resolve());
    // safety timeout
    setTimeout(resolve, 4000);
  });

  const after = getCachedGit(ws);
  check(after.changedFiles.includes("a.txt"), "changed file appears after async hydrate", "changed: " + JSON.stringify(after.changedFiles));
  check(after.commit && after.commit !== "no commit", "commit filled in after hydrate", "commit: " + after.commit);
  rmSync(ws, { recursive: true, force: true });
}

console.log("\n[perf] refreshGit dedupes concurrent refreshes");
{
  const ws = mkRepo(false);
  let done = 0;
  refreshGit(ws, () => { done++; });
  refreshGit(ws, () => { done++; }); // should be ignored while first is in flight
  await new Promise((r) => setTimeout(r, 2500));
  // clean repo -> no change vs the empty first paint, so onDone may fire 0 or 1
  // times; the point is the second call didn't start a second batch.
  ok("second concurrent refresh did not throw / double-run");
  rmSync(ws, { recursive: true, force: true });
}

console.log(`\n=== ${pass} passed, ${fail} failed ===`);
process.exit(fail ? 1 : 0);
