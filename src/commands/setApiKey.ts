import * as vscode from "vscode";

export const API_KEY_SECRET = "contextpoint.anthropicApiKey";

export async function setApiKey(secrets: vscode.SecretStorage): Promise<boolean> {
  const existing = await secrets.get(API_KEY_SECRET);
  const value = await vscode.window.showInputBox({
    title: "Contextpoint: Anthropic API key",
    prompt: existing
      ? "Replace your stored Anthropic API key, or leave empty to clear it"
      : "Paste your Anthropic API key. VS Code keeps it in its secret storage.",
    placeHolder: "sk-ant-...",
    password: true,
    ignoreFocusOut: true,
    validateInput: (v) => {
      const t = v.trim();
      if (t === "") return null; // empty → clear
      if (!t.startsWith("sk-ant-")) return "Anthropic keys start with 'sk-ant-'.";
      return null;
    },
  });

  if (value === undefined) return false; // cancelled

  const trimmed = value.trim();
  if (trimmed === "") {
    await secrets.delete(API_KEY_SECRET);
    vscode.window.showInformationMessage("Contextpoint: API key cleared.");
    return false;
  }

  await secrets.store(API_KEY_SECRET, trimmed);
  vscode.window.showInformationMessage("Contextpoint: API key saved.");
  return true;
}

export async function getApiKey(secrets: vscode.SecretStorage): Promise<string | undefined> {
  return secrets.get(API_KEY_SECRET);
}

export async function hasApiKey(secrets: vscode.SecretStorage): Promise<boolean> {
  return !!(await secrets.get(API_KEY_SECRET));
}
