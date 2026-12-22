import * as vscode from "vscode";
import { loadState, mutateState, getGitContext } from "../core/index";
import { writeClaudeMd } from "../core/claudeMd";
import { warnClaudeMd } from "./warnClaudeMd";

// Rename ONLY updates taskGoal — constraints, notes, failed attempts,
// checkpoints all stay intact. Different from startTask, which resets state.
export async function renameTask(root: string, value?: string): Promise<void> {
  const state = loadState(root);
  if (!state) {
    // No task yet — fall through to the full start flow.
    await vscode.commands.executeCommand("contextpoint.startTask", value);
    return;
  }

  const goal = value ?? await vscode.window.showInputBox({
    prompt: "Rename task",
    value: state.taskGoal,
  });
  if (!goal || goal === state.taskGoal) return;

  // Fresh load inside mutateState — never write back the pre-input snapshot.
  const updated = mutateState(root, (s) => {
    s.taskGoal = goal;
    s.autoDetected = false;
  });
  if (!updated) return;
  writeClaudeMd(root, updated, getGitContext(root), warnClaudeMd);
  vscode.window.showInformationMessage(`Task renamed`);
}
