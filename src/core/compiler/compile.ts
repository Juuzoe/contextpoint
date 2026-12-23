import { CheckpointState, GitContext, CompileResult } from "../state/types";
import { estimateTokens } from "../tokens";

// The baseline is what re-explaining this context by hand actually costs: the
// state content itself plus the diff context a dev pastes alongside it. No
// invented constants — if there's little context, the honest saving is small.
function buildBaseline(state: CheckpointState, git: GitContext): string {
  return [
    `Task: ${state.taskGoal}`,
    `Branch: ${git.branch ?? "unknown"}`,
    state.constraints.map((c) => `Constraint: ${c}`).join("\n"),
    state.nonGoals.map((n) => `Non-goal: ${n}`).join("\n"),
    state.importantFiles.map((f) => `Key file: ${f}`).join("\n"),
    state.notes.map((n) => `Note: ${n}`).join("\n"),
    state.failedAttempts.map((f) => `Failed: ${f}`).join("\n"),
    git.changedFiles.map((f) => `File: ${f}`).join("\n"),
    git.diffStat,
  ]
    .filter(Boolean)
    .join("\n");
}

// Changed files are the one unbounded input (a rebase can leave hundreds).
// Cap them with an explicit elision line so the prompt stays compact and
// honest. Everything else is capped only when a token budget is set.
const MAX_CHANGED_FILES = 30;

export type CompileOptions = {
  // Optional ceiling (estimated tokens). 0/undefined = no trimming beyond
  // the changed-files cap; output format is unchanged.
  budgetTokens?: number;
};

function capList(items: string[], cap: number): string[] {
  if (items.length <= cap) return items;
  return [...items.slice(0, cap), `…and ${items.length - cap} more (ask if needed)`];
}

// Notes are saved oldest first, so the cap drops from the front: the newest
// ones stay, as in CLAUDE.md.
function capNotes(notes: string[], cap: number): string[] {
  if (notes.length <= cap) return notes;
  const dropped = notes.length - cap;
  return [...notes.slice(dropped), `…and ${dropped} earlier (ask if needed)`];
}

// The prompt can be read anywhere, so the time is given in UTC and says so.
// A timestamp that doesn't parse (hand-edited state) is passed through as is.
function utcStamp(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

// What a snapshot puts into the prompt when it is the latest one. The sidebar
// shows this same line for review. Empty when there is nothing to say.
export function snapshotLine(cp: { createdAt: string; summary: string }): string {
  // One line only: a multi-line summary must not start new prompt sections.
  const snapshot = [
    cp.createdAt ? utcStamp(cp.createdAt) : "",
    cp.summary.replace(/[\r\n]+/g, " ").trim(),
  ]
    .filter(Boolean)
    .join(" — ");
  return snapshot ? `- last checkpoint: ${snapshot}` : "";
}

function buildPrompt(
  state: CheckpointState,
  git: GitContext,
  openFiles: string[],
  budgetTokens: number
): { prompt: string; included: string[] } {
  // Assemble sections in priority order; when over budget, drop from the
  // back (lowest priority first). Task, constraints and failed attempts are
  // never cut — they're the reason this tool exists.
  const assemble = (caps: { notes: number; files: number; open: number }) => {
    const blocks: string[] = ["# contextpoint prompt"];
    const included: string[] = [];

    blocks.push(`## task\n${state.taskGoal}`);
    included.push("task");

    const lastCp = state.checkpoints.at(-1);
    const meta = [
      git.branch ? `- branch: ${git.branch}` : null,
      git.commit ? `- commit: ${git.commit}` : null,
      lastCp ? snapshotLine(lastCp) : null,
    ].filter(Boolean);

    if (meta.length) {
      blocks.push(`## verified state\n${meta.join("\n")}`);
      included.push("verified state");
    }

    if (state.constraints.length) {
      blocks.push(`## constraints\n${state.constraints.map((c) => `- ${c}`).join("\n")}`);
      included.push("constraints");
    }

    if (state.nonGoals.length) {
      blocks.push(`## non-goals\n${state.nonGoals.map((n) => `- ${n}`).join("\n")}`);
      included.push("non-goals");
    }

    if (state.importantFiles.length) {
      blocks.push(`## key files\n${state.importantFiles.map((f) => `- ${f}`).join("\n")}`);
      included.push("key files");
    }

    const files = capList(git.changedFiles, caps.files);
    if (files.length) {
      blocks.push(`## changed files\n${files.map((f) => `- ${f}`).join("\n")}`);
      included.push("changed files");
    }

    const open = openFiles.slice(0, caps.open);
    if (open.length) {
      blocks.push(`## open files\n${open.map((f) => `- ${f}`).join("\n")}`);
      included.push("open files");
    }

    if (state.failedAttempts.length) {
      blocks.push(
        `## failed attempts — do not repeat\n${state.failedAttempts.map((f) => `- ${f}`).join("\n")}`
      );
      included.push("failed attempts");
    }

    const notes = capNotes(state.notes, caps.notes);
    if (notes.length) {
      blocks.push(`## notes\n${notes.map((n) => `- ${n}`).join("\n")}`);
      included.push("notes");
    }

    blocks.push(
      `## instructions\nUse the context above as the source of truth.\nFocus only on the task. Do not redo completed work.\nAsk for the smallest specific file if you need more info.`
    );

    return { prompt: blocks.join("\n\n"), included };
  };

  let result = assemble({ notes: Infinity, files: MAX_CHANGED_FILES, open: 5 });
  if (budgetTokens > 0 && estimateTokens(result.prompt) > budgetTokens) {
    // Progressive trims, cheapest context first.
    const steps: Array<{ notes: number; files: number; open: number }> = [
      { notes: 10, files: 20, open: 3 },
      { notes: 5, files: 10, open: 0 },
      { notes: 0, files: 5, open: 0 },
    ];
    for (const caps of steps) {
      result = assemble(caps);
      if (estimateTokens(result.prompt) <= budgetTokens) break;
    }
  }
  return result;
}

export function compile(
  state: CheckpointState,
  git: GitContext,
  openFiles: string[] = [],
  opts: CompileOptions = {}
): CompileResult {
  const baseline = buildBaseline(state, git);
  const { prompt, included } = buildPrompt(state, git, openFiles, opts.budgetTokens ?? 0);

  const beforeLines = baseline.split("\n").length;
  const afterLines = prompt.split("\n").length;
  const reductionPercent = Math.max(0, Math.round((1 - afterLines / Math.max(beforeLines, 1)) * 100));

  return {
    prompt,
    beforeLines,
    afterLines,
    reductionPercent,
    includedSections: included,
    promptTokens: estimateTokens(prompt),
    baselineTokens: estimateTokens(baseline),
  };
}
