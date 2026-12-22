// Runs every suite and reports a single pass/fail. Used by `npm test`.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));

const SUITES = [
  ["state / commands bug regressions", "test-bugs.mjs"],
  ["concurrency, hangs, return values", "test-bugs2.mjs"],
  ["data integrity + MCP contract", "test-bugs3.mjs"],
  ["MCP server end-to-end", "test-mcp.mjs"],
  ["sidebar render matrix", "test-sidebar.mjs"],
  ["task status: shown, set, and followed over MCP", "test-status.mjs"],
  ["send-flow routing + URL encoding", "test-flows.mjs"],
  ["provider picker + button wiring", "test-picker.mjs"],
  ["render is subprocess-free (perf)", "test-perf.mjs"],
  ["end-to-end user flows (real repo)", "test-e2e.mjs"],
  ["help panel + info button", "test-help.mjs"],
  ["MCP one-click connect + cwd default", "test-mcp-connect.mjs"],
  ["MCP root search stops at the repository", "test-mcp-root.mjs"],
  ["edit/delete saved items", "test-items.mjs"],
  ["open files stay inside the workspace", "test-open-files.mjs"],
  ["changed files: relative paths + open on click", "test-changed-files.mjs"],
  ["gitignore offer on manual task start", "test-gitignore.mjs"],
  ["v1.1: tokens, dedupe, managed CLAUDE.md, MCP v2", "test-v2.mjs"],
  ["CLAUDE.md: read errors and symlinks", "test-claude-md.mjs"],
  ["browse and restore archived tasks", "test-archive.mjs"],
  ["cross-process lock on state.json writes", "test-lock.mjs"],
];

let failed = 0;
for (const [label, file] of SUITES) {
  const r = spawnSync(process.execPath, [join(HERE, file)], { encoding: "utf8" });
  const out = (r.stdout ?? "") + (r.stderr ?? "");
  const passes = (out.match(/✓/g) ?? []).length;
  const fails = (out.match(/✗/g) ?? []).length;
  if (r.status !== 0 || fails > 0) {
    failed += fails || 1;
    console.log(`FAIL  ${label} — ${passes} passed, ${fails} failed`);
    console.log(out.split("\n").filter((l) => l.includes("✗") || l.includes("->")).join("\n"));
  } else {
    console.log(`ok    ${label} — ${passes} passed`);
  }
}

console.log(failed ? `\n${failed} failing assertion(s)` : "\nall suites passed");
process.exit(failed ? 1 : 0);
