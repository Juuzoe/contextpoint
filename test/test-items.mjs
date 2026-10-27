// Edit/delete of constraints, notes and failed attempts (pure state logic).
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { changeItem, isItemKind } = require("../dist/core/state/store.js");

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
process.exit(bad ? 1 : 0);
