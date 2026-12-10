// Cross-process lock on state.json writes: concurrent writers from separate
// processes, atomic stale-lock recovery, release on throw, and bounded waiting.
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, rmSync, existsSync, writeFileSync, readFileSync, readdirSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const STORE = fileURLToPath(new URL("../dist/core/state/store.js", import.meta.url));
const store = require(STORE);
const {
  initState, loadState, mutateState, saveState, getLockPath, lockTimings,
  lockTestHooks, recoverStaleLock, readStateLock,
} = store;

let bad = 0;
const ok = (c, m) => { console.log(`${c ? "✓" : "✗"} ${m}`); if (!c) bad++; };
const throws = (fn) => { try { fn(); return null; } catch (e) { return e; } };

const runChild = (code, args) =>
  new Promise((resolve) => {
    const p = spawn(process.execPath, ["-e", code, STORE, ...args], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => resolve({ code, err }));
  });

const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid;
const leftovers = (root) => readdirSync(join(root, ".contextpoint")).filter((n) => n.includes(".lock"));

const root = mkdtempSync(join(tmpdir(), "cp-lock-"));
const lockPath = getLockPath(root);
const statePath = join(root, ".contextpoint", "state.json");

try {
  // 1. Concurrent mutations from separate processes (no shared in-memory
  //    queue): every update must survive.
  initState(root, "lock test");
  const WORKERS = 6;
  const EACH = 25;
  const writer = `
    const { mutateState } = require(process.argv[1]);
    const [root, id, n] = process.argv.slice(2);
    for (let i = 0; i < Number(n); i++) {
      mutateState(root, (s) => { s.notes.push(id + ":" + i); });
    }
  `;
  const results = await Promise.all(
    Array.from({ length: WORKERS }, (_, w) => runChild(writer, [root, `w${w}`, String(EACH)]))
  );
  const failedRun = results.find((r) => r.code);
  ok(!failedRun, `all ${WORKERS} writer processes exited cleanly${failedRun ? " -> " + failedRun.err : ""}`);
  const notes = loadState(root).notes;
  const expected = WORKERS * EACH;
  ok(notes.length === expected && new Set(notes).size === expected, `all ${expected} concurrent updates survived (got ${notes.length})`);
  ok(leftovers(root).length === 0, "no lock or claim files left after the writers finish");

  // 2. Stale lock from a crashed process (dead pid) is recovered.
  writeFileSync(lockPath, JSON.stringify({ pid: deadPid(), token: "crashed", at: Date.now() }));
  let t0 = Date.now();
  const afterDead = mutateState(root, (s) => s.notes.push("after-dead-pid"));
  ok(afterDead?.notes.includes("after-dead-pid") && Date.now() - t0 < lockTimings.timeoutMs, "lock held by a dead process is treated as stale");
  ok(leftovers(root).length === 0, "recovered lock released afterwards");

  // 2b. Stale by age: a live pid but a lock far older than any write takes.
  writeFileSync(lockPath, JSON.stringify({ pid: process.pid, token: "ancient", at: Date.now() - lockTimings.staleMs - 1000 }));
  ok(mutateState(root, (s) => s.notes.push("after-old"))?.notes.includes("after-old"), "lock older than the stale limit is recovered");

  // 2c. Garbled lock file with an old mtime is recovered too.
  writeFileSync(lockPath, "");
  const old = (Date.now() - lockTimings.staleMs - 1000) / 1000;
  utimesSync(lockPath, old, old);
  ok(mutateState(root, (s) => s.notes.push("after-garbled"))?.notes.includes("after-garbled"), "old unreadable lock file is recovered");

  // 2d. Two waiters recover the same stale lock at once (deterministic
  //     interleaving). Waiter A is between its re-check and its unlink when
  //     waiter B, holding the same stale reading, tries to recover too.
  writeFileSync(lockPath, JSON.stringify({ pid: deadPid(), token: "stale-shared", at: Date.now() }));
  const judged = readStateLock(root); // both waiters saw this stale lock
  let bDuringA = null;
  lockTestHooks.beforeUnlink = () => {
    lockTestHooks.beforeUnlink = undefined;
    bDuringA = recoverStaleLock(root, judged);
  };
  const aResult = recoverStaleLock(root, judged);
  lockTestHooks.beforeUnlink = undefined;
  ok(aResult === "removed", "waiter A removes the stale lock");
  ok(bDuringA === "busy", `waiter B cannot remove it while A is mid-recovery (got ${bDuringA})`);
  // Process C now takes the lock; B, still acting on its old stale reading,
  // must leave C's lock alone.
  writeFileSync(lockPath, JSON.stringify({ pid: process.pid, token: "process-c", at: Date.now() }));
  const bLate = recoverStaleLock(root, judged);
  ok(bLate === "changed" && JSON.parse(readFileSync(lockPath, "utf8")).token === "process-c", "a late waiter never removes a lock taken after the stale one");
  rmSync(lockPath);
  ok(leftovers(root).length === 0, "no claim files left after recovery");

  // 2e. The same race across processes: several waiters start together on
  //     one stale lock, with the recheck-to-unlink window widened. Each
  //     critical section creates a marker with O_EXCL, so two holders at
  //     once would show up as an overlap.
  const marker = join(root, "inside");
  const racer = `
    const fs = require("fs");
    const store = require(process.argv[1]);
    const [root, id, startAt, marker] = process.argv.slice(2);
    const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    store.lockTestHooks.beforeUnlink = () => sleep(25);
    while (Date.now() < Number(startAt)) {}
    store.mutateState(root, (s) => {
      let overlap = false;
      try { fs.closeSync(fs.openSync(marker, "wx")); } catch { overlap = true; }
      sleep(10);
      if (!overlap) fs.unlinkSync(marker);
      s.notes.push((overlap ? "OVERLAP:" : "race:") + id);
    });
  `;
  const ROUNDS = 4;
  const RACERS = 5;
  for (let r = 0; r < ROUNDS; r++) {
    writeFileSync(lockPath, JSON.stringify({ pid: deadPid(), token: `stale-round-${r}`, at: Date.now() }));
    const startAt = String(Date.now() + 700);
    const rs = await Promise.all(
      Array.from({ length: RACERS }, (_, i) => runChild(racer, [root, `${r}-${i}`, startAt, marker]))
    );
    const bad = rs.find((x) => x.code);
    if (bad) { ok(false, `racer process failed -> ${bad.err}`); break; }
  }
  const raceNotes = loadState(root).notes.filter((n) => n.startsWith("race:") || n.startsWith("OVERLAP:"));
  ok(!raceNotes.some((n) => n.startsWith("OVERLAP:")), "waiters recovering one stale lock never hold the lock at the same time");
  ok(raceNotes.length === ROUNDS * RACERS, `every racer's update survived (${raceNotes.length}/${ROUNDS * RACERS})`);
  ok(leftovers(root).length === 0, "no lock or claim files left after the race");

  // 2f. A claimer that died mid-recovery leaves an abandoned claim; the next
  //     waiter still recovers the lock.
  writeFileSync(lockPath, JSON.stringify({ pid: deadPid(), token: "stale-claimed", at: Date.now() }));
  const claimed = readStateLock(root);
  const claimDir = join(root, ".contextpoint");
  let orphan;
  lockTestHooks.beforeUnlink = () => {
    orphan = readdirSync(claimDir).find((n) => n.endsWith(".claim0"));
    throw new Error("claimer died");
  };
  throws(() => recoverStaleLock(root, claimed));
  lockTestHooks.beforeUnlink = undefined;
  ok(!!orphan && existsSync(lockPath), "first claimer stopped before removing the lock");
  // Put its claim back as if the crash had left it, owned by a dead process.
  writeFileSync(join(claimDir, orphan), JSON.stringify({ pid: deadPid(), token: "claim", at: Date.now() }));
  ok(mutateState(root, (s) => s.notes.push("after-dead-claimer"))?.notes.includes("after-dead-claimer"), "lock recovered even when an earlier claimer died");
  ok(leftovers(root).length === 0, "abandoned claim cleaned up after recovery");

  // 3. A throwing mutation releases the lock and writes nothing.
  const before = readFileSync(statePath, "utf8");
  const e = throws(() => mutateState(root, (s) => { s.notes.push("never"); throw new Error("boom"); }));
  ok(e?.message === "boom", "mutation error propagates");
  ok(leftovers(root).length === 0, "lock released when the mutation throws");
  ok(readFileSync(statePath, "utf8") === before, "throwing mutation wrote nothing");
  ok(mutateState(root, (s) => s.notes.push("after-throw"))?.notes.includes("after-throw"), "next mutation succeeds after a throw");

  // 4. A live, fresh lock held by someone else: bounded wait, clear error, no write.
  const saved = { ...lockTimings };
  lockTimings.timeoutMs = 300;
  writeFileSync(lockPath, JSON.stringify({ pid: process.pid, token: "other-writer", at: Date.now() }));
  const snapshot = readFileSync(statePath, "utf8");
  t0 = Date.now();
  const em = throws(() => mutateState(root, (s) => s.notes.push("should-not-land")));
  const waited = Date.now() - t0;
  ok(em && /Could not lock/.test(em.message) && /nothing was written/.test(em.message), `mutateState fails with a clear error -> ${em?.message}`);
  ok(waited >= 300 && waited < 3000, `gave up after a bounded wait (${waited} ms)`);
  const es = throws(() => saveState(root, loadState(root)));
  ok(es && /Could not lock/.test(es.message), "saveState also refuses to write without the lock");
  ok(readFileSync(statePath, "utf8") === snapshot, "state.json untouched while the lock was held elsewhere");
  ok(JSON.parse(readFileSync(lockPath, "utf8")).token === "other-writer", "the other writer's lock was left alone");
  rmSync(lockPath);

  // 4b. A stale lock that can't be deleted still ends in a bounded error.
  //     A directory at the lock path stands in for an undeletable file:
  //     openSync("wx") fails with EEXIST and unlinkSync fails.
  mkdirSync(lockPath);
  utimesSync(lockPath, old, old);
  t0 = Date.now();
  const eStuck = throws(() => mutateState(root, (s) => s.notes.push("stuck")));
  const waitedStuck = Date.now() - t0;
  ok(eStuck && /Could not lock/.test(eStuck.message), `undeletable stale lock fails with a clear error -> ${eStuck?.message}`);
  ok(waitedStuck < 3000, `undeletable stale lock gives up after a bounded wait (${waitedStuck} ms)`);
  ok(!loadState(root).notes.includes("stuck"), "nothing written while the stale lock could not be removed");
  rmSync(lockPath, { recursive: true, force: true });
  Object.assign(lockTimings, saved);

  // 4c. fn returning false writes nothing and returns null.
  const pre = readFileSync(statePath, "utf8");
  ok(mutateState(root, () => false) === null, "mutateState returns null when fn returns false");
  ok(readFileSync(statePath, "utf8") === pre && leftovers(root).length === 0, "fn returning false writes nothing and releases the lock");

  // 5. No state: mutateState still returns null and creates nothing.
  const empty = mkdtempSync(join(tmpdir(), "cp-lock-empty-"));
  ok(mutateState(empty, () => {}) === null && !existsSync(join(empty, ".contextpoint")), "no state.json: returns null without creating files");
  rmSync(empty, { recursive: true, force: true });
} finally {
  rmSync(root, { recursive: true, force: true });
}

process.exit(bad ? 1 : 0);
