import * as vscode from "vscode";

export type AiProvider = "code" | "desktop" | "browser" | "api";
export const PROVIDER_KEY = "contextpoint.aiProvider";

export function getProvider(context: vscode.ExtensionContext): AiProvider | undefined {
  return context.globalState.get<AiProvider>(PROVIDER_KEY);
}

export async function setProvider(
  context: vscode.ExtensionContext,
  provider: AiProvider | undefined
): Promise<void> {
  await context.globalState.update(PROVIDER_KEY, provider);
}

// Two-step picker. Returns the chosen provider or undefined if dismissed.
export async function chooseProvider(
  context: vscode.ExtensionContext
): Promise<AiProvider | undefined> {
  const top = await vscode.window.showInformationMessage(
    "How do you want to use AI features in Contextpoint?",
    "Use my Claude subscription",
    "Use Anthropic API key",
    "Decide later"
  );

  if (!top || top === "Decide later") return undefined;

  if (top === "Use my Claude subscription") {
    const sub = await vscode.window.showInformationMessage(
      "How do you want to open it?",
      "Claude Code (this project folder)",
      "Claude chat (desktop app)",
      "Browser"
    );
    if (!sub) return undefined;
    const provider: AiProvider =
      sub === "Claude Code (this project folder)" ? "code"
      : sub === "Claude chat (desktop app)" ? "desktop"
      : "browser";
    await setProvider(context, provider);
    return provider;
  }

  if (top === "Use Anthropic API key") {
    await setProvider(context, "api");
    await vscode.commands.executeCommand("contextpoint.setApiKey");
    return "api";
  }

  return undefined;
}
