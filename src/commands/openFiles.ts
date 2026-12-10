import * as vscode from "vscode";

// The open-editor list for the prompt. vscode.workspace.textDocuments misses
// restored-but-not-yet-loaded tabs after a window reload, and a naive
// slice(0,5) can drop the file the user is actually looking at. Tab API
// first (complete), active editor pinned to the front.
export function collectOpenFiles(): string[] {
  const uris: vscode.Uri[] = [];

  const active = vscode.window.activeTextEditor?.document;
  if (active && !active.isUntitled && active.uri.scheme === "file") {
    uris.push(active.uri);
  }

  const tabs = vscode.window.tabGroups?.all?.flatMap((g) => g.tabs) ?? [];
  for (const tab of tabs) {
    const input = tab.input;
    if (input instanceof vscode.TabInputText && input.uri.scheme === "file") {
      uris.push(input.uri);
    }
  }

  // Fallback for very old VS Code without the tab API.
  if (uris.length === 0) {
    for (const d of vscode.workspace.textDocuments) {
      if (!d.isUntitled && d.uri.scheme === "file") {
        uris.push(d.uri);
      }
    }
  }

  // The prompt leaves this machine. asRelativePath returns the full local path
  // for a file outside the workspace, so those are dropped before it runs.
  const files = uris
    .filter((u) => vscode.workspace.getWorkspaceFolder(u) !== undefined)
    .map((u) => vscode.workspace.asRelativePath(u));

  return [...new Set(files)].filter((f) => !f.includes("node_modules")).slice(0, 5);
}
