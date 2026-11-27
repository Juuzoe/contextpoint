import * as vscode from "vscode";
import { loadState, saveState, mutateState, getGitContext } from "../core/index";
import { addItem, changeItem, ItemKind } from "../core/state/store";
import { writeClaudeMd } from "../core/claudeMd";

const NAMES: Record<ItemKind, string> = {
  constraints: "constraint",
  notes: "note",
  failedAttempts: "failed attempt",
  nonGoals: "non-goal",
  importantFiles: "key file",
};

// Add one item from the sidebar. Loads and saves fresh state in one step so a
// concurrent MCP write isn't overwritten.
export async function addSavedItem(root: string, kind: ItemKind, text: string): Promise<void> {
  if (!loadState(root)) { vscode.window.showErrorMessage("No active task. Run Contextpoint: Start New Task first."); return; }

  let added = false;
  const updated = mutateState(root, (s) => { added = addItem(s, kind, text); });
  if (!updated) return;
  if (!added) {
    vscode.window.showInformationMessage(`That ${NAMES[kind]} is already saved.`);
    return;
  }
  writeClaudeMd(root, updated, getGitContext(root));
}

// newText === null deletes the item; otherwise it replaces it.
export async function changeSavedItem(
  root: string,
  kind: ItemKind,
  index: number,
  text: string,
  newText: string | null
): Promise<void> {
  if (!loadState(root)) { vscode.window.showErrorMessage("No active task. Run Contextpoint: Start New Task first."); return; }

  if (newText === null) {
    const ok = await vscode.window.showWarningMessage(
      `Delete this ${NAMES[kind]}?`,
      { modal: true, detail: text },
      "Delete"
    );
    if (ok !== "Delete") return;
  }

  // Load after the modal: state.json may have changed while it was open.
  const fresh = loadState(root);
  if (!fresh || !changeItem(fresh, kind, index, text, newText)) {
    vscode.window.showWarningMessage(`Couldn't find that ${NAMES[kind]} — it may have changed.`);
    return;
  }
  saveState(root, fresh);
  writeClaudeMd(root, fresh, getGitContext(root));
}
