// Browsing and restoring archived tasks: the shared core logic, the VS Code
// command, the sidebar list and the MCP tools.

import { createRequire } from "node:module";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import { mkdirSync, writeFileSync, rmSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";

const require = createRequire(import.meta.url);
const REPO = fileURLToPath(new URL("..", import.meta.url));

const obs = { info: [], err: [], pick: null, pickItems: null };
const vscodeMock = {
  workspace: { workspaceFolders: undefined, createFileSystemWatcher: () => ({ onDidChange() {}, onDidCreate() {}, dispose() {} }), textDocuments: [], asRelativePath: (u) => u, getConfiguration: () => ({ get: (_k, d) => d }) },
  RelativePattern: class {},
  Uri: { parse: (s) => ({ toString: () => s, fsPath: s }), from: () => ({ toString: () => "" }), file: (s) => ({ fsPath: s }) },
  commands: { registerCommand: () => ({ dispose() {} }), executeCommand: async () => {} },
  window: {
    createOutputChannel: () => ({ clear() {}, appendLine() {}, show() {} }),
    showInformationMessage: async (m) => { obs.info.push(m); return undefined; },
    showWarningMessage: async () => undefined,
    showErrorMessage: (m) => { obs.err.push(m); },
    showInputBox: async () => undefined,
    showQuickPick: async (items) => { obs.pickItems = items; return obs.pick ? obs.pick(items) : undefined; },
    setStatusBarMessage() {},
    registerWebviewViewProvider: () => ({ dispose() {} }),
  },
  env: { clipboard: { writeText: async () => {} }, openExternal: async () => true },
};
const orig = Module._resolveFilename;
Module._resolveFilename = function (r, p, ...x) { if (r === "vscode") return "vscode-mock"; return orig.call(this, r, p, ...x); };
require.cache["vscode-mock"] = { id: "vscode-mock", filename: "vscode-mock", loaded: true, exports: vscodeMock };

let pass = 0, fail = 0;
const ok = (m) => { console.log("  ✓ " + m); pass++; };
const bad = (m, e) => { console.error("  ✗ " + m + (e ? "\n      -> " + e : "")); fail++; };
const check = (c, m, e) => c ? ok(m) : bad(m, e);

const store = require(join(REPO, "dist/core/state/store.js"));
const archive = require(join(REPO, "dist/core/state/archive.js"));
const { browseArchive, EMPTY_ARCHIVE_MESSAGE } = require(join(REPO, "dist/commands/browseArchive.js"));
const { ContextpointSidebarProvider } = require(join(REPO, "dist/views/SidebarProvider.js"));

const mkWs = () => {
  const ws = join(tmpdir(), "archive-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7));
  mkdirSync(join(ws, ".contextpoint"), { recursive: true });
  return ws;
};
const statePath = (ws) => join(ws, ".contextpoint/state.json");
const archiveDir = (ws) => join(ws, ".contextpoint/archive");
const stateJson = (over = {}) => JSON.stringify({
  version: 1, taskId: "t", taskGoal: "Task", status: "active",
  createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
  constraints: [], nonGoals: [], notes: [], failedAttempts: [], importantFiles: [], checkpoints: [],
  ...over,
}, null, 2);
const writeArchive = (ws, id, raw) => {
  mkdirSync(archiveDir(ws), { recursive: true });
  writeFileSync(join(archiveDir(ws), id + ".json"), raw);
};
const cleanup = (ws) => { try { rmSync(ws, { recursive: true, force: true }); } catch { /* temp */ } };

// ---------------- core: listing ----------------
console.log("\n[core] listArchivedTasks");
{
  const ws = mkWs();
  check(Array.isArray(archive.listArchivedTasks(ws)) && archive.listArchivedTasks(ws).length === 0,
    "no archive folder -> empty list");
  writeFileSync(archiveDir(ws), "a file, not a folder");
  check(archive.listArchivedTasks(ws).length === 0, "archive path that is a file -> empty list");
  rmSync(archiveDir(ws));

  writeArchive(ws, "task_a-1767225600000", stateJson({
    taskId: "task_a", taskGoal: "Older task", status: "paused", branch: "feat/a",
    constraints: ["Keep API"], notes: ["n1", "n2"],
    checkpoints: [{ id: "cp1", createdAt: "2026-01-01T00:00:00.000Z", changedFiles: [], summary: "half way" }],
  }));
  writeArchive(ws, "task_b-1767312000000", stateJson({ taskId: "task_b", taskGoal: "Newer task", status: "done" }));
  writeArchive(ws, "task_c-1767398400000", "{ broken json");
  writeFileSync(join(archiveDir(ws), "notes.txt"), "ignore me");

  const list = archive.listArchivedTasks(ws);
  check(list.length === 2, "lists readable archives only (corrupt and non-JSON skipped)", JSON.stringify(list.map((t) => t.id)));
  check(list[0]?.id === "task_b-1767312000000" && list[1]?.id === "task_a-1767225600000", "newest first");
  const a = list[1] ?? {};
  check(a.taskGoal === "Older task" && a.status === "paused" && a.branch === "feat/a",
    "goal, status and branch reported");
  check(a.constraints === 1 && a.notes === 2 && a.checkpoints === 1 && a.lastCheckpoint === "half way",
    "item counts and last snapshot reported");
  check(a.archivedAt === new Date(1767225600000).toISOString(), "archive time read from the file name");
  const line = archive.describeArchivedTask(a);
  check(line.includes("Older task") && line.includes("paused") && line.includes("1 constraint,") && line.includes("feat/a"),
    "describeArchivedTask gives a distinguishing one-liner", line);
  cleanup(ws);
}

// ---------------- core: restoring ----------------
console.log("\n[core] restoreArchivedTask");
{
  // Restore over a current task: current is archived first, nothing lost.
  const ws = mkWs();
  const current = stateJson({ taskId: "task_now", taskGoal: "Current work", constraints: ["Current rule"] });
  writeFileSync(statePath(ws), current);
  writeArchive(ws, "task_old-1767225600000", stateJson({
    taskId: "task_old", taskGoal: "Old work", status: "paused",
    constraints: ["Old rule"], failedAttempts: ["tried X"], importantFiles: ["src/a.ts"],
    checkpoints: [{ id: "cp1", createdAt: "2026-01-01T00:00:00.000Z", changedFiles: [], summary: "old snap" }],
  }));

  const r = archive.restoreArchivedTask(ws, "task_old-1767225600000");
  check(r.ok === true, "restore succeeds", JSON.stringify(r));
  const now = store.loadState(ws);
  check(now?.taskId === "task_old" && now.taskGoal === "Old work" && now.status === "paused",
    "archived task is now the current task");
  check(now?.constraints[0] === "Old rule" && now.failedAttempts[0] === "tried X" &&
    now.importantFiles[0] === "src/a.ts" && now.checkpoints[0]?.summary === "old snap",
    "its constraints, failed attempts, key files and snapshots came back");
  check(!existsSync(join(archiveDir(ws), "task_old-1767225600000.json")), "restored archive file removed from the archive");
  check(r.ok && r.previous.kind === "archived", "previous task reported as archived");
  const files = readdirSync(archiveDir(ws));
  check(files.length === 1 && readFileSync(join(archiveDir(ws), files[0]), "utf8") === current,
    "previous current task archived byte for byte");
  const listed = archive.listArchivedTasks(ws);
  check(listed.length === 1 && listed[0].taskGoal === "Current work", "previous task now listed and restorable");

  // ...and back again.
  const back = archive.restoreArchivedTask(ws, listed[0].id);
  check(back.ok && store.loadState(ws)?.taskGoal === "Current work" &&
    store.loadState(ws)?.constraints[0] === "Current rule", "round trip restores the other task");
  check(archive.listArchivedTasks(ws).map((t) => t.taskGoal).join() === "Old work", "round trip keeps both tasks");
  cleanup(ws);
}
{
  // Restore with no current task.
  const ws = mkWs();
  writeArchive(ws, "task_x-1767225600000", stateJson({ taskId: "task_x", taskGoal: "Lonely" }));
  const r = archive.restoreArchivedTask(ws, "task_x-1767225600000.json");
  check(r.ok && r.previous.kind === "none" && store.loadState(ws)?.taskGoal === "Lonely",
    "restore with no current task (ID with .json suffix accepted)");
  cleanup(ws);
}

console.log("\n[core] restore failures leave the current task unchanged");
{
  const ws = mkWs();
  const current = stateJson({ taskId: "task_now", taskGoal: "Keep me" });
  writeFileSync(statePath(ws), current);
  writeArchive(ws, "task_bad-1767225600000", "{ not json ]]");
  writeArchive(ws, "task_arr-1767225600001", "42");
  writeArchive(ws, "task_empty-1767225600002", "{}");
  writeArchive(ws, "task_list-1767225600003", "[]");
  writeArchive(ws, "task_other-1767225600004", JSON.stringify({ notes: ["n"] }));
  check(archive.listArchivedTasks(ws).length === 0, "{}, [] and objects without a task are not listed");

  for (const [id, label] of [
    ["task_empty-1767225600002", "empty object archive"],
    ["task_list-1767225600003", "array archive"],
    ["task_other-1767225600004", "object without taskId or taskGoal"],
    ["task_missing-1", "unknown ID"],
    ["", "empty ID"],
    ["../state", "path outside the archive"],
    ["..\\..\\x", "backslash path"],
    ["task_bad-1767225600000", "corrupt archive file"],
    ["task_arr-1767225600001", "archive that is not a JSON object"],
  ]) {
    const r = archive.restoreArchivedTask(ws, id);
    check(r.ok === false && typeof r.error === "string" && r.error.length > 0, `${label} -> error`, JSON.stringify(r));
    check(readFileSync(statePath(ws), "utf8") === current, `${label} -> state.json unchanged`);
  }
  check(readdirSync(archiveDir(ws)).length === 5, "no archive written or removed by failed restores");
  check(existsSync(join(archiveDir(ws), "task_empty-1767225600002.json")) &&
    existsSync(join(archiveDir(ws), "task_list-1767225600003.json")), "rejected {} and [] archive files kept");
  check(existsSync(join(archiveDir(ws), "task_bad-1767225600000.json")), "corrupt archive file kept");

  // Archive folder entry that is a directory.
  mkdirSync(join(archiveDir(ws), "task_dir-1.json"));
  const rd = archive.restoreArchivedTask(ws, "task_dir-1");
  check(!rd.ok && readFileSync(statePath(ws), "utf8") === current, "directory in place of an archive file -> error, unchanged");
  cleanup(ws);
}
{
  // Archiving the current (damaged) state fails -> error, nothing changes.
  const ws = mkWs();
  const damaged = "{ damaged";
  writeFileSync(statePath(ws), damaged);
  writeArchive(ws, "task_ok-1767225600000", stateJson({ taskGoal: "Wanted" }));
  const realNow = Date.now;
  const fixed = realNow();
  Date.now = () => fixed;
  mkdirSync(statePath(ws) + ".corrupt-" + fixed);   // occupies the backup name
  let r;
  try { r = archive.restoreArchivedTask(ws, "task_ok-1767225600000"); } finally { Date.now = realNow; }
  check(r.ok === false, "failure to archive the current state -> error");
  check(readFileSync(statePath(ws), "utf8") === damaged, "current file unchanged when its backup fails");
  check(existsSync(join(archiveDir(ws), "task_ok-1767225600000.json")), "archive kept when restore fails");
  cleanup(ws);
}
{
  // A damaged current state.json is backed up, then the archive restored.
  const ws = mkWs();
  writeFileSync(statePath(ws), "{ damaged");
  writeArchive(ws, "task_ok-1767225600000", stateJson({ taskGoal: "Wanted" }));
  const r = archive.restoreArchivedTask(ws, "task_ok-1767225600000");
  check(r.ok && r.previous.kind === "backedUp" && store.loadState(ws)?.taskGoal === "Wanted",
    "damaged current state backed up, archive restored");
  const backups = readdirSync(join(ws, ".contextpoint")).filter((f) => f.startsWith("state.json.corrupt-"));
  check(backups.length === 1 && readFileSync(join(ws, ".contextpoint", backups[0]), "utf8") === "{ damaged",
    "backup holds the damaged bytes");
  cleanup(ws);
}

// ---------------- command ----------------
console.log("\n[command] contextpoint.browseArchive");
{
  const pkg = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8"));
  const cmd = pkg.contributes.commands.find((c) => c.command === "contextpoint.browseArchive");
  check(!!cmd && /archived tasks/i.test(cmd.title), "package.json contributes the browse command", JSON.stringify(cmd));
  const ext = readFileSync(join(REPO, "src/extension.ts"), "utf8");
  check(/registerCommand\("contextpoint\.browseArchive"/.test(ext), "extension registers the command");

  const ws = mkWs();
  obs.info = []; obs.err = []; obs.pickItems = null; obs.pick = null;
  await browseArchive(ws);
  check(obs.info.includes(EMPTY_ARCHIVE_MESSAGE) && obs.pickItems === null, "empty archive shows a clear message and no picker");

  const current = stateJson({ taskId: "task_now", taskGoal: "Now" });
  writeFileSync(statePath(ws), current);
  writeArchive(ws, "task_one-1767225600000", stateJson({ taskId: "task_one", taskGoal: "Same name", status: "paused", constraints: ["c1"] }));
  writeArchive(ws, "task_two-1767312000000", stateJson({ taskId: "task_two", taskGoal: "Same name", status: "done", branch: "main" }));

  // Cancelled picker changes nothing.
  obs.pick = () => undefined;
  await browseArchive(ws);
  const items = obs.pickItems ?? [];
  check(items.length === 2, "picker lists every archived task");
  check(items.every((i) => i.label === "Same name") && items[0].description !== items[1].description &&
    items[0].detail !== items[1].detail, "tasks with the same goal are told apart by status, time and details",
    JSON.stringify(items));
  check(items[0].description.includes("done") && items[1].description.includes("paused") &&
    items[0].detail.includes("branch main") && items[1].detail.includes("1 constraints"),
    "description shows status and archive time, detail shows branch and counts");
  check(readFileSync(statePath(ws), "utf8") === current, "cancelling the picker changes nothing");

  // Pick one -> restored.
  obs.info = [];
  obs.pick = (list) => list.find((i) => i.id === "task_one-1767225600000");
  await browseArchive(ws);
  check(store.loadState(ws)?.taskId === "task_one" && store.loadState(ws)?.constraints[0] === "c1", "picked task restored");
  check(obs.info.some((m) => m.includes("Same name") && m.includes("archived")), "restore reports where the old task went", JSON.stringify(obs.info));
  check(archive.listArchivedTasks(ws).some((t) => t.taskGoal === "Now"), "previous current task is in the archive");
  check(existsSync(join(ws, "CLAUDE.md")) && readFileSync(join(ws, "CLAUDE.md"), "utf8").includes("Same name"),
    "CLAUDE.md describes the restored task");

  // Unknown ID passed directly (as the panel does) -> error, unchanged.
  const before = readFileSync(statePath(ws), "utf8");
  obs.err = [];
  await browseArchive(ws, "task_nope-1");
  check(obs.err.length === 1 && readFileSync(statePath(ws), "utf8") === before, "unknown ID -> error message, current task unchanged");
  cleanup(ws);
}

// ---------------- sidebar ----------------
console.log("\n[sidebar] archived tasks list");
{
  const ws = mkWs();
  writeFileSync(statePath(ws), stateJson({ taskGoal: "Live task" }));
  const render = (open) => {
    const p = new ContextpointSidebarProvider(ws, vscodeMock.Uri.parse(REPO));
    p.showArchive = open;
    return p["getHtml"]({ cspSource: "self" });
  };
  let html = render(false);
  check(html.includes('data-cmd="toggleArchive"') && !html.includes("archived tasks</span>"),
    "closed: toggle button shown, list not rendered");
  html = render(true);
  check(html.includes("archived tasks</span>") && html.includes(EMPTY_ARCHIVE_MESSAGE.replace(/\./g, ".")),
    "open with an empty archive: clear message");

  writeArchive(ws, "task_p-1767225600000", stateJson({ taskGoal: "Panel <task>", status: "paused", constraints: ["x"] }));
  html = render(true);
  check(html.includes('data-restore="task_p-1767225600000"'), "each archived task has a restore button with its ID");
  check(html.includes("Panel &lt;task&gt;") && html.includes("paused") && html.includes("1 constraints"),
    "goal is escaped and status and counts are shown");

  const src = readFileSync(join(REPO, "src/views/SidebarProvider.ts"), "utf8");
  check(/case "toggleArchive":/.test(src) && /case "restoreArchived":[\s\S]{0,200}contextpoint\.browseArchive/.test(src),
    "panel messages route to the shared restore command");
  check(/postMessage\(\{ command: 'restoreArchived', value: btn\.getAttribute\('data-restore'\) \}\)/.test(src),
    "restore buttons post the archive ID");
  cleanup(ws);
}

// ---------------- MCP ----------------
console.log("\n[mcp] list_archived_tasks / restore_archived_task");
{
  const ws = mkWs();
  const child = spawn(process.execPath, [join(REPO, "dist/mcp/index.js")], { cwd: ws, stdio: ["pipe", "pipe", "pipe"] });
  let buf = ""; const pend = new Map();
  child.stdout.on("data", (b) => {
    buf += b.toString(); const lines = buf.split("\n"); buf = lines.pop() ?? "";
    for (const l of lines) { if (!l.trim()) continue; try { const m = JSON.parse(l); const r = pend.get(m.id); if (r) { pend.delete(m.id); r(m); } } catch {} }
  });
  let id = 1;
  const call = (method, params) => new Promise((res, rej) => { const i = id++; pend.set(i, res); child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: i, method, params }) + "\n"); setTimeout(() => { if (pend.has(i)) { pend.delete(i); rej(new Error("timeout")); } }, 8000); });
  const tool = (name, args = {}) => call("tools/call", { name, arguments: { root: ws, ...args } }).then((m) => m.result);
  const textOf = (r) => (r?.content ?? []).map((c) => c.text).join("\n");

  try {
    await call("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    const names = (await call("tools/list", {})).result.tools.map((t) => t.name);
    check(names.includes("list_archived_tasks") && names.includes("restore_archived_task"), "both tools exposed");

    const empty = await tool("list_archived_tasks");
    check(!empty.isError && textOf(empty).includes("No archived tasks"), "empty archive -> clear message");

    await tool("start_task", { goal: "First goal" });
    await tool("add_constraint", { constraint: "First rule" });
    await tool("start_task", { goal: "Second goal" });
    const listed = await tool("list_archived_tasks");
    const m = /- (task_[A-Za-z0-9_-]+): "First goal" \(active\)/.exec(textOf(listed));
    check(!!m && textOf(listed).includes("1 constraint"), "list shows ID, goal, status and counts", textOf(listed));

    const before = readFileSync(statePath(ws), "utf8");
    const unknown = await tool("restore_archived_task", { archive_id: "task_nope-1" });
    check(unknown.isError === true && readFileSync(statePath(ws), "utf8") === before, "unknown ID -> isError, state unchanged");
    const missing = await tool("restore_archived_task", {});
    check(missing.isError === true, "missing ID -> isError");
    writeArchive(ws, "task_bad-1", "{ broken");
    const corrupt = await tool("restore_archived_task", { archive_id: "task_bad-1" });
    check(corrupt.isError === true && readFileSync(statePath(ws), "utf8") === before, "corrupt archive -> isError, state unchanged");
    writeArchive(ws, "task_empty-1", "{}");
    const emptyObj = await tool("restore_archived_task", { archive_id: "task_empty-1" });
    check(emptyObj.isError === true && readFileSync(statePath(ws), "utf8") === before &&
      existsSync(join(archiveDir(ws), "task_empty-1.json")), "{} archive -> isError, state unchanged, file kept");

    if (m) {
      const r = await tool("restore_archived_task", { archive_id: m[1] });
      check(!r.isError && textOf(r).includes("First goal") && textOf(r).includes("Second goal"),
        "restore reports the restored task and where the current one went", textOf(r));
      const st = JSON.parse(textOf(await tool("get_state")));
      check(st.taskGoal === "First goal" && st.constraints.includes("First rule"), "restored task is current with its data");
      const after = textOf(await tool("list_archived_tasks"));
      check(after.includes("Second goal") && !after.includes("First goal"), "previous task archived, restored one no longer listed");
    }
  } catch (e) {
    bad("MCP session", e.message);
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 300));
    cleanup(ws);
  }
}

console.log(`\n=== ${pass} passed, ${fail} failed ===`);
process.exit(fail ? 1 : 0);
