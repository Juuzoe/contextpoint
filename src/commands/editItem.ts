import * as vscode from "vscode";
import { loadState, mutateState, getGitContextAsync } from "../core/index";
import { addItem, changeItem, checkpointKey, removeCheckpoint, ItemKind } from "../core/state/store";
import { CheckpointState } from "../core/state/types";
import { snapshotLine } from "../core/compiler/compile";
import { writeClaudeMd } from "../core/claudeMd";
import { warnClaudeMd } from "./warnClaudeMd";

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
  await refreshClaudeMd(root, updated);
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

  // Load after the modal, under the state lock: state.json may have changed
  // while it was open, and an MCP write must not land between load and save.
  const updated = mutateState(root, (s) => changeItem(s, kind, index, text, newText));
  if (!updated) {
    vscode.window.showWarningMessage(`Couldn't find that ${NAMES[kind]} — it may have changed.`);
    return;
  }
  await refreshClaudeMd(root, updated);
}

export async function removeSavedSnapshot(root: string, key: string): Promise<void> {
  const gone = "Couldn't find that snapshot — it may have changed.";
  const snapshot = loadState(root)?.checkpoints.find((c) => checkpointKey(c) === key);
  if (!snapshot) {
    vscode.window.showWarningMessage(gone);
    return;
  }

  const ok = await vscode.window.showWarningMessage(
    "Delete this snapshot?",
    { modal: true, detail: snapshotLine(snapshot) },
    "Delete"
  );
  if (ok !== "Delete") return;

  const updated = mutateState(root, (s) => removeCheckpoint(s, key));
  if (!updated) {
    vscode.window.showWarningMessage(gone);
    return;
  }
  // CLAUDE.md carries the latest snapshot, so it is rewritten too.
  await refreshClaudeMd(root, updated);
}

// Another edit or an MCP write can land while git runs, so write the state as
// it is afterwards. The saved edit is the fallback if it can't be read.
async function refreshClaudeMd(root: string, saved: CheckpointState): Promise<void> {
  const git = await getGitContextAsync(root);
  writeClaudeMd(root, loadState(root) ?? saved, git, warnClaudeMd);
}
