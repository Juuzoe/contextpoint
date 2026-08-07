import * as vscode from "vscode";
import { claudeSchemeRegistered } from "./claudeScheme";

// Clipboard-first (see openInClaude for why): copy the prompt, then open a new
// Claude Code session rooted at the project folder. We keep only `cwd` in the
// URL — a short, simple path that survives encoding — and never the multi-line
// prompt, which goes via the clipboard. Returns false if the claude:// scheme
// isn't actually handled on this machine (Windows lies about that via
// openExternal, so we check the registry), letting the caller fall back.
export async function openInClaudeCode(prompt: string, root: string): Promise<boolean> {
  if (!claudeSchemeRegistered()) return false;
  await vscode.env.clipboard.writeText(prompt);
  const url = `claude://code/new?cwd=${encodeURIComponent(root)}`;
  try {
    const opened = await vscode.env.openExternal(vscode.Uri.parse(url));
    if (opened) {
      vscode.window.showInformationMessage(
        "Prompt copied to clipboard — press Ctrl/Cmd+V to paste it into the new session."
      );
    }
    return opened;
  } catch {
    return false;
  }
}
