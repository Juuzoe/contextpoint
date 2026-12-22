import * as vscode from "vscode";
import { getGitContextAsync, loadState } from "../core/index";
import { listArchivedTasks, restoreArchivedTask } from "../core/state/archive";
import { writeClaudeMd } from "../core/claudeMd";
import { warnClaudeMd } from "./warnClaudeMd";

export const EMPTY_ARCHIVE_MESSAGE =
  "No archived tasks yet. Contextpoint archives a task when you start a new one.";

// Lists archived tasks in a quick pick and restores the chosen one. With an
// ID (from the sidebar), restores that task directly.
export async function browseArchive(root: string, id?: string): Promise<void> {
  let chosen = id;
  if (!chosen) {
    const tasks = listArchivedTasks(root);
    if (!tasks.length) {
      vscode.window.showInformationMessage(EMPTY_ARCHIVE_MESSAGE);
      return;
    }
    const picked = await vscode.window.showQuickPick(
      tasks.map((t) => ({
        label: t.taskGoal || "(untitled)",
        description: `${t.status} · archived ${t.archivedAt.slice(0, 16).replace("T", " ")} UTC`,
        detail: [
          t.branch ? `branch ${t.branch}` : "",
          `${t.constraints} constraints`,
          `${t.notes} notes`,
          `${t.failedAttempts} failed`,
          `${t.checkpoints} snapshots`,
          t.lastCheckpoint ? `last: ${t.lastCheckpoint}` : "",
        ].filter(Boolean).join(" · "),
        id: t.id,
      })),
      {
        placeHolder: "Choose an archived task to restore. The current task is archived first.",
        matchOnDescription: true,
        matchOnDetail: true,
      }
    );
    if (!picked) return;
    chosen = picked.id;
  }

  const result = restoreArchivedTask(root, chosen);
  if (!result.ok) {
    vscode.window.showErrorMessage(`Contextpoint couldn't restore the task. ${result.error}`);
    return;
  }

  const git = await getGitContextAsync(root);
  // Re-read: state.json may have changed while git was running.
  writeClaudeMd(root, loadState(root) ?? result.state, git, warnClaudeMd);

  const prev = result.previous;
  vscode.window.showInformationMessage(
    prev.kind === "archived"
      ? `Contextpoint restored: ${result.state.taskGoal} (previous task archived to ${prev.path})`
      : prev.kind === "backedUp"
        ? `Contextpoint restored: ${result.state.taskGoal} (unreadable state copied to ${prev.path})`
        : `Contextpoint restored: ${result.state.taskGoal}`
  );
}
