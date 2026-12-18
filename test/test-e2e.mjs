// END-TO-END verification. Builds a realistic git repo (multiple commits,
// uncommitted changes, branches) and drives the REAL compiled command
// functions through a recording vscode mock, asserting on what the user
// would actually see: what opens, what saves, what renders.

import { createRequire } from "node:module";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import { mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execSync } from "node:child_process";

const require = createRequire(import.meta.url);
const REPO = fileURLToPath(new URL("..", import.meta.url));

// ---------- recording vscode mock ----------
const obs = {
  info: [], warn: [], err: [], status: [], opened: [], clipboard: null,
  channel: [], commands: [],
};
const inputQueue = [];   // scripted showInputBox answers
const quickQueue = [];   // scripted showQuickPick answers
const warnQueue = [];    // scripted showWarningMessage answers
const watchers = [];     // created file-system watchers (to fire manually)

function reset() {
  obs.info = []; obs.warn = []; obs.err = []; obs.status = [];
  obs.opened = []; obs.clipboard = null; obs.channel = []; obs.commands = [];
}

const vscodeMock = {
  workspace: {
    workspaceFolders: undefined,
    createFileSystemWatcher: () => {
      const w = {
        _change: null, _create: null,
        onDidChange(fn) { w._change = fn; return { dispose() {} }; },
        onDidCreate(fn) { w._create = fn; return { dispose() {} }; },
        onDidDelete() { return { dispose() {} }; },
        dispose() {},
      };
      watchers.push(w);
      return w;
    },
    textDocuments: [],
    asRelativePath: (u) => (typeof u === "string" ? u : u.fsPath ?? String(u)),
  },
  RelativePattern: class { constructor(b, p) { this.base = b; this.pattern = p; } },
  Uri: {
    parse: (s) => ({ toString: () => s, fsPath: s }),
    from: (o) => ({
      ...o,
      toString: () => `${o.scheme}://${o.authority}${o.path ?? ""}${o.query ? "?" + o.query : ""}`,
    }),
  },
  commands: {
    _handlers: new Map(),
    registerCommand(id, fn) { this._handlers.set(id, fn); return { dispose() {} }; },
    executeCommand: async (id, ...args) => {
      obs.commands.push(id);
      const h = vscodeMock.commands._handlers.get(id);
      if (h) return h(...args);
      return undefined;
    },
  },
  window: {
    createOutputChannel: () => ({
      clear: () => {},
      appendLine: (l) => obs.channel.push(l),
      show: () => {},
      dispose: () => {},
    }),
    showInformationMessage: async (m) => { obs.info.push(m); return undefined; },
    showWarningMessage: async (m) => { obs.warn.push(m); return warnQueue.length ? warnQueue.shift() : undefined; },
    showErrorMessage: (m) => { obs.err.push(m); },
    showInputBox: async () => (inputQueue.length ? inputQueue.shift() : undefined),
    showQuickPick: async (items) => (quickQueue.length ? quickQueue.shift() : undefined),
    setStatusBarMessage: (m) => { obs.status.push(m); },
    registerWebviewViewProvider: () => ({ dispose() {} }),
    createStatusBarItem: () => ({ show() {}, dispose() {}, text: "" }),
  },
  env: {
    clipboard: { writeText: async (t) => { obs.clipboard = t; } },
    openExternal: async (uri) => { obs.opened.push(uri.toString()); return true; },
  },
  StatusBarAlignment: { Left: 1, Right: 2 },
};
const orig = Module._resolveFilename;
Module._resolveFilename = function (r, p, ...x) { if (r === "vscode") return "vscode-mock"; return orig.call(this, r, p, ...x); };
require.cache["vscode-mock"] = { id: "vscode-mock", filename: "vscode-mock", loaded: true, exports: vscodeMock };
// On Windows the claude:// routes check the registry for the Claude app's
// handler, which CI runners don't have. Pretend it is installed so these
// routing checks behave the same on every machine.
require(join(REPO, "dist/commands/claudeScheme.js")).claudeSchemeRegistered = () => true;

