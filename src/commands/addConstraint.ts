import * as vscode from "vscode";
import { loadState, mutateState, getGitContext } from "../core/index";
import { writeClaudeMd } from "../core/claudeMd";
import { warnClaudeMd } from "./warnClaudeMd";
import { findNearDuplicate } from "../core/state/dedupe";

export async function addConstraint(root: string, value?: string): Promise<void> {
  if (!loadState(root)) {
    vscode.window.showErrorMessage("No active task. Run Contextpoint: Start New Task first.");
    return;
  }

  const text = value ?? await vscode.window.showInputBox({
    prompt: "Add a constraint",
    placeHolder: "e.g. Do not rewrite the User model",
  });
  if (!text) return;

  // Duplicate check against FRESH state (the input box may have been open a
  // while — Claude could have saved the same thing via MCP in the meantime).
  const current = loadState(root);
  const dup = current ? findNearDuplicate(current.constraints, text) : null;
  if (dup && dup.relation === "same") {
    const pick = await vscode.window.showWarningMessage(
      `Similar constraint exists: "${dup.existing}"`,
      "Add anyway",
      "Skip"
    );
    if (pick !== "Add anyway") return;
  }

  // mutateState re-loads fresh state and saves in the same tick, so this
  // never clobbers writes that happened while any input box was open.
  const updated = mutateState(root, (s) => {
    s.constraints.push(text);
  });
  if (!updated) return;
  writeClaudeMd(root, updated, getGitContext(root), warnClaudeMd);
  vscode.window.showInformationMessage(`Constraint added`);
}
