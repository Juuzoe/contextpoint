import fs from "fs";
import path from "path";
import { CheckpointState } from "./types";

const DIR = ".contextpoint";
const STATE_FILE = "state.json";

export function getStatePath(root: string) {
  return path.join(root, DIR, STATE_FILE);
}

function arr<T>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

// A corrupt or hand-edited state.json must never take the extension down.
// Bad JSON reads as "no state" (the UI then offers to start a task), and any
// missing collection is normalised to [] so callers can always .push().
export function loadState(root: string): CheckpointState | null {
  const p = getStatePath(root);
  if (!fs.existsSync(p)) return null;

  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;

  const s = raw as Partial<CheckpointState>;
  return {
    version: s.version ?? 1,
    taskId: s.taskId ?? `task_${Date.now()}`,
    taskGoal: s.taskGoal ?? "",
    status: s.status ?? "active",
    createdAt: s.createdAt ?? new Date().toISOString(),
    updatedAt: s.updatedAt ?? new Date().toISOString(),
    branch: s.branch,
    lastCommit: s.lastCommit,
    autoDetected: s.autoDetected,
    constraints: arr(s.constraints),
    nonGoals: arr(s.nonGoals),
    notes: arr(s.notes),
    failedAttempts: arr(s.failedAttempts),
    importantFiles: arr(s.importantFiles),
    checkpoints: arr(s.checkpoints),
  };
}

// Write to a sibling temp file and rename over the target. rename(2) is atomic
// on the same filesystem, so a crash mid-write can never leave a half-written
// state.json — the user's task, constraints and failed attempts survive.
export function saveState(root: string, state: CheckpointState): void {
  const dir = path.join(root, DIR);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  state.updatedAt = new Date().toISOString();

  const target = getStatePath(root);
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, target);
  } catch (e) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* best effort */ }
    throw e;
  }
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
