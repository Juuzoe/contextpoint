import * as fs from "fs";
import * as path from "path";

// In a normal clone, <root>/.git is a directory. In a linked worktree or a
// submodule, .git is a FILE containing "gitdir: <path>" — every direct read
// of .git/HEAD silently breaks there (branch shows "no git", the branch
// watcher never fires). Resolve the real git dir once and cheaply.
export function resolveGitDir(root: string): string | null {
  const dotGit = path.join(root, ".git");
  let st: fs.Stats;
  try {
    st = fs.statSync(dotGit);
  } catch {
    return null;
  }
  if (st.isDirectory()) return dotGit;

  try {
    const content = fs.readFileSync(dotGit, "utf8").trim();
    const m = /^gitdir:\s*(.+)$/m.exec(content);
    if (!m) return null;
    const target = m[1].trim();
    return path.isAbsolute(target) ? target : path.resolve(root, target);
  } catch {
    return null;
  }
}

// Path to the HEAD file for this checkout (worktree-aware), or null.
export function resolveHeadPath(root: string): string | null {
  const gitDir = resolveGitDir(root);
  if (!gitDir) return null;
  const head = path.join(gitDir, "HEAD");
  return fs.existsSync(head) ? head : null;
}

// Reads the current branch straight from HEAD — no subprocess. Returns the
// branch name, a short hash for detached HEAD, or null when not a repo.
export function readBranchFromHead(root: string): string | null {
  const headPath = resolveHeadPath(root);
  if (!headPath) return null;
  try {
    const content = fs.readFileSync(headPath, "utf8").trim();
    if (content.startsWith("ref: refs/heads/")) {
      return content.slice("ref: refs/heads/".length);
    }
    return content.slice(0, 7) || null;
  } catch {
    return null;
  }
}
