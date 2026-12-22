import * as vscode from "vscode";

// Shows why CLAUDE.md wasn't updated. Not awaited: the command itself worked.
export function warnClaudeMd(message: string): void {
  void vscode.window.showWarningMessage(message);
}
