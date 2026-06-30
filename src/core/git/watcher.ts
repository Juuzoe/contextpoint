import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs";

export function watchBranch(
  root: string,
  onBranchChange: (newBranch: string, oldBranch: string) => void
): vscode.Disposable {
  const headPath = path.join(root, ".git", "HEAD");
  if (!fs.existsSync(headPath)) return { dispose: () => {} };

  let lastBranch = readBranch(headPath);

  const watcher = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(root, ".git/HEAD")
  );

  const handle = () => {
    const newBranch = readBranch(headPath);
    if (newBranch && newBranch !== lastBranch) {
      const old = lastBranch ?? "unknown";
      lastBranch = newBranch;
      onBranchChange(newBranch, old);
    }
  };

  watcher.onDidChange(handle);
  watcher.onDidCreate(handle);

  return watcher;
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
