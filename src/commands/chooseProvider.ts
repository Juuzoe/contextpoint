import * as vscode from "vscode";
import { setApiKey, hasApiKey } from "./setApiKey";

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

type TopChoice = vscode.QuickPickItem & { value: "subscription" | "api" };
type SubChoice = vscode.QuickPickItem & { value: "code" | "desktop" | "browser" };

// Two-step picker. Returns the chosen provider, or undefined if dismissed.
// Uses showQuickPick (centered, prominent) rather than an information toast,
// which is easy to miss in the bottom-right corner.
export async function chooseProvider(
  context: vscode.ExtensionContext
): Promise<AiProvider | undefined> {
  const top = await vscode.window.showQuickPick<TopChoice>(
    [
      {
        label: "$(account) Use my Claude subscription",
        description: "Opens Claude Code, the desktop app, or your browser. No API key.",
        value: "subscription",
      },
      {
        label: "$(key) Use Anthropic API key",
        description: "Shows replies inside VS Code. Uses your API credits.",
        value: "api",
      },
    ],
    {
      title: "Contextpoint: how should your context reach Claude?",
      placeHolder: "Choose how Contextpoint sends your context to Claude",
      ignoreFocusOut: true,
    }
  );

  if (!top) return undefined; // Escape / dismissed

  if (top.value === "subscription") {
    const sub = await vscode.window.showQuickPick<SubChoice>(
      [
        {
          label: "$(vm) Claude Code",
          description: "Opens this project folder in Claude Code",
          value: "code",
        },
        {
          label: "$(window) Claude Desktop app",
          description: "Opens the desktop app",
          value: "desktop",
        },
        {
          label: "$(globe) Browser",
          description: "Opens claude.ai in your browser",
          value: "browser",
        },
      ],
      {
        title: "Contextpoint: where should your prompt open?",
        placeHolder: "Pick a destination",
        ignoreFocusOut: true,
      }
    );
    if (!sub) return undefined;

    await setProvider(context, sub.value);
    return sub.value;
  }

  // Only persist "api" once a key actually exists — persisting first and
  // letting the user cancel the key prompt left a sticky broken provider.
  const keyed = (await hasApiKey(context.secrets)) || (await setApiKey(context.secrets));
  if (!keyed) return undefined;
  await setProvider(context, "api");
  return "api";
}
