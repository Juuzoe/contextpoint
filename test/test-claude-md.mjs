// CLAUDE.md belongs to the user: only a missing file may be created, any other
// read error leaves it alone and is reported, and a symlink stays a symlink.
import { createRequire } from "node:module";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, readdirSync, existsSync, lstatSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync, spawn } from "node:child_process";

const require = createRequire(import.meta.url);
const REPO = fileURLToPath(new URL("..", import.meta.url));
const fs = require("node:fs"); // the instance the compiled code reads through

const warnings = [];
const infos = [];
const vscodeMock = {
  window: {
    showInformationMessage: async (m) => { infos.push(m); },
    showWarningMessage: async (m) => { warnings.push(m); },
    showErrorMessage: async () => {},
    showInputBox: async () => undefined,
  },
};
const orig = Module._resolveFilename;
Module._resolveFilename = function (r, ...x) { return r === "vscode" ? "vscode-mock" : orig.call(this, r, ...x); };
require.cache["vscode-mock"] = { id: "vscode-mock", filename: "vscode-mock", loaded: true, exports: vscodeMock };

const { writeClaudeMd, writeClaudeMdUnlessTracked } = require("../dist/core/claudeMd.js");
const { initState, loadState } = require("../dist/core/state/store.js");
const { addNote } = require("../dist/commands/addNote.js");

let bad = 0;
const ok = (c, m, e) => { console.log(`${c ? "✓" : "✗"} ${m}${!c && e ? `\n  -> ${e}` : ""}`); if (!c) bad++; };
const temp = () => mkdtempSync(join(tmpdir(), "claude-md-"));
const drop = (dir) => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* temp dir */ } };
const git = { branch: "main", commit: "abc1234", changedFiles: [], diffStat: "" };
const BEGIN = "<!-- contextpoint:begin -->";
const MINE = "# My own rules\n\nNever use tabs.\n";

// Make fs calls on one path fail or answer differently, then put them back.
async function withFs(overrides, fn) {
  const real = {};
  for (const [name, make] of Object.entries(overrides)) {
    real[name] = fs[name];
    fs[name] = make(real[name]);
  }
  try { return await fn(); } finally { Object.assign(fs, real); }
}
const unreadable = (file, code) => ({
  readFileSync: (real) => (p, ...a) => {
    if (p === file) throw Object.assign(new Error(`${code}: cannot read, open '${file}'`), { code });
    return real(p, ...a);
  },
});

// ---- read errors
for (const code of ["EACCES", "EPERM", "EBUSY", "EIO"]) {
  const ws = temp();
  const md = join(ws, "CLAUDE.md");
  const state = initState(ws, "Task");
  writeFileSync(md, MINE);
  const problems = [];
  await withFs(unreadable(md, code), () => writeClaudeMd(ws, state, git, (m) => problems.push(m)));
  ok(readFileSync(md, "utf8") === MINE, `${code}: the user's text is untouched`, readFileSync(md, "utf8").slice(0, 80));
  ok(problems.length === 1 && problems[0].includes("CLAUDE.md") && problems[0].includes(code), `${code}: the problem is reported once`, JSON.stringify(problems));
  ok(readdirSync(ws).sort().join() === ".contextpoint,CLAUDE.md", `${code}: no stray files`, readdirSync(ws).join());
  drop(ws);
}

{
  const ws = temp();
  const md = join(ws, "CLAUDE.md");
  const problems = [];
  writeClaudeMd(ws, initState(ws, "Task"), git, (m) => problems.push(m));
  ok(existsSync(md) && readFileSync(md, "utf8").startsWith(BEGIN), "a missing file is still created");
  writeFileSync(md, MINE);
  writeClaudeMd(ws, loadState(ws), git, (m) => problems.push(m));
  ok(readFileSync(md, "utf8").startsWith(MINE), "a readable file keeps the user's text above the block");
  ok(problems.length === 0, "nothing is reported when the write works", JSON.stringify(problems));

  // A command run in VS Code: the note is saved and the user sees a warning.
  writeFileSync(md, MINE);
  await withFs(unreadable(md, "EACCES"), () => addNote(ws, "remember this"));
  ok(readFileSync(md, "utf8") === MINE, "Add Note leaves an unreadable CLAUDE.md untouched");
  ok(warnings.length === 1 && warnings[0].includes("CLAUDE.md"), "Add Note warns the user", JSON.stringify(warnings));
  ok(loadState(ws).notes.join() === "remember this" && infos.includes("Note added"), "the note itself is still saved");
  drop(ws);
}

