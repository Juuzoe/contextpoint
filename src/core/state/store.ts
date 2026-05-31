import fs from "fs";
import path from "path";
import { CheckpointState } from "./types";

const DIR = ".checkpoint";
const STATE_FILE = "state.json";

export function getStatePath(root: string) {
  return path.join(root, DIR, STATE_FILE);
}

export function loadState(root: string): CheckpointState | null {
  const p = getStatePath(root);
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

export function saveState(root: string, state: CheckpointState): void {
  const dir = path.join(root, DIR);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  state.updatedAt = new Date().toISOString();
  fs.writeFileSync(getStatePath(root), JSON.stringify(state, null, 2));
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
