import * as vscode from "vscode";
import { loadState, saveState, getGitContext } from "../core/index";
import { writeClaudeMd } from "../core/claudeMd";

export async function addFailed(root: string, value?: string): Promise<void> {
  const state = loadState(root);
  if (!state) { vscode.window.showErrorMessage("No active task. Run Contextpoint: Start New Task first."); return; }

  const text = value ?? await vscode.window.showInputBox({
    prompt: "What failed? (AI will be told not to repeat this)",
    placeHolder: "e.g. Replacing login route broke session cookies",
  });
  if (!text) return;

  state.failedAttempts.push(text);
  saveState(root, state);
  writeClaudeMd(root, state, getGitContext(root));
  vscode.window.showInformationMessage(`Failed attempt recorded`);
}
