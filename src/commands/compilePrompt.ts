import * as vscode from "vscode";
import { loadState, getGitContext, compile, formatTokens } from "../core/index";
import { writeClaudeMd } from "../core/claudeMd";
import { warnClaudeMd } from "./warnClaudeMd";
import { collectOpenFiles } from "./openFiles";

export interface LastCompile {
  beforeLines: number;
  afterLines: number;
  reductionPercent: number;
  promptTokens: number;
  at: string;
}

let lastCompile: LastCompile | null = null;

export function getLastCompile(): LastCompile | null {
  return lastCompile;
}

export async function compilePrompt(root: string, channel: vscode.OutputChannel): Promise<void> {
  const state = loadState(root);
  if (!state) { vscode.window.showErrorMessage("No active task. Run Contextpoint: Start New Task first."); return; }

  const git = getGitContext(root);
  const openFiles = collectOpenFiles();

  let budget = 0;
  try {
    budget = vscode.workspace.getConfiguration("contextpoint").get<number>("maxPromptTokens", 0) || 0;
  } catch {
    budget = 0;
  }
  const result = compile(state, git, openFiles, { budgetTokens: budget > 0 ? budget : 0 });

  // Show the prompt in a single reusable output view (never accumulates tabs)
  channel.clear();
  channel.appendLine(result.prompt);
  channel.show(true);

  // Copy to clipboard
  await vscode.env.clipboard.writeText(result.prompt);

  // Sync CLAUDE.md so Claude Code picks up the same context automatically.
  writeClaudeMd(root, state, git, warnClaudeMd);

  // Store last compile stats for the dashboard
  lastCompile = {
    beforeLines: result.beforeLines,
    afterLines: result.afterLines,
    reductionPercent: result.reductionPercent,
    promptTokens: result.promptTokens,
    at: new Date().toISOString(),
  };

  vscode.window.showInformationMessage(
    `Prompt compiled: ~${formatTokens(result.promptTokens)} tokens, ${result.afterLines} lines. It's on your clipboard.`
  );
}
