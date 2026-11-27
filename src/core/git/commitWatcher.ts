import * as vscode from "vscode";
import * as cp from "child_process";
import * as path from "path";
import * as fs from "fs";
import { resolveGitDir } from "./gitdir";

// Zero-typing progress journal: every git commit already carries the summary
// the user would have typed into "save snapshot" — capture it automatically.
// We poll .git/logs/HEAD (appended on every HEAD move): VS Code's
// FileSystemWatcher does not reliably fire for paths inside .git/, so
// polling (one stat every 2s) is the mechanism that works everywhere,
// including worktrees where the log file lives outside the workspace.
//
// A HEAD move is not a commit: checkouts, switches, pulls, fast-forwards and
// resets also land here. So we read the reflog lines appended since the last
// poll and only fire for entries whose action says a commit was made in this
// clone. Dedupe by hash lives in the caller.

const GIT_TIMEOUT_MS = 3000;
const POLL_MS = 2000;

// Reflog actions that mean "a new commit was created here". Anything else
// (checkout, pull, merge fast-forward, reset, rebase, branch, clone) just
// moved HEAD to a commit that already existed.
export function isLocalCommitEntry(message: string): boolean {
  // `git commit` writes "commit" or "commit (<kind>)": initial, amend, merge,
  // and cherry-pick/rebase when a conflict was resolved and committed by hand.
  if (/^commit( \([^)]*\))?:/.test(message)) return true;
  if (/^(cherry-pick|revert):/.test(message)) return true;
  // `git merge` that produced a merge commit (not a fast-forward).
  // `git pull` merges are logged as "pull: ..." and are excluded.
  if (/^merge [^:]*: Merge made by/.test(message)) return true;
  return false;
}

// Parses one reflog line: "<old> <new> <ident> <ts> <tz>\t<message>".
export function parseReflogLine(line: string): { newHash: string; message: string } | null {
  const tab = line.indexOf("\t");
  if (tab < 0) return null;
  const parts = line.slice(0, tab).split(" ");
  const newHash = parts[1];
  if (!newHash || !/^[0-9a-f]{7,64}$/.test(newHash) || /^0+$/.test(newHash)) return null;
  return { newHash, message: line.slice(tab + 1).trim() };
}

export function watchCommits(
  root: string,
  onCommit: (hash: string, message: string) => void
): vscode.Disposable {
  const gitDir = resolveGitDir(root);
  if (!gitDir) return { dispose: () => {} };
  const logPath = path.join(gitDir, "logs", "HEAD");
  if (!fs.existsSync(logPath)) return { dispose: () => {} };

  // Only entries appended after the watcher starts count.
  let offset = sizeOf(logPath);
  let checking = false;
  let disposed = false;

  const readNewLines = (): string[] => {
    const size = sizeOf(logPath);
    if (size < offset) {
      // Reflog was rewritten (expire/gc): resync without firing.
      offset = size;
      return [];
    }
    if (size === offset) return [];
    let chunk: string;
    try {
      const fd = fs.openSync(logPath, "r");
      try {
        const buf = Buffer.alloc(size - offset);
        fs.readSync(fd, buf, 0, buf.length, offset);
        chunk = buf.toString("utf8");
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return [];
    }
    // Leave a half-written trailing line for the next poll.
    const end = chunk.lastIndexOf("\n");
    if (end < 0) return [];
    offset += Buffer.byteLength(chunk.slice(0, end + 1), "utf8");
    return chunk.slice(0, end).split("\n");
  };

  const report = (fullHash: string, done: () => void) => {
    // The format string MUST be quoted: cp.exec goes through cmd.exe on
    // Windows, where an unquoted | is a shell pipe and silently breaks the
    // command. (Found live — the watcher polled fine but git never answered.)
    cp.exec(
      `git log -1 --pretty="%h|%s" ${fullHash}`,
      {
        cwd: root,
        timeout: GIT_TIMEOUT_MS,
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
      },
      (err, stdout) => {
        if (!err && !disposed) {
          const line = stdout.toString().trim();
          const sep = line.indexOf("|");
          if (sep >= 1) onCommit(line.slice(0, sep), line.slice(sep + 1).trim());
        }
        done();
      }
    );
  };

  const check = () => {
    if (checking || disposed) return;
    checking = true;
    const startOffset = offset;
    const hashes = readNewLines()
      .map(parseReflogLine)
      .filter((e): e is { newHash: string; message: string } => !!e && isLocalCommitEntry(e.message))
      .map((e) => e.newHash);
    const next = () => {
      const h = hashes.shift();
      if (h) return report(h, next);
      checking = false;
      // Catch entries appended while git was answering — but only if this
      // pass consumed something. A half-written line or an unreadable log
      // leaves offset where it was; re-checking then would recurse forever,
      // so leave it to the next poll.
      if (!disposed && offset !== startOffset && sizeOf(logPath) !== offset) check();
    };
    next();
  };

  fs.watchFile(logPath, { interval: POLL_MS }, check);
  return {
    dispose: () => {
      disposed = true;
      fs.unwatchFile(logPath, check);
    },
  };
}

function sizeOf(p: string): number {
  try {
    return fs.statSync(p).size;
  } catch {
    return 0;
  }
}
