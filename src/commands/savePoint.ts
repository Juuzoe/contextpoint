import * as vscode from "vscode";
import { loadState, saveState, getGitContext } from "../core/index";
import { writeClaudeMd } from "../core/claudeMd";
import { SavedCheckpoint } from "../core/state/types";

export async function savePoint(root: string): Promise<void> {
  const state = loadState(root);
  if (!state) { vscode.window.showErrorMessage("No active task. Run Contextpoint: Start New Task first."); return; }

  const git = getGitContext(root);
  const summary = await vscode.window.showInputBox({
    prompt: "Snapshot summary (optional)",
    placeHolder: "e.g. Session login works. JWT not yet added.",
  });

  // Escape / dismiss returns undefined — that means cancel, so save nothing.
  // An empty string means the user hit Enter with no text, which still saves.
  if (summary === undefined) return;

  const cp: SavedCheckpoint = {
    id: `cp_${Date.now()}`,
    createdAt: new Date().toISOString(),
    branch: git.branch ?? undefined,
    commit: git.commit ?? undefined,
    changedFiles: git.changedFiles,
    summary: summary.trim() || "checkpoint",
  };

  state.checkpoints.push(cp);
  saveState(root, state);
  writeClaudeMd(root, state, git);
  vscode.window.showInformationMessage(
    `Snapshot saved — ${git.branch} @ ${git.commit ?? "unknown"}`
  );
}
