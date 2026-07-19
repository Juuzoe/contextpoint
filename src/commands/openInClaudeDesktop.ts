import * as vscode from "vscode";

// Clipboard-first (see openInClaude for why): copy the prompt, open a bare new
// chat in the desktop app, tell the user to paste. Returns false if the OS
// can't resolve the claude:// scheme (app not installed), so the caller can
// fall back to the browser.
export async function openInClaudeDesktop(prompt: string): Promise<boolean> {
  await vscode.env.clipboard.writeText(prompt);
  try {
    const opened = await vscode.env.openExternal(vscode.Uri.parse("claude://claude.ai/new"));
    if (opened) {
      vscode.window.showInformationMessage(
        "Prompt copied to clipboard — press Ctrl/Cmd+V to paste it into the new chat."
      );
    }
    return opened;
  } catch {
    return false;
  }
}
