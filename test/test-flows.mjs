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
  ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 },
  // Real URI implementation — a naive mock is exactly what hid the original
  // double-encoding bug.
  Uri: { parse: (s) => URI.parse(s), from: (o) => URI.from(o) },
  commands: { registerCommand: () => ({ dispose: () => {} }), executeCommand: async () => {} },
  window: {
    createOutputChannel: () => ({ clear: () => {}, append: () => {}, appendLine: () => {}, show: () => {} }),
    // Cancellable progress: tests call observations.cancelProgress() to press "Cancel".
    withProgress: async (_opts, task) => {
      const listeners = [];
      const token = { onCancellationRequested: (f) => { listeners.push(f); return { dispose: () => {} }; } };
      observations.progressOpts = _opts;
      observations.cancelProgress = () => listeners.forEach((f) => f());
      return task({ report: () => {} }, token);
    },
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
// On Windows the claude:// routes check the registry for the Claude app's
// handler, which CI runners don't have. Pretend it is installed so these
// routing checks behave the same on every machine.
require(join(REPO, "dist/commands/claudeScheme.js")).claudeSchemeRegistered = () => true;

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
const channel = { clear: () => {}, append: () => {}, appendLine: () => {}, show: () => {} };

// Server-sent events body, shaped like the Messages API streaming format.
const sseEvent = (ev) => `event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`;
function sseBody({ content = [], stop_reason, usage = {}, model = "claude-sonnet-5" }) {
  const events = [{ type: "message_start", message: { model, usage: { input_tokens: usage.input_tokens ?? 0, output_tokens: 1 } } }];
  content.forEach((c, index) => {
    events.push({ type: "content_block_start", index, content_block: { type: c.type, text: "" } });
    if (c.type === "text") events.push({ type: "content_block_delta", index, delta: { type: "text_delta", text: c.text } });
    events.push({ type: "content_block_stop", index });
  });
  events.push({ type: "message_delta", delta: { stop_reason }, usage: { output_tokens: usage.output_tokens ?? 0 } });
  events.push({ type: "message_stop" });
  return events.map(sseEvent).join("");
}
const sseResponse = (reply) => new Response(sseBody(reply), { status: 200, headers: { "content-type": "text/event-stream" } });
// A stream the test feeds by hand. Aborting the request errors the body,
// just as undici does.
function liveStream(signal) {
  let ctl;
  const body = new ReadableStream({ start(c) { ctl = c; } });
  signal?.addEventListener("abort", () => { try { ctl.error(new DOMException("aborted", "AbortError")); } catch {} });
  const enc = new TextEncoder();
  return {
    response: new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }),
    push: (ev) => ctl.enqueue(enc.encode(sseEvent(ev))),
    close: () => ctl.close(),
  };
}
const textDelta = (text) => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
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

console.log("\n[flow] Claude app missing: falls back to the browser");
const schemeModule = require(join(REPO, "dist/commands/claudeScheme.js"));
schemeModule.claudeSchemeRegistered = () => false;
for (const p of ["code", "desktop"]) {
  resetObs();
  await send(WS, mockContext(p), channel, refresh);
  check(observations.openedUris.length === 1, `${p}: one URL opened`);
  check(observations.openedUris[0] === "https://claude.ai/new", `${p}: opens https://claude.ai/new when claude:// is not registered`);
  check(promptDelivered(), `${p}: prompt on clipboard`);
  check(observations.infoMessages.some((m) => /opened claude\.ai in your browser instead/.test(m)), `${p}: tells the user the browser was used`);
}
schemeModule.claudeSchemeRegistered = () => true;
check(readLedger().sends === 5, "browser fallback sends are recorded in the ledger");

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
  return sseResponse(reply);
};
const output = [];
const apiChannel = { clear: () => { output.length = 0; }, append: (t) => output.push(t), appendLine: (l) => output.push(l), show: () => {} };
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
check(sentBody.stream === true, "request asks for a streamed reply");
check(sentBody.max_tokens === 4096, "unset token limit falls back to 4096");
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

for (const limit of [16000, 1024]) {
  settings.maxOutputTokens = limit;
  await askApi("end_turn");
  check(sentBody.max_tokens === limit, `token limit ${limit} applies to the next request`);
}
for (const bad of [0, -5, 1023, 5000.5, NaN, Infinity, "8000", null]) {
  settings.maxOutputTokens = bad;
  await askApi("end_turn");
  check(sentBody.max_tokens === 4096, `invalid token limit ${String(bad)} falls back to 4096`);
}
delete settings.maxOutputTokens;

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
globalThis.fetch = async () => sseResponse({
  content: [{ type: "text", text: "freshanswer42" }], stop_reason: "end_turn", usage: { input_tokens: 50, output_tokens: 5 },
});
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

console.log("\n[flow] provider=api, streaming + cancelling");
const { isAskPending, CANCELLED_NOTICE } = require(join(REPO, "dist/commands/askClaude.js"));
const { callClaude } = require(join(REPO, "dist/core/ai/claude.js"));
let live, fetchSignal;
globalThis.fetch = async (_url, init) => { fetchSignal = init.signal; live = liveStream(init.signal); return live.response; };
const startSend = () => { live = undefined; return send(WS, mockContext("api", "test-key"), apiChannel, refresh); };
const waitForFetch = async () => { for (let i = 0; i < 200 && !live; i++) await tick(5); };

