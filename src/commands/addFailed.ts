import * as vscode from "vscode";
import { loadState, mutateState, getGitContext } from "../core/index";
import { writeClaudeMd } from "../core/claudeMd";
import { warnClaudeMd } from "./warnClaudeMd";
import { findNearDuplicate } from "../core/state/dedupe";

export async function addFailed(root: string, value?: string): Promise<void> {
  if (!loadState(root)) {
    vscode.window.showErrorMessage("No active task. Run Contextpoint: Start New Task first.");
    return;
  }

  const text = value ?? await vscode.window.showInputBox({
    prompt: "What failed? Contextpoint tells Claude not to retry it.",
    placeHolder: "e.g. Replacing login route broke session cookies",
  });
  if (!text) return;

  const current = loadState(root);
  const dup = current ? findNearDuplicate(current.failedAttempts, text) : null;
  if (dup && dup.relation === "same") {
    const pick = await vscode.window.showWarningMessage(
      `Similar failed attempt exists: "${dup.existing}"`,
      "Add anyway",
      "Skip"
    );
    if (pick !== "Add anyway") return;
  }

  const updated = mutateState(root, (s) => {
    s.failedAttempts.push(text);
  });
  if (!updated) return;
  writeClaudeMd(root, updated, getGitContext(root), warnClaudeMd);
  vscode.window.showInformationMessage(`Failed attempt recorded`);
}
