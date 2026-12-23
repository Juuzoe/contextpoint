// Mock the `vscode` module so we can `require` SidebarProvider.ts in Node
// and drive its render across every meaningful UI state — no task, no
// provider, with task, with state, API + no key, API + key, etc.
//
// This is the closest we can get to "clicking every button" without a
// live extension host: we exercise the render function directly with the
// state matrix and assert the HTML has the right controls in each case.

import { createRequire } from "node:module";
import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execSync } from "node:child_process";
import Module from "node:module";

const require = createRequire(import.meta.url);
import { fileURLToPath } from "node:url";
const REPO = fileURLToPath(new URL("..", import.meta.url));

// ---- vscode module mock ----
const disposables = [];
const vscodeMock = {
  workspace: {
    workspaceFolders: undefined,
    createFileSystemWatcher: () => ({ onDidChange: () => {}, onDidCreate: () => {}, dispose: () => {} }),
    textDocuments: [],
    asRelativePath: (u) => u,
  },
  RelativePattern: class { constructor(base, pat) { this.base = base; this.pat = pat; } },
  Uri: {
    parse: (s) => ({ toString: () => s }),
    from: (o) => ({ toString: () => JSON.stringify(o) }),
  },
  commands: {
    registerCommand: () => ({ dispose: () => {} }),
    executeCommand: async () => {},
  },
  window: {
    createOutputChannel: () => ({ clear: () => {}, appendLine: () => {}, show: () => {} }),
    showInformationMessage: async () => {},
    showWarningMessage: async () => {},
    showErrorMessage: () => {},
    showInputBox: async () => undefined,
    setStatusBarMessage: () => {},
    registerWebviewViewProvider: () => ({ dispose: () => {} }),
  },
  env: { clipboard: { writeText: async () => {} }, openExternal: async () => true },
  ExtensionContext: class {},
};

// Intercept `require("vscode")` for the compiled dist/ code.
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, ...rest) {
  if (request === "vscode") return "vscode-mock";
  return origResolve.call(this, request, parent, ...rest);
};
require.cache["vscode-mock"] = {
  id: "vscode-mock",
  filename: "vscode-mock",
  loaded: true,
  exports: vscodeMock,
};

// ---- scratch workspace with git + state ----
const WS = join(tmpdir(), "sidebar-test-" + Date.now());
mkdirSync(WS, { recursive: true });
execSync("git init", { cwd: WS, stdio: "ignore" });
writeFileSync(join(WS, "README.md"), "# t\n");
execSync("git add -A", { cwd: WS, stdio: "ignore" });
execSync('git commit -m "feat: initial widget scaffold"', {
  cwd: WS,
  stdio: "ignore",
  shell: true,
  env: { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@t" },
});

function seedState(state) {
  mkdirSync(join(WS, ".contextpoint"), { recursive: true });
  writeFileSync(join(WS, ".contextpoint/state.json"), JSON.stringify(state, null, 2));
}
function clearState() {
  const p = join(WS, ".contextpoint/state.json");
  if (existsSync(p)) rmSync(p);
}
const stateWithAll = {
  version: 1,
  taskId: "t1",
  taskGoal: "Build widget with JWT auth",
  status: "active",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  autoDetected: false,
  constraints: ["Don't rewrite auth", "Keep tests green"],
  nonGoals: [],
  notes: ["Legacy helper in widget.ts"],
  failedAttempts: ["Rewrote parser, broke tests"],
  importantFiles: [],
  checkpoints: [],
};

// ---- import provider ----
const { ContextpointSidebarProvider } = require(join(REPO, "dist/views/SidebarProvider.js"));

function render({ state, provider, hasKey }) {
  if (state) seedState(state); else clearState();
  const p = new ContextpointSidebarProvider(WS, vscodeMock.Uri.parse(REPO));
  p.hasApiKey = !!hasKey;
  p.aiProvider = provider;
  // getHtml is private; call via the view path.
  const html = p["getHtml"]({ cspSource: "self" });
  return html;
}

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { console.log("  ✓ " + label); passed++; }
  else       { console.error("  ✗ " + label); failed++; }
}
function has(html, substr) { return html.includes(substr); }
function lacks(html, substr) { return !html.includes(substr); }

// === Test matrix ===

console.log("\n[case] no task, no provider");
{
  const html = render({ state: null, provider: undefined, hasKey: false });
  assert(has(html, "click to name a task") || has(html, "start:"), "shows a start/name-task CTA");
  // Task is the entry step, so both no-task labels win over set-up-claude.
  assert(has(html, "name a task first"), 'SEND button reads "name a task first"');
  assert(has(html, "disabled"), "SEND button disabled");
  assert(lacks(html, "+ constraint"), "constraint chip hidden");
  assert(lacks(html, "save snapshot"), "save-checkpoint chip hidden");
  assert(lacks(html, '<span class="kbd">'), "no visible keyboard shortcut chip");
}

console.log("\n[case] no task, provider=code");
{
  const html = render({ state: null, provider: "code", hasKey: false });
  assert(has(html, "name a task first"), 'SEND reads "name a task first"');
  assert(has(html, "disabled"), "SEND disabled");
  assert(has(html, "connect claude code"), "connect-claude-code button visible for code");
}

