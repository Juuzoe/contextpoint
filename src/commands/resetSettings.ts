import * as vscode from "vscode";
import { PROVIDER_KEY } from "./chooseProvider";
import { API_KEY_SECRET } from "./setApiKey";

export async function resetSettings(context: vscode.ExtensionContext): Promise<void> {
  const confirm = await vscode.window.showWarningMessage(
    "Reset AI provider choice and saved API key?",
    "Reset",
    "Cancel"
  );
  if (confirm !== "Reset") return;

  await context.globalState.update(PROVIDER_KEY, undefined);
  await context.secrets.delete(API_KEY_SECRET);

  vscode.window.showInformationMessage(
    "Checkpoint AI settings reset. You'll be asked again next time."
  );
}