// Text shows up while the reply is still streaming.
resetObs();
let inFlight = startSend();
await waitForFetch();
live.push({ type: "message_start", message: { model: "claude-sonnet-5", usage: { input_tokens: 7 } } });
live.push({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
live.push(textDelta("firstchunk "));
await tick();
check(output.join("").includes("firstchunk"), "streamed text reaches the output channel before the reply ends");
check(isAskPending(), "request still in progress while streaming");
check(observations.progressOpts?.cancellable === true, "progress notification offers Cancel");
live.push(textDelta("secondchunk"));
live.push({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 4 } });
live.push({ type: "message_stop" });
live.close();
await inFlight;
check(getLastAsk().ok && getLastAsk().text === "firstchunk secondchunk", "complete streamed reply stored in full");
check(getLastAsk().inputTokens === 7 && getLastAsk().outputTokens === 4, "token usage read from the stream");
check(!getLastAsk().incomplete, "complete reply: not marked incomplete");

// Cancel partway: request aborted, partial text kept and marked, no error.
resetObs();
const ledgerBeforeCancel = readLedger();
inFlight = startSend();
await waitForFetch();
live.push({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
live.push(textDelta("halfway there"));
await tick();
observations.cancelProgress();
await inFlight;
check(fetchSignal.aborted, "cancel aborts the underlying request");
check(!isAskPending(), "cancel clears the pending state");
check(getLastAsk()?.text === "halfway there", "cancel keeps the text already received");
check(getLastAsk()?.incomplete === CANCELLED_NOTICE, "cancelled partial reply is marked incomplete");
html = sidebar["getHtml"]({ cspSource: "self" });
check(html.includes(CANCELLED_NOTICE) && html.includes("halfway there"), "sidebar shows partial text with the incomplete notice");
check(!html.includes(">error<"), "sidebar shows no error for a cancel");
check(output.join("").includes(CANCELLED_NOTICE), "output channel marks the partial reply incomplete");
check(observations.errorMessages.length === 0, "cancel shows no error message");
check(JSON.stringify(readLedger()) === JSON.stringify(ledgerBeforeCancel), "cancelled request: ledger unchanged");

// Cancel before any text: nothing to show, still no error.
resetObs();
inFlight = startSend();
await waitForFetch();
observations.cancelProgress();
await inFlight;
check(fetchSignal.aborted, "cancel before text aborts the request");
check(getLastAsk() === null, "cancel before text: no error and no stale reply");
check(observations.errorMessages.length === 0, "cancel before text shows no error message");

// Failure partway: partial text kept and marked incomplete.
inFlight = startSend();
await waitForFetch();
live.push({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
live.push(textDelta("got this far"));
live.push({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } });
await inFlight;
check(getLastAsk()?.text === "got this far", "mid-stream error keeps the text already received");
check(/incomplete/.test(getLastAsk()?.incomplete ?? "") && getLastAsk().incomplete.includes("Overloaded"),
  "mid-stream error is marked incomplete with the reason");

// Connection drops partway.
inFlight = startSend();
await waitForFetch();
live.push({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
live.push(textDelta("dropped"));
live.close();
await inFlight;
check(getLastAsk()?.text === "dropped" && /incomplete/.test(getLastAsk().incomplete ?? ""), "dropped connection keeps partial text, marked incomplete");

console.log("\n[flow] idle timeout");
// A reply that keeps streaming outlives the idle window.
globalThis.fetch = async (_url, init) => {
  const s = liveStream(init.signal);
  (async () => {
    s.push({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    for (let i = 0; i < 6; i++) { await tick(30); s.push(textDelta(`p${i} `)); }
    s.push({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 6 } });
    s.push({ type: "message_stop" });
    s.close();
  })();
  return s.response;
};
let r = await callClaude("hi", "k", { idleTimeoutMs: 80 });
check(r.ok && r.text === "p0 p1 p2 p3 p4 p5 ", "a reply that keeps streaming is not cut off by the timeout");

// A stalled stream ends with a clear error and keeps what arrived.
globalThis.fetch = async (_url, init) => {
  const s = liveStream(init.signal);
  s.push({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
  s.push(textDelta("stuck"));
  return s.response;
};
r = await callClaude("hi", "k", { idleTimeoutMs: 50 });
check(!r.ok && r.kind === "network" && /No response from Claude/.test(r.message), "stalled stream ends with a clear timeout error");
check(r.partialText === "stuck", "stalled stream keeps the text already received");

// No headers at all.
globalThis.fetch = (_url, init) => new Promise((_, reject) => {
  init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
});
r = await callClaude("hi", "k", { idleTimeoutMs: 50 });
check(!r.ok && r.kind === "network" && /No response from Claude/.test(r.message), "stalled connection ends with a clear timeout error");
globalThis.fetch = realFetch;

rmSync(WS, { recursive: true, force: true });
console.log(`\n=== ${passed} passed, ${failed} failed ===`);
process.exit(failed ? 1 : 0);
