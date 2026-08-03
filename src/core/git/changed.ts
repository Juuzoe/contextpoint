// Shared logic for building the "changed files" list, used by both the
// synchronous getGitContext and the async cache.
//
// `git diff --name-only HEAD` only reports tracked modifications, so a brand
// new file the user just created — often exactly what they're working on —
// would be invisible. We union it with untracked files
// (`git ls-files --others --exclude-standard`, which respects .gitignore) and
// drop Contextpoint's own artifacts so the tool never reports itself.

export const CHANGED_CMD = "git diff --name-only HEAD";
export const UNTRACKED_CMD = "git ls-files --others --exclude-standard";

export function buildChangedFiles(diffOut: string, untrackedOut: string): string[] {
  const merged = [
    ...(diffOut ? diffOut.split("\n") : []),
    ...(untrackedOut ? untrackedOut.split("\n") : []),
  ]
    .map((f) => f.trim())
    .filter(Boolean)
    .filter((f) => f !== "CLAUDE.md" && !f.startsWith(".contextpoint/"));

  // De-duplicate while preserving order.
  return [...new Set(merged)];
}
