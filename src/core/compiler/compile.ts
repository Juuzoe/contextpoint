import { CheckpointState, GitContext, CompileResult } from "../state/types";

function buildPrompt(
  state: CheckpointState,
  git: GitContext,
  openFiles: string[]
): { prompt: string; included: string[] } {
  const blocks: string[] = ["# contextpoint prompt"];
  const included: string[] = [];

  blocks.push(`## task\n${state.taskGoal}`);
  included.push("task");

  const meta = [
    git.branch ? `- branch: ${git.branch}` : null,
    git.commit ? `- commit: ${git.commit}` : null,
    state.checkpoints.length
      ? `- last checkpoint: ${state.checkpoints.at(-1)!.createdAt.slice(11, 16)}`
      : null,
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

  if (git.changedFiles.length) {
    blocks.push(`## changed files\n${git.changedFiles.map((f) => `- ${f}`).join("\n")}`);
    included.push("changed files");
  }

  if (openFiles.length) {
    blocks.push(`## open files\n${openFiles.map((f) => `- ${f}`).join("\n")}`);
    included.push("open files");
  }

  if (state.failedAttempts.length) {
    blocks.push(
      `## failed attempts — do not repeat\n${state.failedAttempts.map((f) => `- ${f}`).join("\n")}`
    );
    included.push("failed attempts");
  }

  if (state.notes.length) {
    blocks.push(`## notes\n${state.notes.map((n) => `- ${n}`).join("\n")}`);
    included.push("notes");
  }

  blocks.push(
    `## instructions\nUse the context above as the source of truth.\nFocus only on the task. Do not redo completed work.\nAsk for the smallest specific file if you need more info.`
  );

  return { prompt: blocks.join("\n\n"), included };
}

export function compile(state: CheckpointState, git: GitContext, openFiles: string[] = []): CompileResult {
  const { prompt, included } = buildPrompt(state, git, openFiles);

  const afterLines = prompt.split("\n").length;

  return { prompt, afterLines, includedSections: included };
}
