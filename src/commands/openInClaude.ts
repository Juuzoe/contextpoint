import * as vscode from "vscode";

// Reliability over cleverness: cramming a multi-line markdown prompt into a
// URL query is fragile — VS Code's Uri serializer and the target's query
// decoding disagree, so the prompt can arrive percent-encoded and garbled
// (e.g. "%23%23 task" instead of "## task"). Instead we copy the prompt to the
// clipboard and open a bare new chat, then tell the user to paste. This works
// regardless of URL length limits or how the target decodes query params.
// Resolves true only if the browser actually opened.
export async function openInClaude(prompt: string): Promise<boolean> {
  await vscode.env.clipboard.writeText(prompt);
  let opened = false;
  try {
    opened = (await vscode.env.openExternal(vscode.Uri.parse("https://claude.ai/new"))) === true;
  } catch {
    opened = false;
  }
  if (opened) {
    vscode.window.showInformationMessage(
      "Prompt copied. Press Ctrl+V (Cmd+V on a Mac) to paste it into the new chat."
    );
  } else {
    vscode.window.showWarningMessage(
      "Contextpoint couldn't open claude.ai in your browser. The prompt is on your clipboard, so you can paste it into a chat yourself."
    );
  }
  return opened;
}
