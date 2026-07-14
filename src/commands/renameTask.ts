import * as vscode from "vscode";
import { loadState, saveState, getGitContext } from "../core/index";
import { writeClaudeMd } from "../core/claudeMd";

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

  state.taskGoal = goal;
  state.autoDetected = false;
  saveState(root, state);
  writeClaudeMd(root, state, getGitContext(root));
  vscode.window.showInformationMessage(`Task renamed`);
}
