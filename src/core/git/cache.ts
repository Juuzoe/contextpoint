import * as cp from "child_process";
import * as fs from "fs";
import * as path from "path";
import { GitContext } from "../state/types";
import { CHANGED_CMD, UNTRACKED_CMD, buildChangedFiles } from "./changed";

// The sidebar re-renders often, and shelling out to git on every render used
// to spawn 4+ subprocesses synchronously on the extension-host main thread.
// On machines where each git.exe launch is slow (antivirus scanning every
// spawn, slow disk, networked repo) that turned a redraw into seconds, and a
// startup into minutes.
//
// This cache keeps render subprocess-free:
//   - the branch comes from a direct read of .git/HEAD (no git process),
//   - changed files come from an in-memory cache refreshed asynchronously,
//   - the async refresh runs all git commands in parallel and never blocks
//     the event loop.

const GIT_TIMEOUT_MS = 3000;
const GIT_MAX_BUFFER = 8 * 1024 * 1024;

const cache = new Map<string, GitContext>();
const inflight = new Set<string>();

export function readBranchFast(root: string): string {
  try {
    const head = fs.readFileSync(path.join(root, ".git", "HEAD"), "utf8").trim();
    if (head.startsWith("ref: refs/heads/")) {
      return head.slice("ref: refs/heads/".length);
    }
    return head.slice(0, 7) || "no git";
  } catch {
    return "no git";
  }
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
// Calls onDone once when fresh data has landed (so the caller can re-render).
// De-duplicated per root: a refresh already in flight is not restarted.
export function refreshGit(root: string, onDone: () => void): void {
  if (inflight.has(root)) return;
  inflight.add(root);

  (async () => {
    const [branch, commit, changed, untracked, diffStat] = await Promise.all([
      execAsync("git rev-parse --abbrev-ref HEAD", root),
      execAsync("git rev-parse --short HEAD", root),
      execAsync(CHANGED_CMD, root),
      execAsync(UNTRACKED_CMD, root),
      execAsync("git diff --stat HEAD", root),
    ]);

    const next: GitContext = {
      branch: branch || "no git",
      commit: commit || "no commit",
      changedFiles: buildChangedFiles(changed, untracked),
      diffStat,
    };

    const prev = cache.get(root);
    cache.set(root, next);
    inflight.delete(root);

    // Only re-render if something the UI shows actually changed.
    if (!prev || JSON.stringify(prev) !== JSON.stringify(next)) onDone();
  })().catch(() => {
    inflight.delete(root);
  });
}