// ---- encodings. The file is rewritten as UTF-8, so bytes that aren't UTF-8
// would be damaged. UTF-16 without a byte order mark is told by its NUL bytes.
const utf16le = Buffer.from(MINE, "utf16le");
for (const [name, bytes] of [
  ["UTF-16 LE with a BOM", Buffer.concat([Buffer.from([0xff, 0xfe]), utf16le])],
  ["UTF-16 LE without a BOM", utf16le],
  ["UTF-16 BE with a BOM", Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(utf16le).swap16()])],
  ["UTF-16 BE without a BOM", Buffer.from(utf16le).swap16()],
  ["Windows-1252", Buffer.from("# Café rules\n\nNever use tabs.\n", "latin1")],
]) {
  const ws = temp();
  const md = join(ws, "CLAUDE.md");
  writeFileSync(md, bytes);
  const problems = [];
  const wrote = writeClaudeMd(ws, initState(ws, "Task"), git, (m) => problems.push(m));
  const after = readFileSync(md);
  ok(after.equals(bytes), `${name}: every byte is left as it was`, `${bytes.length} bytes became ${after.length}: ${after.subarray(0, 24).toString("hex")}`);
  ok(!wrote && problems.length === 1 && problems[0].includes("CLAUDE.md") && problems[0].includes("UTF-8"), `${name}: the problem is reported once`, JSON.stringify(problems));
  ok(readdirSync(ws).sort().join() === ".contextpoint,CLAUDE.md", `${name}: no stray files`, readdirSync(ws).join());
  drop(ws);
}

{
  const ws = temp();
  const md = join(ws, "CLAUDE.md");
  const mine = "\uFEFF# Мої правила — café ✓\n";
  writeFileSync(md, mine);
  const problems = [];
  writeClaudeMd(ws, initState(ws, "Task"), git, (m) => problems.push(m));
  const after = readFileSync(md, "utf8");
  ok(after.startsWith(mine) && after.includes(BEGIN) && problems.length === 0, "UTF-8 with a BOM is updated and keeps the BOM and text", JSON.stringify(after.slice(0, 60)));
  drop(ws);
}

// ---- symlinks. Windows only lets some accounts create them; there the link
// is simulated by answering the calls that would look at it.
async function withLink(target, link, fn) {
  try {
    symlinkSync(target, link, "file");
    return await fn(() => lstatSync(link).isSymbolicLink());
  } catch (e) {
    if (e.code !== "EPERM" || process.platform !== "win32") throw e;
  }
  console.log("  (no permission to create symlinks here: simulating one)");
  const follow = (real) => (p, ...a) => real(p === link ? target : p, ...a);
  let replaced = false;
  return withFs({
    lstatSync: (real) => (p, ...a) => (p === link && !replaced ? { isSymbolicLink: () => true } : real(p, ...a)),
    realpathSync: follow,
    readFileSync: follow,
    renameSync: (real) => (from, to) => { if (to === link) replaced = true; real(from, to); },
  }, () => fn(() => !replaced));
}

