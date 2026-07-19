import { execSync } from "child_process";
import { GitContext } from "../state/types";
import { CHANGED_CMD, UNTRACKED_CMD, buildChangedFiles } from "./changed";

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

export function getGitContext(root: string): GitContext {
  const branch = run("git rev-parse --abbrev-ref HEAD", root) || "no git";
  const commit = run("git rev-parse --short HEAD", root) || "no commit";
  const changedFiles = buildChangedFiles(run(CHANGED_CMD, root), run(UNTRACKED_CMD, root));
  const diffStat = run("git diff --stat HEAD", root);
  return { branch, commit, changedFiles, diffStat };
}

export function getAutoContext(root: string): {
  suggestedTask: string;
  changedFiles: string[];
  importantFiles: string[];
  branch: string;
  commit: string;
} {
  const branch = run("git rev-parse --abbrev-ref HEAD", root) || "no git";
  const commit = run("git rev-parse --short HEAD", root) || "no commit";

  const changedRaw = run("git diff --name-only HEAD", root);
  const changedFiles = changedRaw ? changedRaw.split("\n").filter(Boolean) : [];
  // Last 5 recently modified files seed importantFiles.
  const importantFiles = changedFiles.slice(0, 5);

  // Last 3 commit messages; most recent drives the suggested task.
  const logRaw = run("git log --oneline -3", root);
  const logLines = logRaw ? logRaw.split("\n").filter(Boolean) : [];
  const firstLine = logLines[0] ?? "";

  // No commits at all → no suggestion.
  let suggestedTask = "";
  if (firstLine) {
    // Strip the leading short hash, then any conventional-commit prefix.
    let msg = firstLine.replace(/^[0-9a-f]+\s+/i, "").trim();
    msg = msg.replace(/^(fix|feat|chore|refactor|wip|update)\s*:\s*/i, "").trim();
    if (msg.length) msg = msg.charAt(0).toUpperCase() + msg.slice(1);

    // Too short, or just a number → fall back to the first changed file.
    if (msg.length < 8 || /^\d+$/.test(msg)) {
      suggestedTask = changedFiles[0] ? `working on ${changedFiles[0]}` : "";
    } else {
      suggestedTask = msg;
    }
  }

  return { suggestedTask, changedFiles, importantFiles, branch, commit };
}
