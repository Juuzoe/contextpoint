import * as vscode from "vscode";
import * as cp from "child_process";
import * as path from "path";
import * as fs from "fs";
import { resolveGitDir } from "./gitdir";

// Zero-typing progress journal: every git commit already carries the summary
// the user would have typed into "save snapshot" — capture it automatically.
// We poll .git/logs/HEAD (appended on every commit, merge, rebase step): VS
// Code's FileSystemWatcher does not reliably fire for paths inside .git/, so
// polling (one stat every 2s) is the mechanism that works everywhere,
// including worktrees where the log file lives outside the workspace.
//
// Dedupe lives in the caller (by commit hash) so amends/rebases don't
// double-record; here we only dedupe against the previously seen tip.

const GIT_TIMEOUT_MS = 3000;
const POLL_MS = 2000;

export function watchCommits(
  root: string,
  onCommit: (hash: string, message: string) => void
): vscode.Disposable {
  const gitDir = resolveGitDir(root);
  if (!gitDir) return { dispose: () => {} };
  const logPath = path.join(gitDir, "logs", "HEAD");
  if (!fs.existsSync(logPath)) return { dispose: () => {} };

  let lastSeenHash = "";
  let checking = false;

  const check = () => {
    if (checking) return;
    checking = true;
    // The format string MUST be quoted: cp.exec goes through cmd.exe on
    // Windows, where an unquoted | is a shell pipe and silently breaks the
    // command. (Found live — the watcher polled fine but git never answered.)
    cp.exec(
      'git log -1 --pretty="%h|%s"',
      {
        cwd: root,
        timeout: GIT_TIMEOUT_MS,
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
      },
      (err, stdout) => {
        checking = false;
        if (err) return;
        const line = stdout.toString().trim();
        const sep = line.indexOf("|");
        if (sep < 1) return;
        const hash = line.slice(0, sep);
        const message = line.slice(sep + 1).trim();
        if (!hash || hash === lastSeenHash) return;
        const isFirst = lastSeenHash === "";
        lastSeenHash = hash;
        // Skip the commit that already existed when the watcher started.
        if (!isFirst) onCommit(hash, message);
      }
    );
  };

  // Seed lastSeenHash with the current tip so only NEW commits fire.
  check();

  fs.watchFile(logPath, { interval: POLL_MS }, check);
  return { dispose: () => fs.unwatchFile(logPath, check) };
}
