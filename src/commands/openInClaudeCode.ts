import * as vscode from "vscode";

// claude:// truncates anything past ~14000 chars in the encoded URL.
// Same length cap as the chat deep link.
const DESKTOP_URL_LIMIT = 14000;

function buildUrl(prompt: string, root: string): vscode.Uri {
  return vscode.Uri.from({
    scheme: "claude",
    authority: "code",
    path: "/new",
    query: `q=${encodeURIComponent(prompt)}&cwd=${encodeURIComponent(root)}`,
  });
}

export async function openInClaudeCode(prompt: string, root: string): Promise<boolean> {
  const encodedQ = encodeURIComponent(prompt);
  const encodedCwd = encodeURIComponent(root);

  // Length budget is roughly the same as desktop chat: ~14000 encoded chars total.
  if (encodedQ.length + encodedCwd.length + 10 > DESKTOP_URL_LIMIT) {
    await vscode.env.clipboard.writeText(prompt);
    try {
      const opened = await vscode.env.openExternal(
        vscode.Uri.from({
          scheme: "claude",
          authority: "code",
          path: "/new",
          query: `cwd=${encodedCwd}`,
        })
      );
      if (opened) {
        vscode.window.showInformationMessage(
          "Prompt copied — paste it into the new session (it was too long for a direct link)."
        );
      }
      return opened;
    } catch {
      return false;
    }
  }

  try {
    return await vscode.env.openExternal(buildUrl(prompt, root));
  } catch {
    return false;
  }
}
