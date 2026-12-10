import { execFile } from "child_process";
import * as fs from "fs";
import * as path from "path";

function listedInGitignore(current: string): boolean {
  return current
    .split(/\r?\n/)
    .some((l) => [".contextpoint", ".contextpoint/", "/.contextpoint", "/.contextpoint/"].includes(l.trim()));
}

// Append `.contextpoint/` to the repo's .gitignore unless it's already covered.
export function ensureGitignored(root: string): void {
  const file = path.join(root, ".gitignore");
  const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  if (listedInGitignore(current)) return;
  const sep = current === "" || current.endsWith("\n") ? "" : "\n";
  fs.writeFileSync(file, `${current}${sep}.contextpoint/\n`);
}

// True only inside a repo where neither .gitignore nor any other Git ignore
// rule covers the state folder. False outside a repo or if Git can't answer.
export function needsGitignore(root: string): Promise<boolean> {
  try {
    const file = path.join(root, ".gitignore");
    if (fs.existsSync(file) && listedInGitignore(fs.readFileSync(file, "utf8"))) {
      return Promise.resolve(false);
    }
  } catch {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    // Exit code 1 means "not ignored". --no-index judges the rules alone.
    execFile(
      "git",
      ["check-ignore", "-q", "--no-index", ".contextpoint/state.json"],
      { cwd: root, timeout: 3000, windowsHide: true },
      (err) => resolve(err?.code === 1)
    );
  });
}
