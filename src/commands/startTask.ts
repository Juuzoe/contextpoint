import * as vscode from "vscode";
import { initState, loadStateEx, backupCorruptState, saveState, getAutoContext, getGitContext } from "../core/index";
import { writeClaudeMd } from "../core/claudeMd";

export async function startTask(root: string, prefill?: string): Promise<void> {
  const { state: existing, corrupt } = loadStateEx(root);

  // A corrupt state.json is usually recoverable by hand — never overwrite it
  // silently. Back it up first and tell the user where it went.
  if (corrupt) {
    const backup = backupCorruptState(root);
    vscode.window.showWarningMessage(
      backup
        ? `Contextpoint couldn't read your saved state, so it moved the file to ${backup} and started fresh.`
        : "Contextpoint couldn't read your saved state or back it up, so it's starting fresh."
    );
  }

  if (existing?.status === "active") {
    const pick = await vscode.window.showWarningMessage(
      `Active task: "${existing.taskGoal}". Replace it?`,
      "Replace", "Cancel"
    );
    if (pick !== "Replace") return;
  }

  const goal = prefill ?? await vscode.window.showInputBox({
    prompt: "What are you building right now?",
    placeHolder: "e.g. Add JWT auth while keeping session login",
  });
  if (!goal) return;

  const created = initState(root, goal);

  // Seed important files from the current git changes.
  const auto = getAutoContext(root);
  created.importantFiles = auto.importantFiles;
  saveState(root, created);
  writeClaudeMd(root, created, getGitContext(root));

  vscode.window.showInformationMessage(`Contextpoint started: ${goal}`);
}
