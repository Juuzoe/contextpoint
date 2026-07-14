// Verify the send() function's routing branches and the deep-link URL
// construction — the code paths behind the SEND button.

import { createRequire } from "node:module";
import Module from "node:module";
import { mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execSync } from "node:child_process";

const require = createRequire(import.meta.url);
import { fileURLToPath } from "node:url";
const REPO = fileURLToPath(new URL("..", import.meta.url));

// Record everything the extension tries to do via vscode APIs.
const observations = {
  clipboard: null,
  openedUris: [],
  statusMessages: [],
  infoMessages: [],
  warningMessages: [],
  errorMessages: [],
  globalStateGets: {},
  globalStateSets: {},
  secretsGet: {},
};

const vscodeMock = {
  workspace: {
    workspaceFolders: undefined,
    createFileSystemWatcher: () => ({ onDidChange: () => {}, onDidCreate: () => {}, dispose: () => {} }),
    textDocuments: [],
    asRelativePath: (u) => u,
  },
  RelativePattern: class {},
  Uri: {
    parse: (s) => ({ toString: () => s }),
    from: (o) => ({
      scheme: o.scheme, authority: o.authority, path: o.path, query: o.query,
      toString: () => `${o.scheme}://${o.authority}${o.path ?? ""}${o.query ? "?" + o.query : ""}`,
    }),
  },
  commands: {
    registerCommand: () => ({ dispose: () => {} }),
    executeCommand: async (cmd, ...args) => {
      observations.commands = observations.commands || [];
      observations.commands.push({ cmd, args });
    },
  },
  window: {
    createOutputChannel: () => ({ clear: () => {}, appendLine: () => {}, show: () => {} }),
    showInformationMessage: async (m, ...actions) => { observations.infoMessages.push(m); return undefined; },
    showWarningMessage: async (m) => { observations.warningMessages.push(m); return undefined; },
    showErrorMessage: (m) => { observations.errorMessages.push(m); },
    showInputBox: async () => undefined,
    setStatusBarMessage: (m) => { observations.statusMessages.push(m); },
    registerWebviewViewProvider: () => ({ dispose: () => {} }),
  },
  env: {
    clipboard: { writeText: async (t) => { observations.clipboard = t; } },
    openExternal: async (uri) => { observations.openedUris.push(uri.toString()); return true; },
  },
};
const orig = Module._resolveFilename;
Module._resolveFilename = function (r, p, ...x) { if (r === "vscode") return "vscode-mock"; return orig.call(this, r, p, ...x); };
require.cache["vscode-mock"] = { id: "vscode-mock", filename: "vscode-mock", loaded: true, exports: vscodeMock };

// scratch workspace
const WS = join(tmpdir(), "flow-test-" + Date.now());
mkdirSync(WS, { recursive: true });
execSync("git init", { cwd: WS, stdio: "ignore" });
writeFileSync(join(WS, "README.md"), "# test\n");
execSync("git add -A", { cwd: WS, stdio: "ignore" });
execSync('git commit -m "feat: seed"', { cwd: WS, stdio: "ignore", shell: true,
  env: { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@t" } });
mkdirSync(join(WS, ".checkpoint"), { recursive: true });
writeFileSync(join(WS, ".checkpoint/state.json"), JSON.stringify({
  version: 1,
  taskId: "t",
  taskGoal: "test with ## markdown # header",   // markdown chars we care about
  status: "active",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  constraints: [],
  nonGoals: [],
  notes: [],
  failedAttempts: [],
  importantFiles: [],
  checkpoints: [],
}));

const { send } = require(join(REPO, "dist/commands/send.js"));

let passed = 0, failed = 0;
const check = (c, m) => c ? (console.log("  ✓ " + m), passed++) : (console.error("  ✗ " + m), failed++);
const resetObs = () => {
  observations.openedUris = [];
  observations.statusMessages = [];
  observations.infoMessages = [];
  observations.warningMessages = [];
  observations.clipboard = null;
};

function mockContext(provider, apiKey) {
  return {
    globalState: {
      get: (k) => k === "contextpoint.aiProvider" ? provider : undefined,
      update: async () => {},
    },
    secrets: {
      get: async (k) => k === "contextpoint.anthropicApiKey" ? apiKey : undefined,
      store: async () => {},
      delete: async () => {},
    },
    subscriptions: [],
    extensionUri: vscodeMock.Uri.parse(REPO),
  };
}

const channel = { clear: () => {}, appendLine: () => {}, show: () => {} };
const refresh = () => {};

// --- provider = code
console.log("\n[flow] provider=code");
resetObs();
await send(WS, mockContext("code", undefined), channel, refresh);
check(observations.clipboard?.includes("test with ## markdown"), "prompt copied to clipboard");
check(observations.openedUris.length === 1, "one URL opened");
const codeUri = observations.openedUris[0];
check(codeUri.startsWith("claude://code/new?"), "code deep link scheme");
check(codeUri.includes("cwd="), "cwd query param present");
// Critical: markdown # must NOT be double-encoded (%2523)
check(!codeUri.includes("%2523"), "no double-encoded #");
check(codeUri.includes("%23%23"), "single-encoded ## in query");
check(observations.statusMessages[0]?.includes("Sent to Claude Code"), "status message shown");

// --- provider = desktop
console.log("\n[flow] provider=desktop");
resetObs();
await send(WS, mockContext("desktop", undefined), channel, refresh);
check(observations.openedUris[0].startsWith("claude://claude.ai/new"), "desktop deep link");
check(!observations.openedUris[0].includes("%2523"), "desktop: no double encoding");

// --- provider = browser
console.log("\n[flow] provider=browser");
resetObs();
await send(WS, mockContext("browser", undefined), channel, refresh);
check(observations.openedUris[0].startsWith("https://claude.ai/new"), "browser https URL");
check(!observations.openedUris[0].includes("%2523"), "browser: no double encoding");

// --- provider = api, NO key
console.log("\n[flow] provider=api, no key");
resetObs();
await send(WS, mockContext("api", undefined), channel, refresh);
check(observations.warningMessages[0]?.includes("No Anthropic API key"), "warns about missing key");
check(observations.openedUris.length === 0, "no URL opened for API path");

// --- No task
console.log("\n[flow] no task");
resetObs();
rmSync(join(WS, ".checkpoint/state.json"));
await send(WS, mockContext("code", undefined), channel, refresh);
check(observations.errorMessages[0]?.includes("No active task"), "clear error when no task");
check(observations.openedUris.length === 0, "nothing sent without task");

// CLAUDE.md written on send with code provider — reseed state
writeFileSync(join(WS, ".checkpoint/state.json"), JSON.stringify({
  version: 1, taskId: "t", taskGoal: "another task", status: "active",
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  constraints: ["A", "B"], nonGoals: [], notes: [], failedAttempts: [], importantFiles: [], checkpoints: [],
}));
resetObs();
await send(WS, mockContext("code", undefined), channel, refresh);
console.log("\n[flow] CLAUDE.md sync");
check(existsSync(join(WS, "CLAUDE.md")), "CLAUDE.md written by send()");
const md = readFileSync(join(WS, "CLAUDE.md"), "utf8");
check(md.includes("another task"), "CLAUDE.md has task");
check(md.includes("## Constraints"), "CLAUDE.md has constraints section");
check(md.includes("- A") && md.includes("- B"), "CLAUDE.md lists all constraints");

rmSync(WS, { recursive: true, force: true });
console.log(`\n=== ${passed} passed, ${failed} failed ===`);
process.exit(failed ? 1 : 0);
