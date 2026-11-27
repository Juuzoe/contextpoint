// Verify send() routing. The prompt is delivered via the CLIPBOARD (reliable),
// and a bare/cwd-only new-chat URL is opened — the multi-line prompt is never
// crammed into a URL query, which used to arrive percent-encoded and garbled.
//
// Uses the REAL VS Code URI implementation (vscode-uri) so URL construction is
// validated exactly as the extension host would serialize it.

import { createRequire } from "node:module";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import { mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execSync } from "node:child_process";
import { URI } from "vscode-uri";

const require = createRequire(import.meta.url);
const REPO = fileURLToPath(new URL("..", import.meta.url));

const observations = { clipboard: null, openedUris: [], statusMessages: [], infoMessages: [], warningMessages: [], errorMessages: [] };

const vscodeMock = {
  workspace: {
    workspaceFolders: undefined,
    createFileSystemWatcher: () => ({ onDidChange: () => {}, onDidCreate: () => {}, dispose: () => {} }),
    textDocuments: [],
    asRelativePath: (u) => u,
  },
  RelativePattern: class {},
  // Real URI implementation — a naive mock is exactly what hid the original
  // double-encoding bug.
  Uri: { parse: (s) => URI.parse(s), from: (o) => URI.from(o) },
  commands: { registerCommand: () => ({ dispose: () => {} }), executeCommand: async () => {} },
  window: {
    createOutputChannel: () => ({ clear: () => {}, appendLine: () => {}, show: () => {} }),
    showInformationMessage: async (m) => { observations.infoMessages.push(m); return undefined; },
    showWarningMessage: async (m) => { observations.warningMessages.push(m); return undefined; },
    showErrorMessage: (m) => { observations.errorMessages.push(m); },
    showInputBox: async () => undefined,
    setStatusBarMessage: (m) => { observations.statusMessages.push(m); },
    registerWebviewViewProvider: () => ({ dispose: () => {} }),
  },
  env: {
    clipboard: { writeText: async (t) => { observations.clipboard = t; } },
    // Record what openExternal would actually transmit (the encoded form).
    openExternal: async (uri) => { observations.openedUris.push(uri.toString()); return true; },
  },
};
const orig = Module._resolveFilename;
Module._resolveFilename = function (r, p, ...x) { if (r === "vscode") return "vscode-mock"; return orig.call(this, r, p, ...x); };
require.cache["vscode-mock"] = { id: "vscode-mock", filename: "vscode-mock", loaded: true, exports: vscodeMock };

