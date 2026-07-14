import * as vscode from "vscode";
import { loadState, getGitContext, compile } from "../core/index";
import { writeClaudeMd } from "../core/claudeMd";

export interface LastCompile {
  beforeLines: number;
  afterLines: number;
  reductionPercent: number;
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

  // Open editor files give the AI extra context without the user listing them.
  const openFiles = vscode.workspace.textDocuments
    .filter((d) => !d.isUntitled && d.uri.scheme === "file")
    .map((d) => vscode.workspace.asRelativePath(d.uri))
    .filter((f) => !f.includes("node_modules"))
    .slice(0, 5);

  const result = compile(state, git, openFiles);

  // Show the prompt in a single reusable output view (never accumulates tabs)
  channel.clear();
  channel.appendLine(result.prompt);
  channel.show(true);

  // Copy to clipboard
  await vscode.env.clipboard.writeText(result.prompt);

  // Sync CLAUDE.md so Claude Code picks up the same context automatically.
  writeClaudeMd(root, state, git);

  // Store last compile stats for the dashboard
  lastCompile = {
    beforeLines: result.beforeLines,
    afterLines: result.afterLines,
    reductionPercent: result.reductionPercent,
    at: new Date().toISOString(),
  };

  // Show savings notification
  vscode.window.showInformationMessage(
    `Prompt compiled — ${result.beforeLines} → ${result.afterLines} lines (${result.reductionPercent}% smaller). Copied to clipboard.`
  );
}
