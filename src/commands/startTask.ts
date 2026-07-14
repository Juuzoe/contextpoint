import * as vscode from "vscode";
import { initState, loadState, saveState, getAutoContext, getGitContext } from "../core/index";
import { writeClaudeMd } from "../core/claudeMd";

export async function startTask(root: string, prefill?: string): Promise<void> {
  const existing = loadState(root);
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
