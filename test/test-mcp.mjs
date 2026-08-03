// End-to-end test of the MCP server against a scratch workspace.
// Exercises every tool the sidebar's buttons ultimately depend on
// (state store, git context, compile, CLAUDE.md sync).

import { spawn, execSync } from "node:child_process";
import { mkdirSync, existsSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { fileURLToPath } from "node:url";
const REPO = fileURLToPath(new URL("..", import.meta.url));
const WORKSPACE = join(tmpdir(), "checkpoint-test-" + Date.now());

function log(label, msg) { console.log(`[${label}] ${msg}`); }
function ok(msg) { console.log(`  ✓ ${msg}`); }
function fail(msg) { console.error(`  ✗ ${msg}`); process.exitCode = 1; }

// ---- 1) build workspace ----
log("setup", `creating ${WORKSPACE}`);
mkdirSync(WORKSPACE, { recursive: true });
execSync("git init", { cwd: WORKSPACE, stdio: "ignore" });
execSync('git config user.email test@example.com && git config user.name Test',
  { cwd: WORKSPACE, stdio: "ignore", shell: true, env: { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@t" } });
writeFileSync(join(WORKSPACE, "README.md"), "# test\n");
execSync('git add -A', { cwd: WORKSPACE, stdio: "ignore" });
execSync('git commit -m "fix: initial import"', { cwd: WORKSPACE, stdio: "ignore", shell: true, env: { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@t" } });

// Seed a checkpoint state
mkdirSync(join(WORKSPACE, ".contextpoint"), { recursive: true });
writeFileSync(join(WORKSPACE, ".contextpoint", "state.json"), JSON.stringify({
  version: 1,
  taskId: "task_test",
  taskGoal: "Build widget",
  status: "active",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  constraints: [],
  nonGoals: [],
  notes: [],
  failedAttempts: [],
  importantFiles: [],
  checkpoints: [],
}, null, 2));

// ---- 2) spawn MCP server ----
log("mcp", "spawning server");
const child = spawn(process.execPath, [join(REPO, "dist/mcp/index.js")], {
  stdio: ["pipe", "pipe", "pipe"],
});

let stderr = "";
child.stderr.on("data", (b) => { stderr += b.toString(); });

let buffer = "";
const pending = new Map();
child.stdout.on("data", (b) => {
  buffer += b.toString();
  const lines = buffer.split("\n");
  buffer = lines.pop() ?? "";
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const msg = JSON.parse(line);
      const p = pending.get(msg.id);
      if (p) { pending.delete(msg.id); p.resolve(msg); }
    } catch (e) { console.error("bad JSON:", line); }
  }
});

let nextId = 1;
function call(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    setTimeout(() => {
      if (pending.has(id)) { pending.delete(id); reject(new Error("timeout: " + method)); }
    }, 5000);
  });
}

// ---- 3) run test sequence ----
try {
  const initResp = await call("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  });
  if (initResp.result?.serverInfo?.name === "contextpoint") ok("initialize");
  else fail("initialize response: " + JSON.stringify(initResp));

  const list = await call("tools/list", {});
  const toolNames = list.result?.tools?.map((t) => t.name) ?? [];
  const expected = ["get_context", "add_constraint", "add_failed_attempt",
                    "add_note", "save_checkpoint", "get_state"];
  const missing = expected.filter((t) => !toolNames.includes(t));
  if (missing.length === 0) ok("tools/list has all 6 expected tools");
  else fail("missing tools: " + missing.join(", "));

  // get_context — must include the seeded task
  const ctx = await call("tools/call", {
    name: "get_context",
    arguments: { root: WORKSPACE },
  });
  const ctxText = ctx.result?.content?.[0]?.text ?? "";
  if (ctxText.includes("Build widget")) ok("get_context includes task");
  else fail("get_context missing task; got:\n" + ctxText.slice(0, 300));

  // add_constraint
  const con = await call("tools/call", {
    name: "add_constraint",
    arguments: { root: WORKSPACE, constraint: "Don't break the widget API" },
  });
  const conText = con.result?.content?.[0]?.text ?? "";
  if (conText.includes("Constraint saved")) ok("add_constraint acknowledgement");
  else fail("add_constraint response: " + conText);

  const stateAfterCon = JSON.parse(readFileSync(join(WORKSPACE, ".contextpoint/state.json"), "utf8"));
  if (stateAfterCon.constraints.includes("Don't break the widget API")) ok("state.json contains new constraint");
  else fail("state.json not updated: " + JSON.stringify(stateAfterCon.constraints));

  // CLAUDE.md must exist and include the constraint
  const claudeMdPath = join(WORKSPACE, "CLAUDE.md");
  if (!existsSync(claudeMdPath)) fail("CLAUDE.md not created after add_constraint");
  else {
    const md = readFileSync(claudeMdPath, "utf8");
    if (md.includes("Don't break the widget API") && md.includes("## Constraints")) ok("CLAUDE.md rewritten with constraint");
    else fail("CLAUDE.md missing constraint section:\n" + md);
  }

  // add_failed_attempt
  const fa = await call("tools/call", {
    name: "add_failed_attempt",
    arguments: { root: WORKSPACE, attempt: "Rewrote parser — broke existing tests" },
  });
  if ((fa.result?.content?.[0]?.text ?? "").includes("Failed attempt")) ok("add_failed_attempt");
  else fail("add_failed_attempt failed: " + JSON.stringify(fa));

  // add_note
  const nt = await call("tools/call", {
    name: "add_note",
    arguments: { root: WORKSPACE, note: "widget.ts holds legacy helpers" },
  });
  if ((nt.result?.content?.[0]?.text ?? "").includes("Note saved")) ok("add_note");
  else fail("add_note failed: " + JSON.stringify(nt));

  // save_checkpoint
  const cp = await call("tools/call", {
    name: "save_checkpoint",
    arguments: { root: WORKSPACE, summary: "widget skeleton compiles" },
  });
  const cpText = cp.result?.content?.[0]?.text ?? "";
  if (cpText.startsWith("Snapshot saved on")) ok("save_checkpoint");
  else fail("save_checkpoint response: " + cpText);

  const stateAfterCp = JSON.parse(readFileSync(join(WORKSPACE, ".contextpoint/state.json"), "utf8"));
  if (stateAfterCp.checkpoints.length === 1 && stateAfterCp.checkpoints[0].summary === "widget skeleton compiles") ok("checkpoint persisted");
  else fail("checkpoints array: " + JSON.stringify(stateAfterCp.checkpoints));

  // Final CLAUDE.md should have all sections
  const finalMd = readFileSync(claudeMdPath, "utf8");
  const needSections = ["## Current Task", "## Constraints", "## Failed Attempts", "## Notes", "## Git State", "## Last Checkpoint"];
  const missingSections = needSections.filter((s) => !finalMd.includes(s));
  if (missingSections.length === 0) ok("CLAUDE.md has all 6 sections");
  else fail("CLAUDE.md missing sections: " + missingSections.join(", "));

  // get_context after mutations must reflect everything
  const ctx2 = await call("tools/call", {
    name: "get_context",
    arguments: { root: WORKSPACE },
  });
  const ctx2Text = ctx2.result?.content?.[0]?.text ?? "";
  const promptChecks = [
    { text: "Don't break the widget API", label: "constraint in prompt" },
    { text: "Rewrote parser", label: "failed attempt in prompt" },
    { text: "legacy helpers", label: "note in prompt" },
    { text: "failed attempts — do not repeat", label: "failed section header" },
    { text: "## constraints", label: "constraint section header" },
  ];
  for (const c of promptChecks) {
    if (ctx2Text.toLowerCase().includes(c.text.toLowerCase())) ok(c.label);
    else fail(c.label + " NOT found");
  }

  // get_state
  const gs = await call("tools/call", {
    name: "get_state",
    arguments: { root: WORKSPACE },
  });
  const parsed = JSON.parse(gs.result?.content?.[0]?.text ?? "{}");
  if (parsed.taskGoal === "Build widget" && parsed.constraints.length === 1) ok("get_state returns full state");
  else fail("get_state: " + JSON.stringify(parsed));

  // Verify token-saving: compiled prompt vs baseline
  const stats = ctx2Text.split("\n").length;
  if (stats < 100) ok(`compiled prompt is compact (${stats} lines)`);
  else fail(`compiled prompt too long: ${stats} lines`);

} catch (e) {
  console.error("test error:", e);
  process.exitCode = 1;
} finally {
  child.stdin.end();
  await new Promise((r) => child.on("exit", r));
  if (stderr.trim()) console.error("stderr:", stderr);
  rmSync(WORKSPACE, { recursive: true, force: true });
  log("teardown", "done");
}
