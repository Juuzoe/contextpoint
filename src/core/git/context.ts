import { execSync, exec } from "child_process";
import { GitContext } from "../state/types";
import { CHANGED_CMD, UNTRACKED_CMD, DIFFSTAT_CMD, STAGED_CMD, buildChangedFiles } from "./changed";
import { readBranchFromHead } from "./gitdir";

// getGitContext is called for deliberate actions (send, save snapshot, MCP
// tools). A git command that blocks (credential prompt, slow network remote,
// pathological repo) must not freeze the extension host, so cap wall time and
// output size and never let git open an interactive prompt. The sidebar render
// path does NOT use this — it uses the async cache in ./cache.
const GIT_TIMEOUT_MS = 3000;
const GIT_MAX_BUFFER = 8 * 1024 * 1024;

function run(cmd: string, cwd: string): string {
  try {
    return execSync(cmd, {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER,
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
    })
      .toString()
      .trim();
  } catch {
    return "";
  }
}

export function getGitContext(root: string, extraIgnore: string[] = []): GitContext {
  // rev-parse fails on an unborn repo (git init, no commits yet), but HEAD
  // still names the branch symbolically — read it directly so a fresh repo
  // shows "main", not "no git".
  const branch = run("git rev-parse --abbrev-ref HEAD", root) || readBranchFromHead(root) || "no git";
  const commit = run("git rev-parse --short HEAD", root) || "no commit";

  // Unborn HEAD also breaks `diff HEAD`; staged files are the tracked
  // changes that exist before the first commit.
  const tracked = commit === "no commit" ? run(STAGED_CMD, root) : run(CHANGED_CMD, root);
  const changedFiles = buildChangedFiles(tracked, run(UNTRACKED_CMD, root), extraIgnore);
  const diffStat = commit === "no commit" ? "" : run(DIFFSTAT_CMD, root);
  return { branch, commit, changedFiles, diffStat };
}

function runAsync(cmd: string, cwd: string): Promise<string> {
  return new Promise<string>((resolve) => {
    exec(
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
    // exec can also throw before starting git; treat that like a failed command.
  }).catch(() => "");
}

export async function getGitContextAsync(root: string): Promise<GitContext> {
  const [branch, commit, changed, staged, untracked, diffStat] = await Promise.all([
    runAsync("git rev-parse --abbrev-ref HEAD", root),
    runAsync("git rev-parse --short HEAD", root),
    runAsync(CHANGED_CMD, root),
    runAsync(STAGED_CMD, root),
    runAsync(UNTRACKED_CMD, root),
    runAsync(DIFFSTAT_CMD, root),
  ]);
  // Unborn repo: no HEAD to diff against, so mirror getGitContext.
  return {
    branch: branch || readBranchFromHead(root) || "no git",
    commit: commit || "no commit",
    changedFiles: buildChangedFiles(commit ? changed : staged, untracked),
    diffStat: commit ? diffStat : "",
  };
}

export type AutoContext = {
  suggestedTask: string;
  changedFiles: string[];
  importantFiles: string[];
  branch: string;
  commit: string;
};

export function getAutoContext(root: string): AutoContext {
  return buildAutoContext(getGitContext(root), run("git log --oneline -1", root));
}

// Same result as getAutoContext, but git runs off the event loop, in parallel.
// Used by first-run activation so a slow git launch (antivirus) can't stall it.
export async function getAutoContextAsync(root: string): Promise<AutoContext> {
  const [git, log] = await Promise.all([
    getGitContextAsync(root),
    runAsync("git log --oneline -1", root),
  ]);
  return buildAutoContext(git, log);
}

// Shared by the sync and async paths: git context plus the last commit.
function buildAutoContext(git: GitContext, logRaw: string): AutoContext {
  // Last 5 recently modified files seed importantFiles (skip the noise
  // roll-up entry, which isn't a real file).
  const realFiles = git.changedFiles.filter((f) => !f.startsWith("(+"));
  const importantFiles = realFiles.slice(0, 5);

  // Most recent commit message drives the suggested task.
  const firstLine = logRaw.split("\n").filter(Boolean)[0] ?? "";

  // No commits at all → no suggestion.
  let suggestedTask = "";
  if (firstLine) {
    // Strip the leading short hash, then any conventional-commit prefix —
    // including scoped/breaking forms like "fix(auth)!:".
    let msg = firstLine.replace(/^[0-9a-f]+\s+/i, "").trim();
    msg = msg.replace(/^\w+(\([^)]*\))?!?\s*:\s*/, "").trim();
    if (msg.length) msg = msg.charAt(0).toUpperCase() + msg.slice(1);

    // Too short, or just a number → fall back to the first changed file.
    if (msg.length < 8 || /^\d+$/.test(msg)) {
      suggestedTask = realFiles[0] ? `working on ${realFiles[0]}` : "";
    } else {
      suggestedTask = msg;
    }
  }

  return {
    suggestedTask,
    changedFiles: git.changedFiles,
    importantFiles,
    branch: git.branch ?? "no git",
    commit: git.commit ?? "no commit",
  };
}

// What happened since a given commit — powers the MCP resume tool. Capped
// output so a thousand-commit gap can't blow up a prompt.
export function getDiffSince(
  root: string,
  sinceCommit: string
): { commits: string[]; files: string[] } {
  const safe = /^[0-9a-f]{4,40}$/i.test(sinceCommit) ? sinceCommit : "";
  if (!safe) return { commits: [], files: [] };
  const logRaw = run(`git -c core.quotepath=off log --oneline ${safe}..HEAD`, root);
  const filesRaw = run(`git -c core.quotepath=off diff --name-status ${safe}..HEAD`, root);
  const cap = (arr: string[], n: number) =>
    arr.length > n ? [...arr.slice(0, n), `…and ${arr.length - n} more`] : arr;
  return {
    commits: cap(logRaw ? logRaw.split("\n").filter(Boolean) : [], 20),
    files: cap(filesRaw ? filesRaw.split("\n").filter(Boolean) : [], 30),
  };
}
