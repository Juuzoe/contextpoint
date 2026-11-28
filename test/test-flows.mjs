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
    openExternal: async (uri) => { observations.openedUris.push(uri.toString()); return !observations.openFails; },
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

const readLedger = () => JSON.parse(readFileSync(join(WS, ".contextpoint/ledger.json"), "utf8"));
check(readLedger().sends === 3, "each delivered send is recorded in the ledger");

console.log("\n[flow] nothing opens = nothing recorded");
const ledgerBeforeNoOpen = readLedger();
observations.openFails = true;
for (const p of ["browser", "code", "desktop"]) {
  resetObs();
  await send(WS, mockContext(p), channel, refresh);
  check(JSON.stringify(readLedger()) === JSON.stringify(ledgerBeforeNoOpen), `${p}: ledger unchanged when nothing opened`);
  check(!observations.statusMessages.some((m) => /opened/.test(m)), `${p}: no 'opened' status claimed`);
  check(observations.warningMessages.some((m) => /couldn't open claude\.ai/.test(m)), `${p}: warns that claude.ai didn't open`);
}
observations.openFails = false;

console.log("\n[flow] provider=api, no key");
resetObs();
const ledgerBeforeNoKey = readLedger();
await send(WS, mockContext("api", undefined), channel, refresh);
check(observations.warningMessages[0]?.includes("Anthropic API key"), "warns about missing key");
check(observations.openedUris.length === 0, "no URL opened for API path");
check(JSON.stringify(readLedger()) === JSON.stringify(ledgerBeforeNoKey), "missing key: ledger unchanged (nothing saved)");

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

console.log("\n[flow] provider=api, savings recorded only on success");
const { getLastSend, clearLastSend } = require(join(REPO, "dist/commands/send.js"));
const { formatTokens } = require(join(REPO, "dist/core/tokens.js"));
clearLastSend();
const ledgerBeforeFail = readLedger();
globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: "overloaded" } }), { status: 500 });
await send(WS, mockContext("api", "test-key"), apiChannel, refresh);
check(getLastAsk().ok === false, "failed request reported as failed");
check(JSON.stringify(readLedger()) === JSON.stringify(ledgerBeforeFail), "failed request: ledger unchanged (nothing saved)");
check(getLastSend() === null, "failed request: no last-send line");
globalThis.fetch = async () => { throw new Error("network down"); };
await send(WS, mockContext("api", "test-key"), apiChannel, refresh);
check(JSON.stringify(readLedger()) === JSON.stringify(ledgerBeforeFail), "network error: ledger unchanged (nothing saved)");
check(getLastSend() === null, "network error: no last-send line");

// Successful send with git state untouched: the refresh that shows the
// reply must already show the new last-send line and saved total.
globalThis.fetch = async () => new Response(JSON.stringify({
  content: [{ type: "text", text: "freshanswer42" }], stop_reason: "end_turn", usage: { input_tokens: 50, output_tokens: 5 },
}), { status: 200 });
const renders = [];
const renderRefresh = () => renders.push(sidebar["getHtml"]({ cspSource: "self" }));
await send(WS, mockContext("api", "test-key"), apiChannel, renderRefresh);
const ledgerAfterOk = readLedger();
check(ledgerAfterOk.sends === ledgerBeforeFail.sends + 1, "successful request: one send recorded");
check(ledgerAfterOk.tokensSaved >= ledgerBeforeFail.tokensSaved, "saved total never goes down");
check(getLastSend()?.savedTotal === ledgerAfterOk.tokensSaved, "last send carries the new saved total");
const totalLine = `est. ~${formatTokens(ledgerAfterOk.tokensSaved)} tok trimmed vs. full context so far`;
const replyRenders = renders.filter((h) => h.includes("freshanswer42"));
check(replyRenders.length > 0, "sidebar re-rendered with the reply");
check(replyRenders.every((h) => h.includes(`~${formatTokens(getLastSend().promptTokens)} tok sent`) && h.includes(totalLine)),
  "every render showing the reply shows the new last-send line and estimated total");
check(!("calibration" in ledgerAfterOk), "real usage does not feed a calibration factor");
globalThis.fetch = realFetch;

rmSync(WS, { recursive: true, force: true });
console.log(`\n=== ${passed} passed, ${failed} failed ===`);
process.exit(failed ? 1 : 0);
