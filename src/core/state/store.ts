import fs from "fs";
import path from "path";
import { CheckpointState, SavedCheckpoint } from "./types";

const DIR = ".contextpoint";
const STATE_FILE = "state.json";
const ARCHIVE_DIR = "archive";

// state.json and CLAUDE.md grow forever without a cap; the last 25 snapshots
// are more history than any resume needs.
const MAX_CHECKPOINTS = 25;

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
      id: typeof c.id === "string" ? c.id : `cp_${Date.now()}`,
      createdAt: typeof c.createdAt === "string" ? c.createdAt : new Date().toISOString(),
      branch: typeof c.branch === "string" ? c.branch : undefined,
      commit: typeof c.commit === "string" ? c.commit : undefined,
      changedFiles: strArr(c.changedFiles),
      summary: typeof c.summary === "string" ? c.summary : "checkpoint",
      autoDetected: c.autoDetected === true ? true : undefined,
    }));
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

// Write to a sibling temp file, fsync, and rename over the target. rename(2)
// is atomic on the same filesystem and the fsync means a power loss right
// after the rename can't leave an empty file behind.
export function saveState(root: string, state: CheckpointState): void {
  const dir = path.join(root, DIR);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  state.updatedAt = new Date().toISOString();
  if (state.checkpoints.length > MAX_CHECKPOINTS) {
    state.checkpoints = state.checkpoints.slice(-MAX_CHECKPOINTS);
  }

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
// Returns the saved state, or null if there is no state to mutate.
export function mutateState(
  root: string,
  fn: (state: CheckpointState) => void
): CheckpointState | null {
  const fresh = loadState(root);
  if (!fresh) return null;
  fn(fresh);
  saveState(root, fresh);
  return fresh;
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
