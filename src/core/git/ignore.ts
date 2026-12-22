import { execFile } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { decodeUtf8 } from "../text";

function listedInGitignore(current: string): boolean {
  return current
    .split(/\r?\n/)
    .some((l) => [".contextpoint", ".contextpoint/", "/.contextpoint", "/.contextpoint/"].includes(l.trim()));
}

// Append `.contextpoint/` to the repo's .gitignore unless it's already covered.
// On failure the file is left as it is and onProblem gets a sentence to show.
export function ensureGitignored(root: string, onProblem: (message: string) => void): void {
  try {
    const file = path.join(root, ".gitignore");
    const bytes = fs.existsSync(file) ? fs.readFileSync(file) : Buffer.alloc(0);
    if (listedInGitignore(bytes.toString("utf8"))) return;
    const current = decodeUtf8(bytes);
    const sep = current === "" || current.endsWith("\n") ? "" : "\n";
    fs.writeFileSync(file, `${current}${sep}.contextpoint/\n`);
  } catch (e) {
    onProblem(
      `Contextpoint couldn't update .gitignore, so it left the file unchanged: ${e instanceof Error ? e.message : String(e)}`
    );
  }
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
