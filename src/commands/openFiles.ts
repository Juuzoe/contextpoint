import * as vscode from "vscode";

// The open-editor list for the prompt. vscode.workspace.textDocuments misses
// restored-but-not-yet-loaded tabs after a window reload, and a naive
// slice(0,5) can drop the file the user is actually looking at. Tab API
// first (complete), active editor pinned to the front.
export function collectOpenFiles(): string[] {
  const files: string[] = [];

  const active = vscode.window.activeTextEditor?.document;
  if (active && !active.isUntitled && active.uri.scheme === "file") {
    files.push(vscode.workspace.asRelativePath(active.uri));
  }

  const tabs = vscode.window.tabGroups?.all?.flatMap((g) => g.tabs) ?? [];
  for (const tab of tabs) {
    const input = tab.input;
    if (input instanceof vscode.TabInputText && input.uri.scheme === "file") {
      files.push(vscode.workspace.asRelativePath(input.uri));
    }
  }

  // Fallback for very old VS Code without the tab API.
  if (files.length === 0) {
    for (const d of vscode.workspace.textDocuments) {
      if (!d.isUntitled && d.uri.scheme === "file") {
        files.push(vscode.workspace.asRelativePath(d.uri));
      }
    }
  }

  return [...new Set(files)].filter((f) => !f.includes("node_modules")).slice(0, 5);
}
