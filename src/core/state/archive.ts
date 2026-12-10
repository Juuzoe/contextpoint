import fs from "fs";
import path from "path";
import { CheckpointState } from "./types";
import { archiveForNewTask, ArchiveResult, getStatePath, parseStateText, saveState } from "./store";

// Browsing and restoring the tasks archiveForNewTask copied to
// .contextpoint/archive/<taskId>-<ms>.json. The extension command, the
// sidebar and the MCP server all go through these two functions.

export type ArchivedTask = {
  // File name without ".json". Stable, unique, and safe to pass back in.
  id: string;
  taskGoal: string;
  status: CheckpointState["status"];
  createdAt: string;
  // When the task was archived (from the file name, else the file's mtime).
  archivedAt: string;
  branch?: string;
  constraints: number;
  notes: number;
  failedAttempts: number;
  checkpoints: number;
  lastCheckpoint?: string;
};

export type RestoreResult =
  | { ok: true; state: CheckpointState; previous: ArchiveResult }
  | { ok: false; error: string };

const ID_RE = /^[A-Za-z0-9_-]+$/;

// An archive file only counts as a task when it is a JSON object that names
// one (a string taskId or taskGoal). parseStateText alone fills defaults for
// anything object-shaped, so `{}` or `[]` would come back as a blank task.
function parseArchivedTask(text: string): CheckpointState | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.taskId !== "string" && typeof r.taskGoal !== "string") return null;
  return parseStateText(text);
}

export function getArchiveDir(root: string): string {
  return path.join(path.dirname(getStatePath(root)), "archive");
}

function archivedAtOf(id: string, file: string): string {
  const m = /-(\d{10,})$/.exec(id);
  if (m) {
    const d = new Date(Number(m[1]));
    if (!isNaN(d.getTime())) return d.toISOString();
  }
  try {
    return fs.statSync(file).mtime.toISOString();
  } catch {
    return new Date(0).toISOString();
  }
}

// Readable archived tasks, newest first. Unreadable files are left out.
export function listArchivedTasks(root: string): ArchivedTask[] {
  const dir = getArchiveDir(root);
  let names: string[];
  try {
    if (!fs.statSync(dir).isDirectory()) return [];
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }

  const out: ArchivedTask[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const id = name.slice(0, -".json".length);
    if (!ID_RE.test(id)) continue;
    const file = path.join(dir, name);
    let state: CheckpointState | null;
    try {
      state = parseArchivedTask(fs.readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    if (!state) continue;
    out.push({
      id,
      taskGoal: state.taskGoal,
      status: state.status,
      createdAt: state.createdAt,
      archivedAt: archivedAtOf(id, file),
      branch: state.branch ?? state.checkpoints.at(-1)?.branch,
      constraints: state.constraints.length,
      notes: state.notes.length,
      failedAttempts: state.failedAttempts.length,
      checkpoints: state.checkpoints.length,
      lastCheckpoint: state.checkpoints.at(-1)?.summary,
    });
  }
  return out.sort((a, b) => b.archivedAt.localeCompare(a.archivedAt) || b.id.localeCompare(a.id));
}

// One line per task, shared by the MCP list and messages.
export function describeArchivedTask(t: ArchivedTask): string {
  const counts = [
    `${t.constraints} constraint${t.constraints === 1 ? "" : "s"}`,
    `${t.notes} note${t.notes === 1 ? "" : "s"}`,
    `${t.failedAttempts} failed attempt${t.failedAttempts === 1 ? "" : "s"}`,
    `${t.checkpoints} snapshot${t.checkpoints === 1 ? "" : "s"}`,
  ].join(", ");
  const when = t.archivedAt.slice(0, 16).replace("T", " ");
  const branch = t.branch ? `, branch ${t.branch}` : "";
  return `"${t.taskGoal || "(untitled)"}" (${t.status}), archived ${when} UTC${branch}. ${counts}.`;
}

// Make an archived task the current one. The archive file is read and checked
// first; then the current state.json (if any) is archived by the same code
// startTask uses. If any step fails, state.json is left as it was. Once the
// restored task is saved its archive file is removed, so it isn't listed twice.
export function restoreArchivedTask(root: string, id: string): RestoreResult {
  const wanted = String(id ?? "").trim().replace(/\.json$/, "");
  if (!wanted || !ID_RE.test(wanted)) {
    return { ok: false, error: `No archived task with ID "${id}".` };
  }
  const file = path.join(getArchiveDir(root), `${wanted}.json`);

  let text: string;
  try {
    if (!fs.statSync(file).isFile()) throw new Error("not a file");
    text = fs.readFileSync(file, "utf8");
  } catch {
    return { ok: false, error: `No archived task with ID "${wanted}".` };
  }
  const state = parseArchivedTask(text);
  if (!state) {
    return { ok: false, error: `The archived task "${wanted}" can't be read, so the current task was left unchanged.` };
  }

  let previous: ArchiveResult;
  try {
    previous = archiveForNewTask(root);
  } catch (e) {
    return {
      ok: false,
      error: `Could not archive the current task, so it was left unchanged: ${e instanceof Error ? e.message : String(e)}`,
    };
  }

  try {
    saveState(root, state);
  } catch (e) {
    return {
      ok: false,
      error: `Could not write the restored task, so the current task was left unchanged: ${e instanceof Error ? e.message : String(e)}`,
    };
  }

  try { fs.unlinkSync(file); } catch { /* still listed; restoring again is harmless */ }
  return { ok: true, state, previous };
}
