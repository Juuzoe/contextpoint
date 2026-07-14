import * as vscode from "vscode";
import { loadState, saveState, getGitContext } from "../core/index";
import { writeClaudeMd } from "../core/claudeMd";

export async function addNote(root: string, value?: string): Promise<void> {
  const state = loadState(root);
  if (!state) { vscode.window.showErrorMessage("No active task. Run Contextpoint: Start New Task first."); return; }

  const text = value ?? await vscode.window.showInputBox({
    prompt: "Add a note",
    placeHolder: "e.g. app/auth.py contains legacy helper functions",
  });
  if (!text) return;

  state.notes.push(text);
  saveState(root, state);
  writeClaudeMd(root, state, getGitContext(root));
  vscode.window.showInformationMessage(`Note added`);
}
