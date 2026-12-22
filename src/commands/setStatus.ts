import * as vscode from "vscode";
import { loadState, mutateState } from "../core/index";
import { CheckpointState } from "../core/state/types";

const STATUSES: CheckpointState["status"][] = ["active", "paused", "done"];

export async function setStatus(root: string, value?: string): Promise<void> {
  const state = loadState(root);
  if (!state) {
    vscode.window.showInformationMessage("Name a task first, then set its status.");
    return;
  }

  const choice = value ?? (await vscode.window.showQuickPick(
    STATUSES.map((s) => ({ label: s, description: s === state.status ? "current" : undefined })),
    { placeHolder: `Set the status of "${state.taskGoal}"` }
  ))?.label;
  const status = STATUSES.find((s) => s === choice);
  if (!status) return;

  // The task may have been replaced while the picker was open.
  mutateState(root, (s) => {
    if (s.taskId !== state.taskId || s.status === status) return false;
    s.status = status;
  });
}
