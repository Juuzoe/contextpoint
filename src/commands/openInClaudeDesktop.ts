import * as vscode from "vscode";

// claude:// truncates anything past ~14000 chars in the encoded URL.
// Anything longer goes via clipboard + a bare new-chat link.
const DESKTOP_URL_LIMIT = 14000;

// Build via Uri.from() so the query component is not re-encoded by
// vscode.Uri.parse() (which would double-encode % and turn "##" into
// "%2523%2523" at the destination).
function buildUrl(prompt: string): vscode.Uri {
  return vscode.Uri.from({
    scheme: "claude",
    authority: "claude.ai",
    path: "/new",
    query: `q=${encodeURIComponent(prompt)}`,
  });
}

export async function openInClaudeDesktop(prompt: string): Promise<boolean> {
  const encoded = encodeURIComponent(prompt);

  if (encoded.length > DESKTOP_URL_LIMIT) {
    await vscode.env.clipboard.writeText(prompt);
    try {
      const opened = await vscode.env.openExternal(
        vscode.Uri.from({ scheme: "claude", authority: "claude.ai", path: "/new" })
      );
      if (opened) {
        vscode.window.showInformationMessage(
          "Prompt copied — paste it into the new chat (it was too long for a direct link)."
        );
      }
      return opened;
    } catch {
      return false;
    }
  }

  try {
    return await vscode.env.openExternal(buildUrl(prompt));
  } catch {
    return false;
  }
}
