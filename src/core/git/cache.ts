import * as cp from "child_process";
import * as path from "path";
import { GitContext } from "../state/types";
import { CHANGED_CMD, UNTRACKED_CMD, DIFFSTAT_CMD, STAGED_CMD, buildChangedFiles } from "./changed";
import { readBranchFromHead } from "./gitdir";

// The sidebar re-renders often, and shelling out to git on every render used
// to spawn 4+ subprocesses synchronously on the extension-host main thread.
// On machines where each git.exe launch is slow (antivirus scanning every
// spawn, slow disk, networked repo) that turned a redraw into seconds, and a
// startup into minutes.
//
// This cache keeps render subprocess-free:
//   - the branch comes from a direct read of HEAD (worktree-aware, no git
//     process),
//   - changed files come from an in-memory cache refreshed asynchronously,
//   - the async refresh runs all git commands in parallel and never blocks
//     the event loop.

const GIT_TIMEOUT_MS = 3000;
const GIT_MAX_BUFFER = 8 * 1024 * 1024;

const cache = new Map<string, GitContext>();
const inflight = new Set<string>();
// A refresh requested while one is already running must not be dropped — it
// may have been triggered by newer git state (e.g. mid-checkout). Remember it
// and run once more when the current pass lands.
const rerun = new Map<string, () => void>();

// For each root: a changedFiles entry -> the file(s) it stands for, relative to
// root with "/" separators.
const locations = new Map<string, Map<string, Set<string>>>();

export function getChangedFilePaths(root: string, entry: string): string[] {
  return [...(locations.get(root)?.get(entry) ?? [])];
}

export function isChangedFilePath(root: string, file: string): boolean {
  return [...(locations.get(root)?.values() ?? [])].some((files) => files.has(file));
}

const ESCAPES: Record<string, string> = { a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };

// Git wraps a name holding quotes, backslashes or control characters in quotes
// and C-escapes it, even with core.quotepath=off.
function unquote(line: string): string {
  if (!(line.startsWith('"') && line.endsWith('"'))) return line;
  return line
    .slice(1, -1)
    .replace(/\\([0-7]{3}|.)/g, (_, c: string) =>
      c.length === 3 ? String.fromCharCode(parseInt(c, 8)) : ESCAPES[c] ?? c
    );
}

// `base` is the directory git's output is relative to.
function addLocations(into: Map<string, Set<string>>, output: string, root: string, base: string): void {
  for (const raw of output.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    // Same shape buildChangedFiles gives the entry.
    const entry = line.startsWith('"') && line.endsWith('"') ? line.slice(1, -1) : line;
    const file = path.relative(root, path.resolve(base, unquote(line))).split(path.sep).join("/");
    into.set(entry, (into.get(entry) ?? new Set<string>()).add(file));
  }
}

export function readBranchFast(root: string): string {
  return readBranchFromHead(root) ?? "no git";
}

// Synchronous, subprocess-free. Safe to call on every render.
export function getCachedGit(root: string): GitContext {
  const c = cache.get(root);
  if (c) return c;
  // First paint before any refresh has landed: branch from the HEAD file,
  // empty changed-files (they fill in when refreshGit completes).
  return { branch: readBranchFast(root), commit: "", changedFiles: [], diffStat: "" };
}

function execAsync(cmd: string, cwd: string): Promise<string> {
  return new Promise((resolve) => {
    cp.exec(
      cmd,
      {
        cwd,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: GIT_MAX_BUFFER,
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
      },
      (err, stdout) => resolve(err ? "" : stdout.toString().trim())
    );
  });
}

// Refreshes the cache off the main thread, running git commands in parallel.
// Calls onDone once fresh data has landed AND differs from what was cached.
// Concurrent requests coalesce: at most one extra pass runs after the current
// one, so the cache always converges to the latest git state.
export function refreshGit(root: string, onDone: () => void): void {
  if (inflight.has(root)) {
    rerun.set(root, onDone);
    return;
  }
  inflight.add(root);

  (async () => {
    const [branch, commit, changed, staged, untracked, diffStat, cdup] = await Promise.all([
      execAsync("git rev-parse --abbrev-ref HEAD", root),
      execAsync("git rev-parse --short HEAD", root),
      execAsync(CHANGED_CMD, root),
      execAsync(STAGED_CMD, root),
      execAsync(UNTRACKED_CMD, root),
      execAsync(DIFFSTAT_CMD, root),
      // The way up to the top of the repo; empty when root is the top.
      execAsync("git rev-parse --show-cdup", root),
    ]);

    const unborn = !commit;
    const next: GitContext = {
      branch: branch || readBranchFast(root),
      commit: commit || "no commit",
      changedFiles: buildChangedFiles(unborn ? staged : changed, untracked),
      diffStat: unborn ? "" : diffStat,
    };

    // Diffs name files from the top of the repo, ls-files from root.
    const found = new Map<string, Set<string>>();
    addLocations(found, unborn ? staged : changed, root, path.resolve(root, cdup));
    addLocations(found, untracked, root, root);

    const shown = (map: Map<string, Set<string>> | undefined) =>
      JSON.stringify([...(map ?? [])].map(([entry, files]) => [entry, [...files]]));
    const prev = cache.get(root);
    const moved = shown(locations.get(root)) !== shown(found);
    cache.set(root, next);
    locations.set(root, found);
    inflight.delete(root);

    // Only re-render if something the UI shows actually changed.
    if (!prev || moved || JSON.stringify(prev) !== JSON.stringify(next)) onDone();

    const queued = rerun.get(root);
    if (queued) {
      rerun.delete(root);
      refreshGit(root, queued);
    }
  })().catch(() => {
    inflight.delete(root);
    rerun.delete(root);
  });
}