console.log("\n[case] task exists, provider=code");
{
  const html = render({ state: stateWithAll, provider: "code", hasKey: false });
  assert(has(html, "Build widget with JWT auth"), "task rendered");
  assert(has(html, "send to claude"), "SEND active label");
  assert(has(html, "Ctrl+Alt+S"), "keyboard shortcut hint shown");
  assert(has(html, "+ constraint"), "constraint chip visible");
  assert(has(html, "+ failed"), "failed chip visible");
  assert(has(html, "+ note"), "note chip visible");
  assert(has(html, "save snapshot"), "save-checkpoint chip visible");
  assert(has(html, "via claude code"), "route line shows provider");
  assert(has(html, "constraints"), "constraints section rendered");
  assert(has(html, "Don&#39;t rewrite auth"), "constraint content escaped correctly");
  assert(has(html, "failed attempts"), "failed section rendered");
  assert(has(html, "Rewrote parser, broke tests"), "failed content rendered");
  assert(has(html, "notes"), "notes section rendered");
  assert(has(html, "Legacy helper in widget.ts"), "note content rendered");
  assert(has(html, "connect claude code"), "connect button visible for code");
  assert(has(html, "renameTask"), "task button hooks to renameTask");
  assert(lacks(html, "add api key"), "add-api-key not shown for non-API provider");
  assert(lacks(html, "change key"), "change-key not shown for non-API provider");
}

console.log("\n[case] task exists, provider=api, NO key");
{
  const html = render({ state: stateWithAll, provider: "api", hasKey: false });
  assert(has(html, "send to claude"), "SEND label active");
  assert(has(html, "add api key"), "add-api-key link visible");
  assert(has(html, "primary-link"), "add-api-key styled as primary");
  assert(has(html, "via anthropic api"), "route label for API");
  assert(lacks(html, "connect claude code"), "connect button hidden for api provider");
}

console.log("\n[case] task exists, provider=api, HAS key");
{
  const html = render({ state: stateWithAll, provider: "api", hasKey: true });
  assert(has(html, "change key"), "change-key link visible");
  assert(lacks(html, "add api key"), "add-api-key hidden when key set");
}

console.log("\n[case] task exists, provider=browser");
{
  const html = render({ state: stateWithAll, provider: "browser", hasKey: false });
  assert(has(html, "via claude.ai"), "browser route label");
  assert(lacks(html, "connect claude code"), "connect button hidden for browser");
  assert(lacks(html, "add api key"), "no api key affordance for browser");
}

console.log("\n[case] task exists, provider=desktop");
{
  const html = render({ state: stateWithAll, provider: "desktop", hasKey: false });
  assert(has(html, "via claude app"), "desktop route label");
  assert(lacks(html, "connect claude code"), "connect button hidden for desktop (Claude Code only)");
}

console.log("\n[case] no provider yet but task exists");
{
  const html = render({ state: stateWithAll, provider: undefined, hasKey: false });
  assert(has(html, "set up claude"), "SEND label prompts setup");
  assert(has(html, "choose provider") || has(html, "change"), "provider link in utility row");
  assert(has(html, "pick a claude provider"), "route line prompts pick");
}

console.log("\n[case] snapshots: listed, reviewed, removed");
{
  const { checkpointKey } = require(join(REPO, "dist/core/state/store.js"));
  const { loadState } = require(join(REPO, "dist/core/state/store.js"));

  assert(has(render({ state: stateWithAll, provider: "code" }), "No snapshots yet."), "empty state with a task");
  assert(has(render({ state: null }), "No snapshots yet."), "empty state without a task");

  // The second entry has no id or time, as a hand-edited file might.
  seedState({
    ...stateWithAll,
    checkpoints: [
      { id: "cp_1", createdAt: "2026-03-01T08:00:00.000Z", branch: "main", commit: "abc1234", changedFiles: [], summary: "feat: <login>", autoDetected: true },
      { summary: "hand written" },
      { id: "cp_3", createdAt: "2026-03-02T09:30:00.000Z", changedFiles: ["a.ts"], summary: "typed summary" },
    ],
  });
  const p = new ContextpointSidebarProvider(WS, vscodeMock.Uri.parse(REPO));
  let send;
  const webview = { cspSource: "self", html: "", options: {}, onDidReceiveMessage: (fn) => { send = fn; } };
  p.resolveWebviewView({ webview, onDidDispose: () => {} });

  assert(has(webview.html, "feat: &lt;login&gt;") && has(webview.html, "from commit"), "commit snapshot listed and escaped");
  assert(has(webview.html, "2026-03-02 09:30:00 UTC") && has(webview.html, "1 changed file"), "saved snapshot shows time and files");
  assert(webview.html.indexOf("typed summary") < webview.html.indexOf("hand written"), "newest first");

  const keys = () => loadState(WS).checkpoints.map(checkpointKey);
  const [first, second] = keys();
  await send({ command: "toggleSnapshot", value: first });
  assert(has(webview.html, "- last checkpoint: 2026-03-01 08:00 UTC — feat: &lt;login&gt;"), "review shows the prompt line");
  await send({ command: "toggleSnapshot", value: first });
  assert(lacks(webview.html, "- last checkpoint:"), "review closes again");

  vscodeMock.window.showWarningMessage = async () => undefined;
  await send({ command: "deleteSnapshot", value: second });
  assert(keys().length === 3, "cancelled delete keeps the snapshot");

  vscodeMock.window.showWarningMessage = async () => "Delete";
  await send({ command: "deleteSnapshot", value: second });
  assert(keys().length === 2 && lacks(webview.html, "hand written"), "delete removes it from storage and the list");
  await send({ command: "deleteSnapshot", value: keys()[1] });
  await send({ command: "deleteSnapshot", value: keys()[0] });
  assert(keys().length === 0 && has(webview.html, "No snapshots yet."), "empty again after the last delete");
}

// cleanup
await rm(WS, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });

console.log(`\n=== ${passed} passed, ${failed} failed ===`);
process.exit(failed ? 1 : 0);
