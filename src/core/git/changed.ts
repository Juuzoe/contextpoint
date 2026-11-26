// Shared logic for building the "changed files" list, used by both the
// synchronous getGitContext and the async cache.
//
// `git diff --name-only HEAD` only reports tracked modifications, so a brand
// new file the user just created — often exactly what they're working on —
// would be invisible. We union it with untracked files
// (`git ls-files --others --exclude-standard`, which respects .gitignore) and
// drop Contextpoint's own artifacts so the tool never reports itself.
//
// `-c core.quotepath=off` everywhere: with git's default quotepath, any
// non-ASCII filename (привет.txt, résumé.md) comes back as quoted octal
// escapes ("\320\277...") and would flow garbled into prompts and CLAUDE.md.

export const CHANGED_CMD = "git -c core.quotepath=off diff --name-only HEAD";
export const UNTRACKED_CMD = "git -c core.quotepath=off ls-files --others --exclude-standard";
export const DIFFSTAT_CMD = "git -c core.quotepath=off diff --stat HEAD";
// Unborn repos (no commits yet) have no HEAD to diff against; staged files
// are the only "tracked changes" that exist.
export const STAGED_CMD = "git -c core.quotepath=off diff --name-only --cached";

// Generated/lockfile noise: pure negative signal in a context prompt. Listing
// package-lock.json invites the model to go read a 20k-token lockfile.
const NOISE_PATTERNS: RegExp[] = [
  /(^|\/)package-lock\.json$/i,
  /(^|\/)yarn\.lock$/i,
  /(^|\/)pnpm-lock\.yaml$/i,
  /(^|\/)Cargo\.lock$/i,
  /(^|\/)composer\.lock$/i,
  /(^|\/)Gemfile\.lock$/i,
  /(^|\/)poetry\.lock$/i,
  /(^|\/)go\.sum$/i,
  /\.min\.(js|css)$/i,
  /\.(map|snap)$/i,
  /(^|\/)(dist|build|out|\.next|\.nuxt|coverage|__pycache__)\//i,
  /\.(png|jpg|jpeg|gif|ico|webp|woff2?|ttf|eot|pdf|zip|exe|dll|vsix)$/i,
];

export function isNoiseFile(f: string): boolean {
  return NOISE_PATTERNS.some((re) => re.test(f));
}

export function buildChangedFiles(
  diffOut: string,
  untrackedOut: string,
  extraIgnore: string[] = []
): string[] {
  const merged = [
    ...(diffOut ? diffOut.split("\n") : []),
    ...(untrackedOut ? untrackedOut.split("\n") : []),
  ]
    .map((f) => f.trim())
    // Defensively unquote anything git still wrapped in quotes.
    .map((f) => (f.startsWith('"') && f.endsWith('"') ? f.slice(1, -1) : f))
    .filter(Boolean)
    .filter((f) => f !== "CLAUDE.md" && !f.startsWith(".contextpoint/") && f !== ".mcp.json");

  // De-duplicate while preserving order.
  const unique = [...new Set(merged)];

  const extra = extraIgnore.filter(Boolean);
  const isExtraIgnored = (f: string) => extra.some((pat) => f.includes(pat));

  const signal: string[] = [];
  let noise = 0;
  for (const f of unique) {
    if (isNoiseFile(f) || isExtraIgnored(f)) noise++;
    else signal.push(f);
  }
  // Collapse noise into one honest trailing entry instead of dropping it
  // silently — the list stays a plain bullet list, format unchanged.
  if (noise > 0) signal.push(`(+${noise} lockfile/generated file${noise === 1 ? "" : "s"})`);
  return signal;
}
