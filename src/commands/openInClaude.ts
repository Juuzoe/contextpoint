import * as vscode from "vscode";

// Reliability over cleverness: cramming a multi-line markdown prompt into a
// URL query is fragile — VS Code's Uri serializer and the target's query
// decoding disagree, so the prompt can arrive percent-encoded and garbled
// (e.g. "%23%23 task" instead of "## task"). Instead we copy the prompt to the
// clipboard and open a bare new chat, then tell the user to paste. This works
// regardless of URL length limits or how the target decodes query params.
export async function openInClaude(prompt: string): Promise<void> {
  await vscode.env.clipboard.writeText(prompt);
  await vscode.env.openExternal(vscode.Uri.parse("https://claude.ai/new"));
  vscode.window.showInformationMessage(
    "Prompt copied to clipboard — press Ctrl/Cmd+V to paste it into the new chat."
  );
}
