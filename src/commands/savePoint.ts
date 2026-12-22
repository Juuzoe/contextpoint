import * as vscode from "vscode";
import { loadState, mutateState, getGitContextAsync } from "../core/index";
import { writeClaudeMd } from "../core/claudeMd";
import { warnClaudeMd } from "./warnClaudeMd";

export async function savePoint(root: string): Promise<void> {
  if (!loadState(root)) {
    vscode.window.showErrorMessage("No active task. Run Contextpoint: Start New Task first.");
    return;
  }

  const summary = await vscode.window.showInputBox({
    prompt: "Snapshot summary (optional)",
    placeHolder: "e.g. Session login works. JWT not yet added.",
  });

  // Escape / dismiss returns undefined — that means cancel, so save nothing.
  // An empty string means the user hit Enter with no text, which still saves.
  if (summary === undefined) return;

  const git = await getGitContextAsync(root);
  // mutateState loads FRESH state after the (possibly long-lived) input box,
  // so a snapshot never erases what Claude saved via MCP in the meantime.
  const updated = mutateState(root, (s) => {
    s.checkpoints.push({
      id: `cp_${Date.now()}`,
      createdAt: new Date().toISOString(),
      branch: git.branch ?? undefined,
      commit: git.commit ?? undefined,
      changedFiles: git.changedFiles,
      summary: summary.trim() || "checkpoint",
    });
  });
  if (!updated) return;
  writeClaudeMd(root, updated, git, warnClaudeMd);
  vscode.window.showInformationMessage(
    `Snapshot saved on ${git.branch} @ ${git.commit ?? "unknown"}`
  );
}
