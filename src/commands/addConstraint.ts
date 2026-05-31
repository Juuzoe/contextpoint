import * as vscode from "vscode";
import { loadState, saveState } from "../core/index";

export async function addConstraint(root: string, value?: string): Promise<void> {
  const state = loadState(root);
  if (!state) { vscode.window.showErrorMessage("No active task. Run Checkpoint: Start New Task first."); return; }

  const text = value ?? await vscode.window.showInputBox({
    prompt: "Add a constraint",
    placeHolder: "e.g. Do not rewrite the User model",
  });
  if (!text) return;

  state.constraints.push(text);
  saveState(root, state);
  vscode.window.showInformationMessage(`Constraint added`);
}