const WS = join(tmpdir(), "flow-test-" + Date.now());
mkdirSync(WS, { recursive: true });
execSync("git init", { cwd: WS, stdio: "ignore" });
writeFileSync(join(WS, "README.md"), "# test\n");
execSync("git add -A", { cwd: WS, stdio: "ignore" });
execSync('git commit -m "feat: seed"', { cwd: WS, stdio: "ignore", shell: true,
  env: { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@t" } });
mkdirSync(join(WS, ".contextpoint"), { recursive: true });
writeFileSync(join(WS, ".contextpoint/state.json"), JSON.stringify({
  version: 1, taskId: "t", taskGoal: "test with ## markdown # header", status: "active",
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  constraints: [], nonGoals: [], notes: [], failedAttempts: [], importantFiles: [], checkpoints: [],
}));

const { send } = require(join(REPO, "dist/commands/send.js"));

let passed = 0, failed = 0;
const check = (c, m) => c ? (console.log("  ✓ " + m), passed++) : (console.error("  ✗ " + m), failed++);
const resetObs = () => { observations.openedUris = []; observations.statusMessages = []; observations.infoMessages = []; observations.warningMessages = []; observations.errorMessages = []; observations.clipboard = null; };

function mockContext(provider, apiKey) {
  return {
    globalState: { get: (k) => k === "contextpoint.aiProvider" ? provider : undefined, update: async () => {} },
    secrets: { get: async (k) => k === "contextpoint.anthropicApiKey" ? apiKey : undefined, store: async () => {}, delete: async () => {} },
    subscriptions: [], extensionUri: URI.parse(REPO),
  };
}
const channel = { clear: () => {}, appendLine: () => {}, show: () => {} };
const refresh = () => {};

// The invariant that matters: the FULL, RAW prompt reaches the clipboard, and
// the opened URL never contains the (encoded) prompt.
const promptDelivered = () => observations.clipboard?.includes("## task") && observations.clipboard?.includes("test with ## markdown");
const urlHasNoPrompt = (u) => !u.includes("%23") && !u.toLowerCase().includes("task");

console.log("\n[flow] provider=code");
resetObs();
await send(WS, mockContext("code"), channel, refresh);
check(promptDelivered(), "full raw prompt copied to clipboard");
check(observations.openedUris.length === 1, "one URL opened");
check(observations.openedUris[0].startsWith("claude://code/new"), "code: claude://code/new");
check(/cwd(%3D|=)/.test(observations.openedUris[0]), "code: keeps a cwd param");
check(urlHasNoPrompt(observations.openedUris[0]), "code: prompt is NOT in the URL");
check(observations.infoMessages.some((m) => /paste/i.test(m)), "code: tells user to paste");

console.log("\n[flow] provider=desktop");
resetObs();
await send(WS, mockContext("desktop"), channel, refresh);
check(promptDelivered(), "desktop: prompt on clipboard");
check(observations.openedUris[0] === "claude://claude.ai/new", "desktop: bare claude://claude.ai/new");
check(urlHasNoPrompt(observations.openedUris[0]), "desktop: no prompt in URL");

console.log("\n[flow] provider=browser");
resetObs();
await send(WS, mockContext("browser"), channel, refresh);
check(promptDelivered(), "browser: prompt on clipboard");
check(observations.openedUris[0] === "https://claude.ai/new", "browser: bare https://claude.ai/new");
check(urlHasNoPrompt(observations.openedUris[0]), "browser: no prompt in URL");

console.log("\n[flow] provider=api, no key");
resetObs();
await send(WS, mockContext("api", undefined), channel, refresh);
check(observations.warningMessages[0]?.includes("Anthropic API key"), "warns about missing key");
check(observations.openedUris.length === 0, "no URL opened for API path");

console.log("\n[flow] no task");
resetObs();
rmSync(join(WS, ".contextpoint/state.json"));
await send(WS, mockContext("code"), channel, refresh);
check(observations.errorMessages[0]?.includes("No active task"), "clear error when no task");
check(observations.openedUris.length === 0, "nothing sent without task");

console.log("\n[flow] double-click fires once");
writeFileSync(join(WS, ".contextpoint/state.json"), JSON.stringify({
  version: 1, taskId: "t", taskGoal: "another task", status: "active",
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  constraints: ["A", "B"], nonGoals: [], notes: [], failedAttempts: [], importantFiles: [], checkpoints: [],
}));
resetObs();
await Promise.all([send(WS, mockContext("browser"), channel, refresh), send(WS, mockContext("browser"), channel, refresh)]);
check(observations.openedUris.length === 1, "double-click opens exactly one URL");

console.log("\n[flow] CLAUDE.md sync");
resetObs();
await send(WS, mockContext("code"), channel, refresh);
check(existsSync(join(WS, "CLAUDE.md")), "CLAUDE.md written by send()");
const md = readFileSync(join(WS, "CLAUDE.md"), "utf8");
check(md.includes("another task"), "CLAUDE.md has task");
check(md.includes("## Constraints"), "CLAUDE.md has constraints section");
check(md.includes("- A") && md.includes("- B"), "CLAUDE.md lists all constraints");

console.log("\n[flow] provider=api, model setting + cut-off replies");
const { ContextpointSidebarProvider } = require(join(REPO, "dist/views/SidebarProvider.js"));
const { getLastAsk } = require(join(REPO, "dist/commands/askClaude.js"));
const settings = {};
vscodeMock.workspace.getConfiguration = () => ({ get: (k, d) => settings[k] ?? d });
let reply, sentBody;
const realFetch = globalThis.fetch;
globalThis.fetch = async (_url, init) => {
  sentBody = JSON.parse(init.body);
  return new Response(JSON.stringify(reply), { status: 200 });
};
const output = [];
const apiChannel = { clear: () => { output.length = 0; }, appendLine: (l) => output.push(l), show: () => {} };
const sidebar = new ContextpointSidebarProvider(WS, URI.parse(REPO));
sidebar.aiProvider = "api";
const askApi = async (stopReason, content = [{ type: "text", text: "partial answer" }]) => {
  reply = { content, stop_reason: stopReason };
  await send(WS, mockContext("api", "test-key"), apiChannel, refresh);
  return sidebar["getHtml"]({ cspSource: "self" });
};
const noticed = (s) => s.includes("Reply cut off");

let html = await askApi("max_tokens");
check(sentBody.model === "claude-sonnet-5", "unset model falls back to the default");
check(noticed(html), "max_tokens: sidebar shows the cut-off notice");
check(noticed(output.join("\n")), "max_tokens: output channel shows the cut-off notice");

settings.model = "claude-test-model";
html = await askApi("end_turn");
check(sentBody.model === "claude-test-model", "changed model applies to the next request");
check(!noticed(html) && !noticed(output.join("\n")), "complete reply: no cut-off notice");

settings.model = "  ";
await askApi("end_turn");
check(sentBody.model === "claude-sonnet-5", "blank model falls back to the default");

await askApi("max_tokens", []);
check(getLastAsk().text.includes("cut off"), "max_tokens with no text: error says it was cut off");
globalThis.fetch = realFetch;

rmSync(WS, { recursive: true, force: true });
console.log(`\n=== ${passed} passed, ${failed} failed ===`);
process.exit(failed ? 1 : 0);
