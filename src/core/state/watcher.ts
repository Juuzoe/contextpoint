import * as vscode from "vscode";
import * as fs from "fs";
import { getStatePath } from "./store";

// Watches state.json for writes the extension didn't make itself (the MCP
// server, a hand edit). Polled like HEAD: watching the path works even before
// .contextpoint/ exists, and keeps working when a save renames a new file over
// the old one. onChange also fires for the extension's own saves, and may fire
// once at startup when there is no file yet.
const POLL_MS = 2000;

export function watchState(root: string, onChange: () => void): vscode.Disposable {
  const statePath = getStatePath(root);
  const handle = () => onChange();

  fs.watchFile(statePath, { interval: POLL_MS }, handle);
  return { dispose: () => fs.unwatchFile(statePath, handle) };
}
