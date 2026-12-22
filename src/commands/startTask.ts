import * as vscode from "vscode";
import { initState, loadState, loadStateEx, archiveForNewTask, saveState, getAutoContextAsync, getGitContextAsync } from "../core/index";
import { writeClaudeMd } from "../core/claudeMd";
import { warnClaudeMd } from "./warnClaudeMd";
import { ensureGitignored, needsGitignore } from "../core/git/ignore";

async function offerGitignore(root: string): Promise<void> {
  if (!(await needsGitignore(root))) return;
  const add = "Add to .gitignore";
  // Not awaited: the task has started, and the caller shouldn't wait to refresh.
  void vscode.window.showInformationMessage(
    "Git doesn't ignore .contextpoint here, so your task notes could be committed.",
    add,
    "Not now"
  ).then((choice) => {
    if (choice !== add) return;
    try {
      ensureGitignored(root);
    } catch {
      vscode.window.showWarningMessage(
        "Contextpoint couldn't update .gitignore. Add .contextpoint/ to it yourself."
      );
    }
  });
}

export async function startTask(root: string, prefill?: string): Promise<void> {
  const { state: existing } = loadStateEx(root);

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

  // Seed important files from the current git changes. Wait for git before
  // creating the state, so no later save can overwrite another writer's work.
  const auto = await getAutoContextAsync(root);

  // Archive whatever is in state.json right now (active, paused or done task,
  // or a damaged file) before replacing it. If that fails, leave the file as
  // it is and don't start the new task.
  let archived: ReturnType<typeof archiveForNewTask>;
  try {
    archived = archiveForNewTask(root);
  } catch (e) {
    vscode.window.showErrorMessage(
      `Contextpoint couldn't back up your saved state, so it left the file unchanged and didn't start a new task: ${e instanceof Error ? e.message : String(e)}`
    );
    return;
  }
  if (archived.kind === "backedUp") {
    vscode.window.showWarningMessage(
      `Contextpoint couldn't read your saved state, so it copied the file to ${archived.path} before starting fresh.`
    );
  }

  const created = initState(root, goal);
  created.importantFiles = auto.importantFiles;
  saveState(root, created);
  const git = await getGitContextAsync(root);
  // Re-read: state.json may have changed while git was running.
  writeClaudeMd(root, loadState(root) ?? created, git, warnClaudeMd);

  vscode.window.showInformationMessage(
    archived.kind === "archived"
      ? `Contextpoint started: ${goal} (previous task archived to ${archived.path})`
      : `Contextpoint started: ${goal}`
  );
  await offerGitignore(root);
}
