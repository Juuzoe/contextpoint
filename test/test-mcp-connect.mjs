// One-click MCP connect: writes a WORKING .mcp.json (node + bundled server
// path, not the broken `npx contextpoint`), merges with existing servers, and
// the server defaults root to cwd so Claude Code can call tools with no args.

import { createRequire } from "node:module";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import { mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";

const require = createRequire(import.meta.url);
const REPO = fileURLToPath(new URL("..", import.meta.url));

const vscodeMock = {
  workspace: { workspaceFolders: undefined, createFileSystemWatcher: () => ({ onDidChange() {}, onDidCreate() {}, dispose() {} }), textDocuments: [], asRelativePath: (u) => u },
  RelativePattern: class {},
  Uri: { parse: (s) => ({ toString: () => s, fsPath: s }), from: () => ({ toString: () => "" }) },
  commands: { registerCommand: () => ({ dispose() {} }), executeCommand: async () => {} },
  window: { createOutputChannel: () => ({ clear() {}, appendLine() {}, show() {} }), showInformationMessage: async () => undefined, showWarningMessage: async () => undefined, showErrorMessage() {}, showInputBox: async () => undefined, setStatusBarMessage() {}, registerWebviewViewProvider: () => ({ dispose() {} }) },
  env: { clipboard: { writeText: async () => {} }, openExternal: async () => true },
};
const orig = Module._resolveFilename;
Module._resolveFilename = function (r, p, ...x) { if (r === "vscode") return "vscode-mock"; return orig.call(this, r, p, ...x); };
require.cache["vscode-mock"] = { id: "vscode-mock", filename: "vscode-mock", loaded: true, exports: vscodeMock };

let pass = 0, fail = 0;
const ok = (m) => { console.log("  ✓ " + m); pass++; };
const bad = (m, e) => { console.error("  ✗ " + m + (e ? "\n      -> " + e : "")); fail++; };
const check = (c, m, e) => c ? ok(m) : bad(m, e);

const { writeMcpConfig, writeLauncher, mcpServerPath } = require(join(REPO, "dist/commands/connectMcp.js"));

console.log("\n[mcp-connect] writes a working .mcp.json via a version-stable launcher");
{
  const ws = join(tmpdir(), "mcpc-" + Date.now());
  const storage = join(tmpdir(), "mcpc-storage-" + Date.now());
  mkdirSync(ws, { recursive: true });
  const extPath = "C:/ext/contextpoint";
  // The launcher lives in globalStorage (survives extension updates) and
  // requires the CURRENT versioned server path.
  const launcher = writeLauncher(storage, extPath);
  check(!!launcher, "launcher written to global storage");
  const launcherSrc = readFileSync(launcher, "utf8");
  check(launcherSrc.includes(JSON.stringify(mcpServerPath(extPath))), "launcher requires the bundled server", launcherSrc);

  const written = writeMcpConfig(ws, launcher);
  check(written === join(ws, ".mcp.json"), "returns the .mcp.json path");
  const cfg = JSON.parse(readFileSync(join(ws, ".mcp.json"), "utf8"));
  check(cfg.mcpServers?.contextpoint?.command === "node", "uses node, not the broken npx");
  const arg = cfg.mcpServers.contextpoint.args[0];
  check(arg === launcher, "points at the stable launcher, not a versioned dir", arg);
  rmSync(ws, { recursive: true, force: true });
  rmSync(storage, { recursive: true, force: true });
}

console.log("\n[mcp-connect] merges, preserving other servers");
{
  const ws = join(tmpdir(), "mcpc2-" + Date.now());
  mkdirSync(ws, { recursive: true });
  writeFileSync(join(ws, ".mcp.json"), JSON.stringify({ mcpServers: { other: { command: "x" } }, somethingElse: 1 }, null, 2));
  writeMcpConfig(ws, "C:/ext/cp");
  const cfg = JSON.parse(readFileSync(join(ws, ".mcp.json"), "utf8"));
  check(cfg.mcpServers.other?.command === "x", "existing 'other' server preserved");
  check(!!cfg.mcpServers.contextpoint, "contextpoint added alongside");
  check(cfg.somethingElse === 1, "unrelated top-level keys preserved");
  rmSync(ws, { recursive: true, force: true });
}

console.log("\n[mcp-connect] refuses to overwrite a corrupt existing .mcp.json");
{
  const ws = join(tmpdir(), "mcpc3-" + Date.now());
  mkdirSync(ws, { recursive: true });
  const corrupt = '{ "mcpServers": { "other": { "command": "x" } ';
  writeFileSync(join(ws, ".mcp.json"), corrupt);
  const written = writeMcpConfig(ws, "C:/ext/cp");
  check(written === null, "returns null (aborts)");
  check(readFileSync(join(ws, ".mcp.json"), "utf8") === corrupt, "corrupt file left untouched");
  rmSync(ws, { recursive: true, force: true });
}

// The server must default root to cwd (so Claude Code needs no root arg).
console.log("\n[mcp-connect] server defaults root to cwd (get_context with no args)");
{
  const ws = join(tmpdir(), "mcpc4-" + Date.now());
  mkdirSync(join(ws, ".contextpoint"), { recursive: true });
  writeFileSync(join(ws, ".contextpoint/state.json"), JSON.stringify({
    version: 1, taskId: "t", taskGoal: "CwdTask", status: "active",
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    constraints: [], nonGoals: [], notes: [], failedAttempts: [], importantFiles: [], checkpoints: [],
  }));

  const child = spawn(process.execPath, [join(REPO, "dist/mcp/index.js")], { cwd: ws, stdio: ["pipe", "pipe", "pipe"] });
  let buf = ""; const pend = new Map();
  child.stdout.on("data", (b) => {
    buf += b.toString(); const lines = buf.split("\n"); buf = lines.pop() ?? "";
    for (const l of lines) { if (!l.trim()) continue; try { const m = JSON.parse(l); const r = pend.get(m.id); if (r) { pend.delete(m.id); r(m); } } catch {} }
  });
  let id = 1;
  const call = (method, params) => new Promise((res, rej) => { const i = id++; pend.set(i, res); child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: i, method, params }) + "\n"); setTimeout(() => { if (pend.has(i)) { pend.delete(i); rej(new Error("timeout")); } }, 5000); });

  await call("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } });
  // NOTE: no root argument passed.
  const res = await call("tools/call", { name: "get_context", arguments: {} });
  const txt = res.result?.content?.[0]?.text ?? "";
  check(txt.includes("CwdTask"), "get_context with no root uses cwd", txt.slice(0, 80));

  child.stdin.end();
  await new Promise((r) => child.on("exit", r));
  rmSync(ws, { recursive: true, force: true });
}

console.log(`\n=== ${pass} passed, ${fail} failed ===`);
process.exit(fail ? 1 : 0);
