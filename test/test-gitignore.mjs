// Starting a task by hand offers to gitignore .contextpoint. MCP only says so.

import { createRequire } from "node:module";
import Module from "node:module";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const REPO = fileURLToPath(new URL("..", import.meta.url));

// Keep the machine's own Git ignore rules out of the results.
const SANDBOX = mkdtempSync(join(tmpdir(), "cp-ignore-"));
writeFileSync(join(SANDBOX, "gitconfig"), "");
process.env.GIT_CONFIG_GLOBAL = join(SANDBOX, "gitconfig");
process.env.GIT_CONFIG_NOSYSTEM = "1";
process.env.XDG_CONFIG_HOME = SANDBOX;

const obs = { offers: [], warnings: [], answer: undefined };
const vscodeMock = {
  window: {
    showInformationMessage: async (m, ...buttons) => {
      if (!buttons.length) return undefined;
      obs.offers.push(m);
      return obs.answer;
    },
    showWarningMessage: async (m) => { obs.warnings.push(m); return "Replace"; },
    showErrorMessage: () => {},
    showInputBox: async () => "Typed goal",
  },
};
const orig = Module._resolveFilename;
Module._resolveFilename = function (r, p, ...x) { if (r === "vscode") return "vscode-mock"; return orig.call(this, r, p, ...x); };
require.cache["vscode-mock"] = { id: "vscode-mock", filename: "vscode-mock", loaded: true, exports: vscodeMock };

const { startTask } = require(join(REPO, "dist/commands/startTask.js"));
const { createServer } = require(join(REPO, "dist/mcp/server.js"));
const { loadState } = require(join(REPO, "dist/core/state/store.js"));
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = require("@modelcontextprotocol/sdk/inMemory.js");

let passed = 0, failed = 0;
const check = (c, m) => c ? (console.log("  ✓ " + m), passed++) : (console.error("  ✗ " + m), failed++);

let n = 0;
function folder(gitignore, { git = true } = {}) {
  const ws = join(SANDBOX, "ws" + n++);
  mkdirSync(ws);
  if (git) execSync("git init", { cwd: ws, stdio: "ignore" });
  if (gitignore !== undefined) writeFileSync(join(ws, ".gitignore"), gitignore);
  return ws;
}
const ignoreFile = (ws) => existsSync(join(ws, ".gitignore")) ? readFileSync(join(ws, ".gitignore"), "utf8") : undefined;
const start = async (ws, answer) => {
  obs.offers = [];
  obs.answer = answer;
  await startTask(ws);
  await new Promise((r) => setImmediate(r));
};

console.log("\n[gitignore] panel / command start");
{
  const ws = folder("node_modules/\ndist");
  await start(ws, "Add to .gitignore");
  check(obs.offers.length === 1, "offers when .contextpoint is not ignored");
  check(ignoreFile(ws) === "node_modules/\ndist\n.contextpoint/\n", "accepting appends the rule and keeps existing lines");

  await start(ws, "Add to .gitignore");
  check(obs.offers.length === 0, "no offer once ignored");
  check(ignoreFile(ws) === "node_modules/\ndist\n.contextpoint/\n", "rule is listed once");
}
for (const answer of ["Not now", undefined]) {
  const ws = folder("dist\n");
  await start(ws, answer);
  check(obs.offers.length === 1 && ignoreFile(ws) === "dist\n", `declining (${answer}) leaves .gitignore unchanged`);
  check(loadState(ws)?.taskGoal === "Typed goal", `task still starts after declining (${answer})`);
}
for (const rule of [".contextpoint", "/.contextpoint/", ".context*", "**/.contextpoint/"]) {
  const ws = folder(rule + "\n");
  await start(ws);
  check(obs.offers.length === 0, `no offer when ignored by ${rule}`);
}
{
  const ws = folder();
  writeFileSync(join(ws, ".git/info/exclude"), ".contextpoint/\n");
  await start(ws);
  check(obs.offers.length === 0, "no offer when ignored by .git/info/exclude");

  const plain = folder(undefined, { git: false });
  await start(plain);
  check(obs.offers.length === 0, "no offer outside a Git repo");
}

// The file is rewritten as UTF-8, so any other encoding would be damaged.
console.log("\n[gitignore] encodings");
const utf16le = Buffer.from("node_modules/\ndist/\n", "utf16le");
for (const [name, bytes] of [
  ["UTF-16 LE with a BOM", Buffer.concat([Buffer.from([0xff, 0xfe]), utf16le])],
  ["UTF-16 LE without a BOM", utf16le],
  ["UTF-16 BE with a BOM", Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(utf16le).swap16()])],
  ["Windows-1252", Buffer.from("caf\u00e9/\n", "latin1")],
]) {
  const ws = folder(bytes);
  obs.warnings = [];
  await start(ws, "Add to .gitignore");
  const after = readFileSync(join(ws, ".gitignore"));
  check(after.equals(bytes), `${name}: every byte is left as it was (${bytes.length} -> ${after.length} bytes)`);
  check(obs.warnings.length === 1 && obs.warnings[0].includes(".gitignore") && obs.warnings[0].includes("UTF-8"), `${name}: the user is warned once`);
}
{
  const ws = folder("\uFEFFcaf\u00e9/\n");
  obs.warnings = [];
  await start(ws, "Add to .gitignore");
  check(ignoreFile(ws) === "\uFEFFcaf\u00e9/\n.contextpoint/\n" && obs.warnings.length === 0, "UTF-8 with a BOM is updated and keeps the BOM and text");
}

console.log("\n[gitignore] MCP start_task");
{
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "1" });
  await createServer().connect(serverSide);
  await client.connect(clientSide);
  const startViaMcp = async (root) =>
    (await client.callTool({ name: "start_task", arguments: { root, goal: "Via MCP" } })).content[0].text;

  const ws = folder("dist\n");
  check((await startViaMcp(ws)).includes("does not ignore .contextpoint"), "reply says the folder is not ignored");
  check(ignoreFile(ws) === "dist\n", ".gitignore is left alone");

  check(!(await startViaMcp(folder(".contextpoint/\n"))).includes("does not ignore"), "no note when ignored");
  await client.close();
}

rmSync(SANDBOX, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
