import * as vscode from "vscode";

// Browser has no hard cap, but very long URLs can still break in some
// environments. Keep a conservative fallback to clipboard.
const BROWSER_URL_LIMIT = 6000;

// vscode.Uri.parse() applies its own encoding pass on top of an already-
// encoded query string, which double-encodes % signs (so "## task"
// arrives as "%2523%2523 task"). Building via Uri.from() with an explicit
// query component avoids the second pass.
function buildUrl(prompt: string): vscode.Uri {
  return vscode.Uri.from({
    scheme: "https",
    authority: "claude.ai",
    path: "/new",
    query: `q=${encodeURIComponent(prompt)}`,
  });
}

export async function openInClaude(prompt: string): Promise<void> {
  const encoded = encodeURIComponent(prompt);

  if (encoded.length > BROWSER_URL_LIMIT) {
    await vscode.env.clipboard.writeText(prompt);
    await vscode.env.openExternal(
      vscode.Uri.from({ scheme: "https", authority: "claude.ai", path: "/new" })
    );
    vscode.window.showInformationMessage(
      "Prompt copied — paste it into the new chat (it was too long for a direct link)."
    );
    return;
  }

  await vscode.env.openExternal(buildUrl(prompt));
}