{
  const ws = temp();
  const shared = temp();
  const md = join(ws, "CLAUDE.md");
  const target = join(fs.realpathSync(shared), "AGENTS.md");
  writeFileSync(target, MINE);
  const state = initState(ws, "Linked task");
  await withLink(target, md, async (stillLink) => {
    const problems = [];
    writeClaudeMd(ws, state, git, (m) => problems.push(m));
    ok(stillLink(), "a symlinked CLAUDE.md stays a symlink");
    const text = fs.readFileSync(target, "utf8");
    ok(text.startsWith(MINE) && text.includes("Linked task"), "the block is written to the file it links to", text.slice(0, 80));
    ok(readdirSync(shared).join() === "AGENTS.md" && problems.length === 0, "no stray files or warnings", readdirSync(shared).join() + JSON.stringify(problems));
  });
  drop(ws);
  drop(shared);
}

{
  // The link's target is gone: creating a file in its place would lose the link.
  const ws = temp();
  const md = join(ws, "CLAUDE.md");
  const target = join(ws, "missing", "AGENTS.md");
  const state = initState(ws, "Task");
  await withLink(target, md, async (stillLink) => {
    const problems = [];
    writeClaudeMd(ws, state, git, (m) => problems.push(m));
    ok(stillLink(), "a broken symlink stays a symlink");
    ok(problems.length === 1, "a broken symlink is reported", JSON.stringify(problems));
  });
  drop(ws);
}

{
  // CLAUDE.md is untracked but links to a committed file: automatic writes
  // must leave that file alone, as they do a committed CLAUDE.md.
  const ws = fs.realpathSync.native(temp());
  const run = (...args) => execFileSync("git", args, { cwd: ws, stdio: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@t" } });
  const target = join(ws, "AGENTS.md");
  writeFileSync(target, MINE);
  run("init", "-q");
  run("add", "AGENTS.md");
  run("commit", "-q", "-m", "seed");
  const state = initState(ws, "Task");
  await withLink(target, join(ws, "CLAUDE.md"), async (stillLink) => {
    const wrote = await writeClaudeMdUnlessTracked(ws, state, git, () => {});
    ok(!wrote && stillLink() && fs.readFileSync(target, "utf8") === MINE, "automatic writes skip a link to a committed file");
  });
  drop(ws);
}

// ---- MCP: the tool succeeds and its reply carries the warning. A folder named
// CLAUDE.md is a read error on every system.
{
  const ws = temp();
  initState(ws, "Task");
  mkdirSync(join(ws, "CLAUDE.md"));
  const child = spawn(process.execPath, [join(REPO, "dist/mcp/index.js")], { cwd: ws, stdio: ["pipe", "pipe", "ignore"] });
  const waiting = new Map();
  let buf = "";
  child.stdout.on("data", (d) => {
    buf += d;
    const lines = buf.split("\n");
    buf = lines.pop();
    for (const l of lines) { const m = JSON.parse(l); waiting.get(m.id)?.(m); }
  });
  let id = 0;
  const call = (method, params) => new Promise((resolve, reject) => {
    const n = ++id;
    const timer = setTimeout(() => reject(new Error(`${method} timed out`)), 8000);
    waiting.set(n, (m) => { clearTimeout(timer); resolve(m.result); });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n");
  });
  await call("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  const writes = [
    ["add_note", { note: "from the server" }],
    ["add_important_file", { file: "src/a.ts" }],
    ["remove_item", { kind: "important_file", match: "src/a.ts" }],
    ["save_checkpoint", { summary: "half way" }],
    ["set_task_status", { status: "paused" }],
    ["complete_task", { summary: "done" }],
    ["start_task", { goal: "Next" }],
  ];
  for (const [name, args] of writes) {
    const r = await call("tools/call", { name, arguments: args });
    const said = r.content.map((c) => c.text).join("\n");
    ok(!r.isError && said.includes("couldn't update CLAUDE.md"), `${name}: works and reports the CLAUDE.md problem`, said);
  }
  const quiet = await call("tools/call", { name: "get_state", arguments: {} });
  ok(quiet.content.length === 1, "a tool that doesn't write CLAUDE.md carries no warning");
  child.kill();
  await new Promise((r) => child.once("exit", r));
  drop(ws);
}

process.exit(bad ? 1 : 0);
