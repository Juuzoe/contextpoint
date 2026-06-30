import * as vscode from "vscode";
import { loadState, saveState, getGitContext } from "../core/index";
import { writeClaudeMd } from "../core/claudeMd";
import { SavedCheckpoint } from "../core/state/types";

export async function savePoint(root: string): Promise<void> {
  const state = loadState(root);
  if (!state) { vscode.window.showErrorMessage("No active task. Run Checkpoint: Start New Task first."); return; }

  const git = getGitContext(root);
  const summary = await vscode.window.showInputBox({
    prompt: "Checkpoint summary (optional)",
    placeHolder: "e.g. Session login works. JWT not yet added.",
  });

  const cp: SavedCheckpoint = {
    id: `cp_${Date.now()}`,
    createdAt: new Date().toISOString(),
    branch: git.branch ?? undefined,
    commit: git.commit ?? undefined,
    changedFiles: git.changedFiles,
    summary: summary ?? "checkpoint",
  };

  state.checkpoints.push(cp);
  saveState(root, state);
  writeClaudeMd(root, state, git);
  vscode.window.showInformationMessage(
    `Checkpoint saved — ${git.branch} @ ${git.commit ?? "unknown"}`
  );
}
