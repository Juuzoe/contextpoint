import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs";
import { resolveGitDir } from "./gitdir";

// Watches for branch changes by polling HEAD. VS Code's FileSystemWatcher
// does not reliably deliver events for paths inside .git/ (the recursive
// workspace watcher treats it specially), and in worktrees/submodules the
// real HEAD lives OUTSIDE the workspace entirely — so polling is the only
// mechanism that works everywhere. One stat every 2s is imperceptible.
const POLL_MS = 2000;

export function watchBranch(
  root: string,
  onBranchChange: (newBranch: string, oldBranch: string) => void
): vscode.Disposable {
  const gitDir = resolveGitDir(root);
  if (!gitDir) return { dispose: () => {} };
  const headPath = path.join(gitDir, "HEAD");
  if (!fs.existsSync(headPath)) return { dispose: () => {} };

  let lastBranch = readBranch(headPath);

  const handle = () => {
    const newBranch = readBranch(headPath);
    if (newBranch && newBranch !== lastBranch) {
      const old = lastBranch ?? "unknown";
      lastBranch = newBranch;
      onBranchChange(newBranch, old);
    }
  };

  fs.watchFile(headPath, { interval: POLL_MS }, handle);
  return { dispose: () => fs.unwatchFile(headPath, handle) };
}

function readBranch(headPath: string): string | null {
  try {
    const content = fs.readFileSync(headPath, "utf8").trim();
    if (content.startsWith("ref: refs/heads/")) {
      return content.replace("ref: refs/heads/", "");
    }
    return content.slice(0, 7);
  } catch {
    return null;
  }
}