// ---------- realistic repo ----------
function git(cmd, cwd) {
  return execSync("git " + cmd, {
    cwd, stdio: ["pipe", "pipe", "pipe"], shell: true,
    env: { ...process.env, GIT_AUTHOR_NAME: "Dev", GIT_AUTHOR_EMAIL: "dev@x", GIT_COMMITTER_NAME: "Dev", GIT_COMMITTER_EMAIL: "dev@x" },
  }).toString().trim();
}
function makeRealRepo() {
  const ws = join(tmpdir(), "e2e-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7));
  mkdirSync(ws, { recursive: true });
  git("init -b main", ws);   // explicit: Ubuntu's git may default to master
  writeFileSync(join(ws, "index.js"), "console.log('v1');\n");
  git("add -A", ws); git('commit -m "feat: initial project scaffold"', ws);
  writeFileSync(join(ws, "auth.js"), "// auth\n");
  git("add -A", ws); git('commit -m "feat: add session login with cookies"', ws);
  writeFileSync(join(ws, "index.js"), "console.log('v2');\n");
  git("add -A", ws); git('commit -m "fix: correct startup log message"', ws);
  // a second branch
  git("branch feature/jwt", ws);
  // uncommitted changes
  writeFileSync(join(ws, "auth.js"), "// auth\n// WIP jwt\n");
  writeFileSync(join(ws, "notes.md"), "scratch\n");
  return ws;
}

// ---------- test harness ----------
let pass = 0, fail = 0;
const ok = (m) => { console.log("  ✓ " + m); pass++; };
const bad = (m, e) => { console.error("  ✗ " + m + (e ? "\n      -> " + e : "")); fail++; };
const check = (c, m, e) => c ? ok(m) : bad(m, e);

// real compiled modules
const { startTask } = require(join(REPO, "dist/commands/startTask.js"));
const { renameTask } = require(join(REPO, "dist/commands/renameTask.js"));
const { addConstraint } = require(join(REPO, "dist/commands/addConstraint.js"));
const { addNote } = require(join(REPO, "dist/commands/addNote.js"));
const { addFailed } = require(join(REPO, "dist/commands/addFailed.js"));
const { savePoint } = require(join(REPO, "dist/commands/savePoint.js"));
const { send } = require(join(REPO, "dist/commands/send.js"));
const { chooseProvider } = require(join(REPO, "dist/commands/chooseProvider.js"));
const { resetSettings } = require(join(REPO, "dist/commands/resetSettings.js"));
const { compilePrompt } = require(join(REPO, "dist/commands/compilePrompt.js"));
const { getLastAsk } = require(join(REPO, "dist/commands/askClaude.js"));
const { getLastSend, clearLastSend } = require(join(REPO, "dist/commands/send.js"));
const core = require(join(REPO, "dist/core/index.js"));
const { writeClaudeMd } = require(join(REPO, "dist/core/claudeMd.js"));
const { watchBranch } = require(join(REPO, "dist/core/git/watcher.js"));
const { ContextpointSidebarProvider } = require(join(REPO, "dist/views/SidebarProvider.js"));
const { watchState } = require(join(REPO, "dist/core/state/watcher.js"));

function makeCtx(provider, apiKey) {
  const gs = new Map();
  const sec = new Map();
  if (provider) gs.set("contextpoint.aiProvider", provider);
  if (apiKey) sec.set("contextpoint.anthropicApiKey", apiKey);
  return {
    globalState: { get: (k) => gs.get(k), update: async (k, v) => { v === undefined ? gs.delete(k) : gs.set(k, v); } },
    secrets: { get: async (k) => sec.get(k), store: async (k, v) => sec.set(k, v), delete: async (k) => sec.delete(k) },
    subscriptions: [],
    extensionUri: vscodeMock.Uri.parse(REPO),
    _gs: gs, _sec: sec,
  };
}
const channel = vscodeMock.window.createOutputChannel();
const noop = () => {};
const renderHtml = (ws, provider, hasKey) => {
  const p = new ContextpointSidebarProvider(ws, vscodeMock.Uri.parse(REPO));
  p.hasApiKey = !!hasKey; p.aiProvider = provider;
  return p["getHtml"]({ cspSource: "self" });
};

// ============================================================
// FLOW 1 — fresh open, no task → auto-detect from last commit
// ============================================================
console.log("\n[1] auto-detect task from last commit");
{
  const ws = makeRealRepo();
  const auto = core.getAutoContext(ws);
  // last commit is "fix: correct startup log message" -> prefix stripped
  check(auto.suggestedTask.length > 0, "a task is suggested from git", "got: " + JSON.stringify(auto.suggestedTask));
  check(!/^fix:/.test(auto.suggestedTask), "conventional-commit prefix stripped", "got: " + auto.suggestedTask);
  check(auto.suggestedTask.toLowerCase().includes("startup log"), "suggestion comes from the latest commit", "got: " + auto.suggestedTask);
  // simulate the bootstrap that activate() does
  const created = core.initState(ws, auto.suggestedTask);
  check(core.loadState(ws)?.taskGoal === auto.suggestedTask, "task persisted to state.json");
  await rm(ws, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}

// ============================================================
// FLOW 2 — empty repo, no task → "name a task first", no crash
// ============================================================
console.log("\n[2] empty repo, no task");
{
  const ws = join(tmpdir(), "e2e-empty-" + Date.now());
  mkdirSync(ws, { recursive: true });
  git("init", ws);
  let html;
  try { html = renderHtml(ws, undefined, false); ok("render does not crash on empty repo"); }
  catch (e) { bad("render does not crash on empty repo", e.message); html = ""; }
  check(html.includes("name a task first"), "SEND button reads 'name a task first'");
  check(html.includes("click to name a task"), "header offers to name a task");
  await rm(ws, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}

// ============================================================
// FLOW 3 — rename preserves constraints/notes/failed
// ============================================================
console.log("\n[3] rename keeps everything else");
{
  const ws = makeRealRepo();
  core.initState(ws, "Original task");
  await addConstraint(ws, "Do not touch auth.js");
  await addNote(ws, "index.js is the entry point");
  await addFailed(ws, "Tried rewriting cookies, broke sessions");
  inputQueue.length = 0; // rename uses value arg, not input box
  await renameTask(ws, "Renamed task");
  const s = core.loadState(ws);
  check(s.taskGoal === "Renamed task", "task renamed");
  check(s.constraints.length === 1 && s.constraints[0].includes("auth.js"), "constraint survived rename");
  check(s.notes.length === 1, "note survived rename");
  check(s.failedAttempts.length === 1, "failed attempt survived rename");
  await rm(ws, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}

// ============================================================
// FLOW 4 — add constraint/note/failed → CLAUDE.md updates on disk
// ============================================================
console.log("\n[4] adds sync to CLAUDE.md on disk");
{
  const ws = makeRealRepo();
  core.initState(ws, "Build JWT auth");
  await addConstraint(ws, "Keep session login working");
  let md = readFileSync(join(ws, "CLAUDE.md"), "utf8");
  check(md.includes("Keep session login working"), "CLAUDE.md has the constraint after add");
  await addFailed(ws, "Swapped middleware order, 500s");
  md = readFileSync(join(ws, "CLAUDE.md"), "utf8");
  check(md.includes("Swapped middleware order"), "CLAUDE.md has the failed attempt");
  check(md.includes("Do Not Repeat"), "failed section header present");
  await addNote(ws, "Token TTL is 15m");
  md = readFileSync(join(ws, "CLAUDE.md"), "utf8");
  check(md.includes("Token TTL is 15m"), "CLAUDE.md has the note");
  await rm(ws, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}

// ============================================================
// FLOW 5 — save checkpoint captures git; Escape cancels
// ============================================================
console.log("\n[5] save checkpoint + Escape cancels");
{
  const ws = makeRealRepo();
  core.initState(ws, "Task");
  inputQueue.push("Session login verified working");   // summary
  reset();
  await savePoint(ws);
  let s = core.loadState(ws);
  check(s.checkpoints.length === 1, "one checkpoint saved");
  const cp = s.checkpoints[0];
  check(cp.branch === "main", "checkpoint captured branch", "branch: " + cp.branch);
  check(!!cp.commit && cp.commit !== "no commit", "checkpoint captured commit", "commit: " + cp.commit);
  check(cp.changedFiles.some((f) => f.includes("auth.js")), "checkpoint captured changed files", JSON.stringify(cp.changedFiles));
  check(cp.summary === "Session login verified working", "summary saved");

  // Escape (undefined) must NOT save
  inputQueue.length = 0; // next showInputBox returns undefined
  reset();
  await savePoint(ws);
  s = core.loadState(ws);
  check(s.checkpoints.length === 1, "Escape cancelled — still only one checkpoint");
  check(obs.info.length === 0, "no 'saved' toast on cancel");
  await rm(ws, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}

// ============================================================
// FLOW 6 — SEND for each provider (clipboard-first delivery)
// ============================================================
console.log("\n[6] SEND: prompt to clipboard, bare URL opened, no garbled query");
{
  const ws = makeRealRepo();
  core.initState(ws, "task with ## heading and #hash");
  // The prompt must reach the clipboard intact and never be crammed (encoded)
  // into the URL — that is what arrived as %23%23 garbage in the real app.
  const promptOk = () => obs.clipboard?.includes("## task") && obs.clipboard?.includes("## heading");
  const urlClean = (u) => !u.includes("%23") && !u.toLowerCase().includes("heading");

  // code
  reset();
  await send(ws, makeCtx("code"), channel, noop);
  check(promptOk(), "code: full prompt on clipboard");
  check((obs.opened[0] ?? "").startsWith("claude://code/new"), "code: claude://code/new", (obs.opened[0] ?? "").slice(0, 40));
  check((obs.opened[0] ?? "").includes("cwd="), "code: keeps cwd param");
  check(urlClean(obs.opened[0] ?? ""), "code: prompt NOT in URL (no %23 garble)");
  check(obs.info.some((m) => /paste/i.test(m)), "code: tells the user to paste");

  // desktop
  reset();
  await send(ws, makeCtx("desktop"), channel, noop);
  check(promptOk(), "desktop: full prompt on clipboard");
  check((obs.opened[0] ?? "") === "claude://claude.ai/new", "desktop: bare claude://claude.ai/new");
  check(urlClean(obs.opened[0] ?? ""), "desktop: prompt NOT in URL");

  // browser
  reset();
  await send(ws, makeCtx("browser"), channel, noop);
  check(promptOk(), "browser: full prompt on clipboard");
  check((obs.opened[0] ?? "") === "https://claude.ai/new", "browser: bare https://claude.ai/new");
  check(urlClean(obs.opened[0] ?? ""), "browser: prompt NOT in URL");

  // double-click (two concurrent sends) → one open
  reset();
  await Promise.all([send(ws, makeCtx("browser"), channel, noop), send(ws, makeCtx("browser"), channel, noop)]);
  check(obs.opened.length === 1, "double-click fires once", "opened " + obs.opened.length + " times");

  // api, no key → warn, no crash, no open
  reset();
  await send(ws, makeCtx("api", undefined), channel, noop);
  check(obs.warn.some((m) => /Anthropic API key/i.test(m)), "api-no-key warns");
  check(obs.opened.length === 0, "api-no-key opens nothing");
  await rm(ws, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}

// ============================================================
// FLOW 7 — set up claude → QuickPick saves provider
// ============================================================
console.log("\n[7] provider picker saves choice");
{
  const ctx = makeCtx(undefined);
  quickQueue.push({ value: "subscription" }, { value: "code" });
  const got = await chooseProvider(ctx);
  check(got === "code", "returns chosen provider 'code'", "got: " + got);
  check(ctx._gs.get("contextpoint.aiProvider") === "code", "saved to globalState");

  // api path with an existing key → persists "api" without any prompt
  const ctx2 = makeCtx(undefined, "sk-ant-existing");
  quickQueue.push({ value: "api" });
  reset();
  const got2 = await chooseProvider(ctx2);
  check(got2 === "api", "api path returns 'api'");
  check(ctx2._gs.get("contextpoint.aiProvider") === "api", "api saved to globalState");

  // api path, key prompt cancelled → provider must NOT be persisted
  // (the old behavior left a sticky broken "api" provider with no key).
  const ctx3 = makeCtx(undefined);
  quickQueue.push({ value: "api" });
  reset();
  const got3 = await chooseProvider(ctx3);
  check(got3 === undefined, "cancelled key prompt returns undefined");
  check(ctx3._gs.get("contextpoint.aiProvider") === undefined, "no provider persisted without a key");
}

// ============================================================
// FLOW 8 — branch switch → watcher fires + CLAUDE.md updates
// ============================================================
console.log("\n[8] branch switch fires watcher + updates CLAUDE.md");
{
  const ws = makeRealRepo();
  core.initState(ws, "Task on main");
  const events = [];
  // The watcher POLLS .git/HEAD (VS Code's FS watcher doesn't reliably fire
  // for paths inside .git — confirmed live), so this test waits for a real
  // poll tick instead of simulating a watcher event.
  const w = watchBranch(ws, (nb, ob) => events.push([ob, nb]));
  check(w && typeof w.dispose === "function", "watcher returns a disposable");

  git("checkout feature/jwt", ws);   // real branch switch on disk
  await new Promise((r) => setTimeout(r, 2600)); // > one poll interval
  check(events.length === 1, "watcher fired once on branch change", "fired " + events.length);
  check(events[0]?.[0] === "main" && events[0]?.[1] === "feature/jwt", "reports main -> feature/jwt", JSON.stringify(events[0]));

  // extension rewrites an untracked CLAUDE.md with new branch on this event
  const s = core.loadState(ws);
  await require(join(REPO, "dist/core/claudeMd.js")).writeClaudeMdUnlessTracked(ws, s, core.getGitContext(ws));
  const md = readFileSync(join(ws, "CLAUDE.md"), "utf8");
  check(md.includes("feature/jwt"), "CLAUDE.md shows the new branch", md.split("\n").find((l) => l.includes("Branch")));
  if (w && w.dispose) w.dispose();
  await rm(ws, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}

// ============================================================
// FLOW 9 — reset clears everything
// ============================================================
console.log("\n[9] reset clears provider + key + caches");
{
  const ctx = makeCtx("api", "sk-ant-secret");
  // prime an in-memory send stat
  clearLastSend();
  const sendMod = require(join(REPO, "dist/commands/send.js"));
  sendMod.setLastSend({ provider: "api", afterLines: 20, at: new Date().toISOString() });
  warnQueue.push("Reset");   // confirm dialog
  reset();
  await resetSettings(ctx);
  check(ctx._gs.get("contextpoint.aiProvider") === undefined, "provider cleared from globalState");
  check(ctx._sec.get("contextpoint.anthropicApiKey") === undefined, "API key deleted from secrets");
  check(getLastSend() === null, "cached send stats cleared");
  check(getLastAsk() === null, "cached API response cleared");

  // Cancel path keeps things
  const ctx2 = makeCtx("api", "sk-ant-x");
  warnQueue.push("Cancel");
  await resetSettings(ctx2);
  check(ctx2._sec.get("contextpoint.anthropicApiKey") === "sk-ant-x", "cancel keeps the API key");
}

// ============================================================
// PART 3 — read the actual artifacts
// ============================================================
console.log("\n[part3] print real compiled prompt + CLAUDE.md");
{
  const ws = makeRealRepo();
  const s = core.initState(ws, "Add JWT auth while keeping session login");
  s.constraints = ["Do not break existing session cookies", "No new dependencies"];
  s.failedAttempts = ["Replaced the login route wholesale — broke logout"];
  s.notes = ["auth.js holds the legacy cookie helpers"];
  core.saveState(ws, s);
  const git2 = core.getGitContext(ws);
  const compiled = core.compile(s, git2, ["src/server.ts"]);
  console.log("\n----- COMPILED PROMPT -----\n" + compiled.prompt + "\n----- END -----");
  check(compiled.prompt.includes("## task"), "prompt has task section");
  check(compiled.prompt.includes("## constraints"), "prompt has constraints section");
  check(compiled.prompt.includes("## failed attempts — do not repeat"), "prompt has failed section");
  check(compiled.includedSections.length >= 4, "includedSections reported: " + compiled.includedSections.join(", "));
  // Honest token accounting replaced the fabricated 4000-line baseline.
  check(compiled.promptTokens > 0, "promptTokens estimated: " + compiled.promptTokens);
  check(compiled.baselineTokens > 0, "baselineTokens estimated: " + compiled.baselineTokens);

  writeClaudeMd(ws, s, git2);
  const md = readFileSync(join(ws, "CLAUDE.md"), "utf8");
  console.log("\n----- CLAUDE.md -----\n" + md + "----- END -----");
  check(md.startsWith("<!-- contextpoint:begin -->"), "CLAUDE.md wrapped in managed-block markers");
  check(md.includes("# Contextpoint Context"), "CLAUDE.md title correct");
  check(md.includes("Auto-generated by Contextpoint"), "CLAUDE.md footer correct");
  await rm(ws, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}

// ============================================================
// FLOW 10 — changed files include untracked, exclude own artifacts
// ============================================================
console.log("\n[10] changed files include new (untracked) files, exclude Contextpoint's own");
{
  const ws = makeRealRepo();               // has modified auth.js + untracked notes.md
  const s = core.initState(ws, "Task");    // writes .contextpoint/state.json
  writeClaudeMd(ws, s, core.getGitContext(ws)); // writes CLAUDE.md
  const git2 = core.getGitContext(ws);
  check(git2.changedFiles.includes("auth.js"), "tracked modification present", JSON.stringify(git2.changedFiles));
  check(git2.changedFiles.includes("notes.md"), "untracked new file present", JSON.stringify(git2.changedFiles));
  check(!git2.changedFiles.includes("CLAUDE.md"), "CLAUDE.md excluded from changed files");
  check(!git2.changedFiles.some((f) => f.startsWith(".contextpoint")), ".contextpoint/ excluded from changed files");
  await rm(ws, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}

// ============================================================
// FLOW 11 — outside write to state.json → state watcher fires
// ============================================================
console.log("\n[11] state.json writes fire the state watcher");
{
  const ws = makeRealRepo();               // no .contextpoint/ yet
  let fired = 0;
  const w = watchState(ws, () => fired++);
  const tick = () => new Promise((r) => setTimeout(r, 2600)); // > one poll interval
  await tick();

  let before = fired;
  core.initState(ws, "Created outside the sidebar");
  await tick();
  check(fired > before, "fires when state.json is created");

  before = fired;
  core.mutateState(ws, (s) => s.notes.push("saved from the terminal"));
  await tick();
  check(fired > before, "fires when state.json is rewritten");

  before = fired;
  await tick();
  check(fired === before, "quiet while state.json is unchanged");

  w.dispose();
  core.mutateState(ws, (s) => s.notes.push("after dispose"));
  await tick();
  check(fired === before, "silent after dispose");
  await rm(ws, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}

console.log(`\n=== ${pass} passed, ${fail} failed ===`);
process.exit(fail ? 1 : 0);
