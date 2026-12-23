// The MCP root search stays inside the Git repository: a project with no task
// must never read or write the task or CLAUDE.md of a folder above it.

import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const REPO = fileURLToPath(new URL("..", import.meta.url));
const { createServer } = require(join(REPO, "dist/mcp/server.js"));
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = require("@modelcontextprotocol/sdk/inMemory.js");

let passed = 0, failed = 0;
const check = (c, m) => c ? (console.log("  ✓ " + m), passed++) : (console.error("  ✗ " + m), failed++);

const SANDBOX = mkdtempSync(join(tmpdir(), "cp-root-"));
const PARENT_MD = "# Parent notes\n";

const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
const client = new Client({ name: "t", version: "1" });
await createServer().connect(serverSide);
await client.connect(clientSide);
const tool = async (name, root, args = {}) => {
  const r = await client.callTool({ name, arguments: { root, ...args } });
  return { isError: r.isError === true, text: r.content[0].text };
};

const statePath = (dir) => join(dir, ".contextpoint", "state.json");
const goalOf = (dir) => JSON.parse(readFileSync(statePath(dir), "utf8")).taskGoal;

// A folder with a task and its own CLAUDE.md.
function withTask(name, goal, { git = false } = {}) {
  const dir = join(SANDBOX, name);
  mkdirSync(join(dir, ".contextpoint"), { recursive: true });
  if (git) execSync("git init", { cwd: dir, stdio: "ignore" });
  const now = new Date().toISOString();
  writeFileSync(statePath(dir), JSON.stringify({
    version: 1, taskId: "t", taskGoal: goal, status: "active", createdAt: now, updatedAt: now,
    constraints: [], nonGoals: [], notes: [], failedAttempts: [], importantFiles: [], checkpoints: [],
  }));
  writeFileSync(join(dir, "CLAUDE.md"), PARENT_MD);
  return dir;
}

// Reads, writes and task replacement from `child` must all leave `parent` alone.
async function checkIsolated(parent, child, label) {
  const before = readFileSync(statePath(parent), "utf8");
  const untouched = () =>
    readFileSync(statePath(parent), "utf8") === before &&
    readFileSync(join(parent, "CLAUDE.md"), "utf8") === PARENT_MD &&
    !existsSync(join(parent, ".contextpoint", "archive"));

  const ctx = await tool("get_context", child);
  check(ctx.text.includes("No Contextpoint task yet") && !ctx.text.includes("Parent task"), `${label}: get_context does not read the parent's task`);
  const note = await tool("add_note", child, { note: "stray note" });
  check(note.isError && untouched(), `${label}: add_note reports no task and leaves the parent alone`);
  await tool("start_task", child, { goal: "Child task" });
  check(untouched(), `${label}: start_task leaves the parent's task and CLAUDE.md alone`);
  check(existsSync(statePath(child)) && goalOf(child) === "Child task" && existsSync(join(child, "CLAUDE.md")),
    `${label}: start_task writes in the project itself`);
}

console.log("\n[mcp-root] nested project with no task");
{
  const parent = withTask("nested", "Parent task", { git: true });
  const child = join(parent, "child");
  mkdirSync(child);
  execSync("git init", { cwd: child, stdio: "ignore" });
  await checkIsolated(parent, child, "nested repo");

  // Worktrees and submodules hold a .git file instead of a folder.
  const linked = join(parent, "linked");
  mkdirSync(linked);
  writeFileSync(join(linked, ".git"), "gitdir: ../.git/worktrees/linked\n");
  await checkIsolated(parent, linked, ".git file");

  const bare = join(parent, "bare");
  const bareSub = join(bare, "src", "lib");
  mkdirSync(bareSub, { recursive: true });
  execSync("git init", { cwd: bare, stdio: "ignore" });
  check((await tool("get_context", bareSub)).text.includes("No Contextpoint task yet"),
    "subfolder of a nested repo with no task does not reach the parent's task");
}

console.log("\n[mcp-root] subfolder inside the repository");
{
  const repo = withTask("repo", "Repo task", { git: true });
  const deep = join(repo, ...Array.from({ length: 14 }, (_, i) => "d" + i));
  mkdirSync(deep, { recursive: true });
  for (const [label, dir] of [["top folder", repo], ["subfolder", join(repo, "d0")], ["14 levels down", deep]]) {
    check((await tool("get_context", dir, { force: true })).text.includes("Repo task"), `${label}: finds the project's task`);
  }
  await tool("add_note", deep, { note: "from below" });
  check(readFileSync(statePath(repo), "utf8").includes("from below") && !existsSync(join(deep, ".contextpoint")),
    "a write from a subfolder lands in the project's task");

  const pkg = withTask(join("repo", "pkg"), "Package task");
  mkdirSync(join(pkg, "src"));
  check((await tool("get_context", join(pkg, "src"))).text.includes("Package task"), "the nearest task in the repository wins");
}

// Without a root argument the search starts in the folder the server runs in.
console.log("\n[mcp-root] server started inside a repository");
{
  const parent = withTask("started", "Parent task", { git: true });
  const project = join(parent, "project");
  const sub = join(project, "src");
  mkdirSync(sub, { recursive: true });
  execSync("git init", { cwd: project, stdio: "ignore" });
  const before = readFileSync(statePath(parent), "utf8");
  const home = process.cwd();
  try {
    process.chdir(sub);
    check((await tool("get_context")).text.includes("No Contextpoint task yet"),
      "get_context does not read the task above the repository");
    check((await tool("add_note", undefined, { note: "stray note" })).isError &&
      readFileSync(statePath(parent), "utf8") === before && !existsSync(join(sub, ".contextpoint")),
      "add_note writes nothing");

    await tool("start_task", project, { goal: "Project task" });
    check((await tool("get_context", undefined, { force: true })).text.includes("Project task"),
      "finds the task at the repository's top folder");
  } finally {
    process.chdir(home);
  }
}

console.log("\n[mcp-root] folder outside any repository");
{
  const parent = withTask("plain", "Parent task");
  const child = join(parent, "child");
  mkdirSync(child);
  await checkIsolated(parent, child, "no repo");
  check((await tool("get_context", parent)).text.includes("Parent task"), "a folder with its own task still uses it");
}

await client.close();
rmSync(SANDBOX, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
