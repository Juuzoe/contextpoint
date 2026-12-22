// One-click MCP connect: writes a WORKING .mcp.json (node + bundled server
// path, not the broken `npx contextpoint`), merges with existing servers, and
// the server defaults root to cwd so Claude Code can call tools with no args.

import { createRequire } from "node:module";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import { mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn, execFileSync } from "node:child_process";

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

const warnings = [];
vscodeMock.window.showWarningMessage = async (m) => { warnings.push(m); };

const { writeMcpConfig, writeLauncher, mcpServerPath, repairMcpConfig, connectClaudeCode } = require(join(REPO, "dist/commands/connectMcp.js"));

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

console.log("\n[mcp-connect] Connect lists .mcp.json in .gitignore exactly once");
{
  const base = join(tmpdir(), "mcpc5-" + Date.now());
  const storage = join(base, "storage");
  const connect = async (ws) => connectClaudeCode(ws, "C:/ext/contextpoint", storage);
  const run = async (name, before) => {
    const ws = join(base, name);
    mkdirSync(ws, { recursive: true });
    if (before !== undefined) writeFileSync(join(ws, ".gitignore"), before);
    await connect(ws);
    await connect(ws);
    return readFileSync(join(ws, ".gitignore"), "utf8");
  };

  let out = await run("missing");
  check(out === ".mcp.json\n", "creates .gitignore, no duplicate on reconnect", JSON.stringify(out));
  out = await run("no-newline", "node_modules/\ndist/");
  check(out === "node_modules/\ndist/\n.mcp.json\n", "keeps existing lines", JSON.stringify(out));
  out = await run("crlf", "node_modules/\r\n");
  check(out === "node_modules/\r\n.mcp.json\r\n", "keeps CRLF line endings", JSON.stringify(out));
  for (const [name, before] of [["listed", ".mcp.json  \nx\n"], ["anchored", "/.mcp.json\n"], ["bom", "\uFEFF.mcp.json\r\n"]]) {
    out = await run(name, before);
    check(out === before, `already listed (${name}): unchanged`, JSON.stringify(out));
  }
  out = await run("indented", "  .mcp.json\n");
  check(out === "  .mcp.json\n.mcp.json\n", "an indented line doesn't ignore the file, so it is added", JSON.stringify(out));

  // UTF-8 bytes appended to a UTF-16 file would be unreadable lines.
  const utf16le = Buffer.from("node_modules/\n", "utf16le");
  for (const [name, before] of [
    ["utf16le-bom", Buffer.concat([Buffer.from([0xff, 0xfe]), utf16le])],
    ["utf16le", utf16le],
    ["utf16be-bom", Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(utf16le).swap16()])],
  ]) {
    warnings.length = 0;
    await run(name, before);
    check(warnings.some((w) => w.includes(".gitignore") && w.includes("UTF-8")), `${name}: the user is warned`, warnings.join("\n"));
    const after = readFileSync(join(base, name, ".gitignore"));
    check(after.equals(before), `${name}: every byte is left as it was`, `${before.length} -> ${after.length} bytes`);
  }
  // An append keeps a single-byte encoding intact, and Git can read the line.
  const latin = Buffer.from("caf\u00e9/\n", "latin1");
  await run("latin1", latin);
  const appended = readFileSync(join(base, "latin1", ".gitignore"));
  check(appended.equals(Buffer.concat([latin, Buffer.from(".mcp.json\n")])), "Windows-1252: the line is added and the other bytes are kept", appended.toString("hex"));
  rmSync(base, { recursive: true, force: true });
}

console.log("\n[mcp-connect] repair leaves a Git-tracked .mcp.json alone");
{
  const base = join(tmpdir(), "mcpc6-" + Date.now());
  const launcher = join(base, "storage", "mcp-launcher.js");
  const foreign = JSON.stringify({ mcpServers: { other: { command: "x" }, contextpoint: { command: "node", args: ["/home/teammate/mcp-launcher.js"] } } });
  const make = (name) => {
    const ws = join(base, name);
    mkdirSync(ws, { recursive: true });
    writeFileSync(join(ws, ".mcp.json"), foreign);
    return ws;
  };
  const git = (ws, ...args) => execFileSync("git", args, { cwd: ws, stdio: "pipe" });
  const read = (ws) => readFileSync(join(ws, ".mcp.json"), "utf8");
  const repaired = (ws) => {
    const servers = JSON.parse(read(ws)).mcpServers;
    return servers.contextpoint.args[0] === launcher && servers.other?.command === "x";
  };

  const tracked = make("tracked");
  git(tracked, "init", "-q");
  git(tracked, "add", ".mcp.json");
  await repairMcpConfig(tracked, launcher);
  check(read(tracked) === foreign, "tracked file is not rewritten", read(tracked));

  const sub = make(join("tracked", "packages", "app"));
  git(tracked, "add", "packages/app/.mcp.json");
  await repairMcpConfig(sub, launcher);
  check(read(sub) === foreign, "tracked file in a repo subfolder is not rewritten", read(sub));

  warnings.length = 0;
  await connectClaudeCode(tracked, "C:/ext/contextpoint", join(base, "storage"));
  check(warnings.some((w) => w.includes("git rm --cached .mcp.json")), "Connect says how to stop tracking", warnings.join("\n"));

  const untracked = make("untracked");
  git(untracked, "init", "-q");
  await repairMcpConfig(untracked, launcher);
  check(repaired(untracked), "untracked file is repaired, other servers kept", read(untracked));

  warnings.length = 0;
  await connectClaudeCode(untracked, "C:/ext/contextpoint", join(base, "storage"));
  check(!warnings.some((w) => w.includes("git rm")), "no tracking warning for an untracked file", warnings.join("\n"));

  const plain = make("plain");
  await repairMcpConfig(plain, launcher);
  check(repaired(plain), "file outside a repo is repaired", read(plain));

  const broken = make("broken");
  writeFileSync(join(broken, ".git"), "gitdir: does-not-exist\n");
  await repairMcpConfig(broken, launcher);
  check(read(broken) === foreign, "left alone when Git can't tell whether it is tracked", read(broken));
  rmSync(base, { recursive: true, force: true });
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
