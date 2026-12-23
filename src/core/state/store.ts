import crypto from "crypto";
import fs from "fs";
import path from "path";
import { CheckpointState, SavedCheckpoint } from "./types";

const DIR = ".contextpoint";
const STATE_FILE = "state.json";
const ARCHIVE_DIR = "archive";

// state.json grows forever without a cap; the last 25 snapshots of each kind
// are more history than any resume needs. Commit snapshots and saved ones are
// counted apart, so a busy day of commits never pushes out a typed summary.
const MAX_CHECKPOINTS = 25;

function capCheckpoints(all: SavedCheckpoint[]): SavedCheckpoint[] {
  const fromCommits = all.filter((c) => c.autoDetected).slice(-MAX_CHECKPOINTS);
  const saved = all.filter((c) => !c.autoDetected).slice(-MAX_CHECKPOINTS);
  const keep = new Set([...fromCommits, ...saved]);
  return all.filter((c) => keep.has(c));
}

export function getStatePath(root: string) {
  return path.join(root, DIR, STATE_FILE);
}

// Collections must contain the right element types — a hand-edited or
// AI-written state.json with `"notes": [42]` must not crash the sidebar's
// esc()/render path (bug: one non-string entry took the whole webview down).
function strArr(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

function checkpointArr(v: unknown): SavedCheckpoint[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((c): c is Record<string, unknown> => !!c && typeof c === "object")
    .map((c) => ({
      // Missing values stay the same on every load, so checkpointKey can find
      // the entry again.
      id: typeof c.id === "string" ? c.id : "cp_unknown",
      createdAt: typeof c.createdAt === "string" ? c.createdAt : "",
      branch: typeof c.branch === "string" ? c.branch : undefined,
      commit: typeof c.commit === "string" ? c.commit : undefined,
      changedFiles: strArr(c.changedFiles),
      summary: typeof c.summary === "string" ? c.summary : "checkpoint",
      autoDetected: c.autoDetected === true ? true : undefined,
    }));
}

// Identifies one snapshot by its whole content. Ids are only timestamps and
// positions shift as old snapshots are capped, so neither is enough on its own.
export function checkpointKey(c: SavedCheckpoint): string {
  const content = [c.id, c.createdAt, c.branch, c.commit, c.summary, c.changedFiles, c.autoDetected];
  return crypto.createHash("sha1").update(JSON.stringify(content)).digest("hex");
}

// Returns false when the snapshot is no longer there.
export function removeCheckpoint(state: CheckpointState, key: string): boolean {
  const i = state.checkpoints.findIndex((c) => checkpointKey(c) === key);
  if (i < 0) return false;
  state.checkpoints.splice(i, 1);
  return true;
}

export type LoadResult = {
  state: CheckpointState | null;
  // true when a file EXISTS but could not be parsed — callers must never
  // silently overwrite it (it is usually trivially recoverable by hand).
  corrupt: boolean;
};

// A corrupt or hand-edited state.json must never take the extension down.
// Bad JSON reads as "no state" for display purposes, but loadStateEx lets
// bootstrap paths distinguish "missing" from "damaged" so they can back the
// damaged file up instead of wiping it.
export function loadStateEx(root: string): LoadResult {
  const p = getStatePath(root);
  if (!fs.existsSync(p)) return { state: null, corrupt: false };

  const state = parseStateText(fs.readFileSync(p, "utf8"));
  return state ? { state, corrupt: false } : { state: null, corrupt: true };
}

// Parse and normalize the text of a state file (state.json or an archived
// copy). Returns null when it is not a JSON object.
export function parseStateText(text: string): CheckpointState | null {
  let raw: unknown;
  try {
    // strip a UTF-8 BOM (PowerShell Out-File, old Notepad) before parsing.
    raw = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;

  const s = raw as Partial<CheckpointState>;
  return {
    version: s.version ?? 1,
    taskId: typeof s.taskId === "string" ? s.taskId : `task_${Date.now()}`,
    taskGoal: typeof s.taskGoal === "string" ? s.taskGoal : "",
    status: s.status === "paused" || s.status === "done" ? s.status : "active",
    createdAt: typeof s.createdAt === "string" ? s.createdAt : new Date().toISOString(),
    updatedAt: typeof s.updatedAt === "string" ? s.updatedAt : new Date().toISOString(),
    branch: typeof s.branch === "string" ? s.branch : undefined,
    lastCommit: typeof s.lastCommit === "string" ? s.lastCommit : undefined,
    autoDetected: s.autoDetected === true ? true : undefined,
    constraints: strArr(s.constraints),
    nonGoals: strArr(s.nonGoals),
    notes: strArr(s.notes),
    failedAttempts: strArr(s.failedAttempts),
    importantFiles: strArr(s.importantFiles),
    checkpoints: checkpointArr(s.checkpoints),
  };
}

export function loadState(root: string): CheckpointState | null {
  return loadStateEx(root).state;
}

// If state.json exists but is unreadable, move it aside (cheap, atomic) so
// nothing ever auto-inits over a recoverable file. Returns the backup path.
export function backupCorruptState(root: string): string | null {
  const p = getStatePath(root);
  try {
    const backup = `${p}.corrupt-${Date.now()}`;
    fs.renameSync(p, backup);
    return backup;
  } catch {
    return null;
  }
}

export type ArchiveResult =
  | { kind: "none" }
  | { kind: "archived"; path: string; state: CheckpointState }
  | { kind: "backedUp"; path: string };

// Call right before a new task replaces state.json. Copies the current file,
// byte for byte, somewhere safe: a readable task (any status, with all its
// constraints and snapshots) goes to .contextpoint/archive/, a damaged file
// to state.json.corrupt-<time>. state.json itself is never touched here, so
// if this throws the caller must stop and the old file stays as it was.
export function archiveForNewTask(root: string): ArchiveResult {
  const p = getStatePath(root);
  if (!fs.existsSync(p)) return { kind: "none" };

  const original = fs.readFileSync(p);
  const { state, corrupt } = loadStateEx(root);
  const stamp = Date.now();
  let dest: string;
  if (corrupt || !state) {
    dest = `${p}.corrupt-${stamp}`;
  } else {
    const dir = path.join(root, DIR, ARCHIVE_DIR);
    fs.mkdirSync(dir, { recursive: true });
    const id = state.taskId.replace(/[^A-Za-z0-9_-]/g, "_") || "task";
    dest = path.join(dir, `${id}-${stamp}.json`);
  }

  // "wx": never overwrite an earlier backup that happens to share the name.
  const fd = fs.openSync(dest, "wx");
  try {
    try {
      fs.writeSync(fd, original);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (!fs.readFileSync(dest).equals(original)) {
      throw new Error(`backup at ${dest} does not match state.json`);
    }
  } catch (e) {
    try { fs.unlinkSync(dest); } catch { /* best effort */ }
    throw e;
  }

  return corrupt || !state
    ? { kind: "backedUp", path: dest }
    : { kind: "archived", path: dest, state };
}

// ---- Cross-process write lock ----------------------------------------------
// The extension and the MCP server are separate processes writing the same
// state.json. Every write goes through a lock file created with O_EXCL ("wx"),
// so a load-modify-save in one process can't interleave with another's and
// silently drop its update. Everything here is synchronous because
// mutateState/saveState are synchronous APIs.
//
// Removing a lock file is the dangerous step: "check it's still the stale lock,
// then unlink" is two syscalls, and two waiters doing that at once can delete a
// lock a third process just took. So nobody unlinks a lock file without first
// creating, with O_EXCL, a claim file named after that exact lock instance
// (its token, or its mtime if it has no readable token). Only one process can
// hold the claim for a given lock, and the owner's own release goes through
// the same claim, so the re-check and the unlink can't be interleaved.

export const lockTimings = {
  // Give up waiting for the lock after this long; never write without it.
  timeoutMs: 5000,
  // A lock older than this is assumed abandoned (a write takes milliseconds).
  staleMs: 30000,
  retryMs: 15,
};

// Test seam: called while holding a claim, between the re-check and the unlink.
export const lockTestHooks: { beforeUnlink?: (lockPath: string) => void } = {};

type LockInfo = { pid: number; token: string; at: number };
type LockSnapshot = { info: LockInfo | null; mtimeMs: number };

// Abandoned claim files (claimer died mid-recovery) are skipped by moving to
// the next level; this bounds how many levels we try.
const MAX_CLAIM_LEVELS = 8;

export function getLockPath(root: string) {
  return `${getStatePath(root)}.lock`;
}

function sleepSync(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function readLock(lockPath: string): LockSnapshot | null {
  try {
    const mtimeMs = fs.statSync(lockPath).mtimeMs;
    let info: LockInfo | null = null;
    try {
      const raw = JSON.parse(fs.readFileSync(lockPath, "utf8"));
      if (raw && typeof raw.pid === "number" && typeof raw.token === "string" && typeof raw.at === "number") {
        info = raw;
      }
    } catch { /* empty or half-written: judged by mtime below */ }
    return { info, mtimeMs };
  } catch {
    return null; // gone
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function isStale(lock: LockSnapshot): boolean {
  const now = Date.now();
  if (!lock.info) return now - lock.mtimeMs > lockTimings.staleMs;
  return !pidAlive(lock.info.pid) || now - lock.info.at > lockTimings.staleMs;
}

function sameLock(a: LockSnapshot, b: LockSnapshot): boolean {
  if (a.info || b.info) return !!a.info && !!b.info && a.info.token === b.info.token;
  return a.mtimeMs === b.mtimeMs;
}

function lockId(lock: LockSnapshot): string {
  const key = lock.info ? `t:${lock.info.token}` : `m:${lock.mtimeMs}`;
  return crypto.createHash("sha1").update(key).digest("hex").slice(0, 16);
}

function claimPaths(lockPath: string, lock: LockSnapshot): string[] {
  const id = lockId(lock);
  return Array.from({ length: MAX_CLAIM_LEVELS }, (_, i) => `${lockPath}.${id}.claim${i}`);
}

// Take the exclusive right to remove this lock instance. Returns the claim
// file path, or null if another process holds a live claim on it.
function claimLock(lockPath: string, lock: LockSnapshot): string | null {
  const paths = claimPaths(lockPath, lock);
  for (let i = 0, tries = 0; i < paths.length && tries < 50; tries++) {
    const p = paths[i];
    try {
      const fd = fs.openSync(p, "wx");
      try {
        fs.writeSync(fd, JSON.stringify({ pid: process.pid, token: "claim", at: Date.now() }));
      } finally {
        fs.closeSync(fd);
      }
      return p;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== "EEXIST" && code !== "EPERM" && code !== "EACCES") return null;
      const held = readLock(p);
      if (!held) continue; // just released: try the same level again
      if (!isStale(held)) return null;
      // Abandoned by a claimer that died: never delete it here (that would
      // reopen the race); move to the next level instead.
      i++;
    }
  }
  return null;
}

// Release our claim, plus any abandoned lower-level claims we stepped over.
function dropClaims(lockPath: string, lock: LockSnapshot, ours: string) {
  for (const p of claimPaths(lockPath, lock)) {
    if (p === ours) {
      try { fs.unlinkSync(p); } catch { /* already gone */ }
      return;
    }
    const held = readLock(p);
    if (held && isStale(held)) {
      try { fs.unlinkSync(p); } catch { /* already gone */ }
    }
  }
}

type RemoveResult = "removed" | "changed" | "busy" | "stuck";

// Remove the lock file only if it is still exactly `expected`, holding the
// claim for that lock instance while checking and unlinking.
function removeLockIfSame(lockPath: string, expected: LockSnapshot): RemoveResult {
  const claim = claimLock(lockPath, expected);
  if (!claim) return "busy";
  try {
    const cur = readLock(lockPath);
    if (!cur || !sameLock(cur, expected)) return "changed";
    lockTestHooks.beforeUnlink?.(lockPath);
    try {
      fs.unlinkSync(lockPath);
      return "removed";
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "ENOENT" ? "changed" : "stuck";
    }
  } finally {
    dropClaims(lockPath, expected, claim);
  }
}

// Exported for tests: try to clear a lock judged stale from an earlier read.
export function recoverStaleLock(root: string, judged: { info: LockInfo | null; mtimeMs: number }): RemoveResult {
  return removeLockIfSame(getLockPath(root), judged);
}

export function readStateLock(root: string): LockSnapshot | null {
  return readLock(getLockPath(root));
}

function acquireLock(root: string): () => void {
  const dir = path.join(root, DIR);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const lockPath = getLockPath(root);
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const deadline = Date.now() + lockTimings.timeoutMs;

  for (;;) {
    try {
      const fd = fs.openSync(lockPath, "wx");
      try {
        fs.writeSync(fd, JSON.stringify({ pid: process.pid, token, at: Date.now() }));
      } finally {
        fs.closeSync(fd);
      }
      break;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      // EPERM/EACCES: Windows reports these while another process is
      // deleting the lock file; treat them like "held" and retry.
      if (code !== "EEXIST" && code !== "EPERM" && code !== "EACCES") throw e;
    }

    const held = readLock(lockPath);
    let staleStuck = false;
    if (held && isStale(held)) {
      const r = removeLockIfSame(lockPath, held);
      if (r === "removed" || r === "changed") continue;
      // "stuck": can't remove it (permissions, Windows sharing). "busy":
      // someone else is removing it. Either way wait, bounded by the deadline.
      staleStuck = r === "stuck";
    }

    if (Date.now() >= deadline) {
      const who = held?.info ? ` (held by process ${held.info.pid})` : "";
      const why = staleStuck ? "; the lock looks abandoned but could not be removed" : "";
      throw new Error(
        `Could not lock ${getStatePath(root)} within ${lockTimings.timeoutMs} ms${who}${why}; ` +
          `nothing was written. Try again.`
      );
    }
    sleepSync(lockTimings.retryMs);
  }

  return () => {
    try {
      const cur = readLock(lockPath);
      // If the claim is busy, a waiter judged our lock stale and will remove it.
      if (cur?.info?.token === token) removeLockIfSame(lockPath, cur);
    } catch { /* never mask the mutation's own result or error */ }
  };
}

function withStateLock<T>(root: string, fn: () => T): T {
  const release = acquireLock(root);
  try {
    return fn();
  } finally {
    release();
  }
}

// Write to a sibling temp file, fsync, and rename over the target. rename(2)
// is atomic on the same filesystem and the fsync means a power loss right
// after the rename can't leave an empty file behind. Holds the cross-process
// state lock for the duration of the write.
export function saveState(root: string, state: CheckpointState): void {
  withStateLock(root, () => writeStateFile(root, state));
}

function writeStateFile(root: string, state: CheckpointState): void {
  const dir = path.join(root, DIR);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  state.updatedAt = new Date().toISOString();
  state.checkpoints = capCheckpoints(state.checkpoints);

  const target = getStatePath(root);
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    const fd = fs.openSync(tmp, "w");
    try {
      fs.writeSync(fd, JSON.stringify(state, null, 2));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, target);
  } catch (e) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* best effort */ }
    throw e;
  }
}

export type ItemKind = "constraints" | "notes" | "failedAttempts" | "nonGoals" | "importantFiles";

export function isItemKind(k: unknown): k is ItemKind {
  return (
    k === "constraints" ||
    k === "notes" ||
    k === "failedAttempts" ||
    k === "nonGoals" ||
    k === "importantFiles"
  );
}

// Same cap and path form the MCP add_important_file tool uses.
const MAX_IMPORTANT_FILES = 10;

function cleanItem(kind: ItemKind, text: string): string {
  const trimmed = text.trim();
  return kind === "importantFiles" ? trimmed.replace(/\\/g, "/") : trimmed;
}

// Append one item. Returns false when the text is empty or already present.
export function addItem(state: CheckpointState, kind: ItemKind, text: string): boolean {
  const value = cleanItem(kind, text);
  if (!value || state[kind].includes(value)) return false;
  state[kind].push(value);
  if (kind === "importantFiles" && state.importantFiles.length > MAX_IMPORTANT_FILES) {
    state.importantFiles = state.importantFiles.slice(-MAX_IMPORTANT_FILES);
  }
  return true;
}

// Items are plain strings, so identity is (index, text). The sidebar can be
// stale relative to state.json (the MCP server writes it too); if the index no
// longer holds the same text, fall back to the first matching text, and give up
// rather than touch the wrong item.
function locate(list: string[], index: number, text: string): number {
  if (list[index] === text) return index;
  return list.indexOf(text);
}

// Replace (newText string) or remove (newText null) one item. Returns false
// when the item can't be found or the edit is empty.
export function changeItem(
  state: CheckpointState,
  kind: ItemKind,
  index: number,
  text: string,
  newText: string | null
): boolean {
  const list = state[kind];
  const i = locate(list, index, text);
  if (i < 0) return false;
  if (newText === null) {
    list.splice(i, 1);
    return true;
  }
  const trimmed = cleanItem(kind, newText);
  if (!trimmed) return false;
  list[i] = trimmed;
  return true;
}

// The safe way to mutate state: loads FRESH state and saves within the same
// tick, so a mutation never writes back a snapshot taken before an `await`
// (the extension's input boxes can sit open for minutes while the MCP server
// writes — a stale snapshot would silently erase everything Claude saved).
// The load happens after the cross-process lock is taken, so another process
// (extension vs MCP server) can't write between our read and our save.
// Returns the saved state, or null if there is no state to mutate. If fn
// returns false nothing is written and null is returned.
export function mutateState(
  root: string,
  fn: (state: CheckpointState) => void | boolean
): CheckpointState | null {
  if (!fs.existsSync(getStatePath(root))) return null;
  return withStateLock(root, () => {
    const fresh = loadState(root);
    if (!fresh) return null;
    if (fn(fresh) === false) return null;
    writeStateFile(root, fresh);
    return fresh;
  });
}

export function initState(root: string, taskGoal: string): CheckpointState {
  const state: CheckpointState = {
    version: 1,
    taskId: `task_${Date.now()}`,
    taskGoal,
    status: "active",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    constraints: [],
    nonGoals: [],
    notes: [],
    failedAttempts: [],
    importantFiles: [],
    checkpoints: [],
  };
  saveState(root, state);
  return state;
}
