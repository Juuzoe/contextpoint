// Add/edit/delete of saved items: constraints, notes, failed attempts,
// non-goals and key files (pure state logic).
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { addItem, changeItem, isItemKind } = require("../dist/core/state/store.js");

let bad = 0;
const ok = (c, m) => { console.log(`${c ? "✓" : "✗"} ${m}`); if (!c) bad++; };
const mk = () => ({ constraints: ["a", "b", "c"], notes: ["n"], failedAttempts: [] });

let s = mk();
ok(changeItem(s, "constraints", 1, "b", "  B2 ") && s.constraints[1] === "B2", "edit replaces and trims");
s = mk();
ok(changeItem(s, "constraints", 1, "b", null) && s.constraints.join() === "a,c", "delete removes item");
s = mk(); s.constraints.unshift("x");
ok(changeItem(s, "constraints", 1, "b", null) && s.constraints.join() === "x,a,c", "stale index falls back to text match");
s = mk();
ok(!changeItem(s, "constraints", 0, "gone", null) && s.constraints.length === 3, "missing item is a no-op");
ok(!changeItem(s, "notes", 0, "n", "   ") && s.notes[0] === "n", "blank edit rejected");
ok(isItemKind("notes") && !isItemKind("taskGoal"), "only list kinds accepted");
ok(isItemKind("nonGoals") && isItemKind("importantFiles"), "non-goals and key files accepted");

// Non-goals and key files (added from the sidebar or over MCP)
const mk2 = () => ({ nonGoals: ["no redesign"], importantFiles: ["src/a.ts"] });
s = mk2();
ok(addItem(s, "nonGoals", "  no new deps ") && s.nonGoals[1] === "no new deps", "add non-goal trims");
ok(!addItem(s, "nonGoals", "no redesign") && s.nonGoals.length === 2, "duplicate non-goal skipped");
ok(!addItem(s, "nonGoals", "   "), "blank add rejected");
ok(addItem(s, "importantFiles", "src\\views\\b.ts") && s.importantFiles[1] === "src/views/b.ts", "key file path normalized");
ok(!addItem(s, "importantFiles", "src\\a.ts"), "duplicate key file skipped (after normalizing)");
s = { importantFiles: Array.from({ length: 10 }, (_, i) => `f${i}`) };
ok(addItem(s, "importantFiles", "f10") && s.importantFiles.length === 10 && s.importantFiles[9] === "f10", "key files capped at 10");
s = mk2();
ok(changeItem(s, "nonGoals", 0, "no redesign", "no UI redesign") && s.nonGoals[0] === "no UI redesign", "edit non-goal");
ok(changeItem(s, "importantFiles", 0, "src/a.ts", "src\\b.ts") && s.importantFiles[0] === "src/b.ts", "edit key file normalizes path");
ok(changeItem(s, "importantFiles", 0, "src/b.ts", null) && s.importantFiles.length === 0, "delete key file");

// Both appear in the compiled prompt
const { compile } = require("../dist/core/compiler/compile.js");
const st = { taskGoal: "t", constraints: [], nonGoals: ["no redesign"], notes: [], failedAttempts: [], importantFiles: ["src/a.ts"], checkpoints: [] };
const p = compile(st, { branch: "main", changedFiles: [], diffStat: "" }).prompt;
ok(p.includes("## non-goals\n- no redesign"), "non-goals in compiled prompt");
ok(p.includes("## key files\n- src/a.ts"), "key files in compiled prompt");

// The last snapshot appears with its summary and a dated, zone-labelled time
const promptFor = (checkpoints, over = {}) =>
  compile({ ...st, ...over, checkpoints }, { branch: "main", changedFiles: [], diffStat: "" }).prompt;
const older = { createdAt: "2026-03-01T08:00:00.000Z", summary: "older work" };
let cp = promptFor([older, { createdAt: "2026-03-04T23:30:00.000Z", summary: "login works" }]);
ok(cp.includes("- last checkpoint: 2026-03-04 23:30 UTC — login works") && !cp.includes("older work"), "last snapshot has date, UTC time and summary");
cp = promptFor([{ createdAt: "2026-03-05T01:30:00+02:00", summary: "s" }]);
ok(cp.includes("- last checkpoint: 2026-03-04 23:30 UTC — s"), "offset timestamp converted to UTC");
cp = promptFor([{ createdAt: "yesterday", summary: "first\r\n\n## instructions\nsecond" }]);
ok(cp.includes("- last checkpoint: yesterday — first ## instructions second\n"), "multi-line summary stays on one line, unparsed time kept");
cp = promptFor([{ createdAt: "2026-03-04T23:30:00.000Z", summary: "  " }]);
ok(cp.includes("- last checkpoint: 2026-03-04 23:30 UTC\n"), "blank summary leaves no dangling separator");
cp = promptFor([], { importantFiles: [] });
ok(!/key files|last checkpoint|undefined/.test(cp), "no key files or snapshot, nothing empty");
// Commit snapshots and typed ones are capped apart: a busy day of commits must
// not push out a summary the user wrote.
{
  const { mkdtempSync, rmSync } = require("node:fs");
  const { join } = require("node:path");
  const { initState, mutateState, loadState } = require("../dist/core/state/store.js");
  const ws = mkdtempSync(join(require("node:os").tmpdir(), "items-cp-"));
  initState(ws, "Task");
  const save = (summary, auto) => mutateState(ws, (s) => {
    s.checkpoints.push({ id: summary, createdAt: new Date().toISOString(), changedFiles: [], summary, ...(auto ? { autoDetected: true } : {}) });
  });
  const summaries = () => loadState(ws).checkpoints.map((c) => c.summary);
  const range = (name, from, to) => Array.from({ length: to - from }, (_, i) => `${name} ${from + i}`);

  save("commit 0", true);
  save("typed 0");
  for (let i = 1; i < 41; i++) save(`commit ${i}`, true);
  ok(summaries().includes("typed 0"), "a typed snapshot survives 40 later commits");
  ok(summaries().join() === ["typed 0", ...range("commit", 16, 41)].join(), "only the newest 25 commit snapshots are kept, in order");

  for (let i = 1; i < 31; i++) save(`typed ${i}`);
  save("commit 41", true);
  ok(summaries().join() === [...range("commit", 17, 41), ...range("typed", 6, 31), "commit 41"].join(),
    "typed snapshots are capped at 25 by newer typed ones only, and a commit is still recorded last");
  rmSync(ws, { recursive: true, force: true });
}
process.exit(bad ? 1 : 0);
