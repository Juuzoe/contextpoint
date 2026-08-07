import * as vscode from "vscode";
import { PROVIDER_KEY } from "./chooseProvider";
import { API_KEY_SECRET } from "./setApiKey";
import { clearLastAsk } from "./askClaude";
import { clearLastSend } from "./send";

export async function resetSettings(context: vscode.ExtensionContext): Promise<void> {
  const confirm = await vscode.window.showWarningMessage(
    "Reset AI provider choice and saved API key?",
    "Reset",
    "Cancel"
  );
  if (confirm !== "Reset") return;

  await context.globalState.update(PROVIDER_KEY, undefined);
  await context.secrets.delete(API_KEY_SECRET);

  // Also drop the in-memory panel cache, otherwise the old API answer and
  // send stats keep showing after a "reset everything".
  clearLastAsk();
  clearLastSend();

  vscode.window.showInformationMessage(
    "Contextpoint cleared your provider choice and API key. It asks again on your next send."
  );
}
