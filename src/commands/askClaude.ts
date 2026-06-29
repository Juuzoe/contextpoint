import * as vscode from "vscode";
import { loadState, getGitContext, compile } from "../core/index";
import { callClaude } from "../core/ai/claude";
import { getApiKey } from "./setApiKey";
import { getProvider } from "./chooseProvider";
import { openInClaudeDesktop } from "./openInClaudeDesktop";
import { openInClaudeCode } from "./openInClaudeCode";
import { openInClaude } from "./openInClaude";

export interface LastAsk {
  ok: boolean;
  text: string;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  at: string;
}

let lastAsk: LastAsk | null = null;
let pending = false;

export function getLastAsk(): LastAsk | null { return lastAsk; }
export function isAskPending(): boolean { return pending; }
export function clearLastAsk(): void { lastAsk = null; }

export async function askClaude(
  root: string,
  context: vscode.ExtensionContext,
  channel: vscode.OutputChannel,
  refresh: () => void
): Promise<void> {
  const state = loadState(root);
  if (!state) {
    vscode.window.showErrorMessage("No active task. Start a task before asking Claude.");
    return;
  }

  const git = getGitContext(root);
  const openFiles = vscode.workspace.textDocuments
    .filter((d) => !d.isUntitled && d.uri.scheme === "file")
    .map((d) => vscode.workspace.asRelativePath(d.uri))
    .filter((f) => !f.includes("node_modules"))
    .slice(0, 5);

  const { prompt } = compile(state, git, openFiles);
  const provider = getProvider(context);

  // Claude Code — claude://code/new with the workspace folder as cwd.
  // Most repo-aware option. Falls back to browser if the OS can't
  // resolve the scheme.
  if (provider === "code") {
    const ok = await openInClaudeCode(prompt, root);
    if (!ok) {
      await openInClaude(prompt);
      vscode.window.showInformationMessage(
        "Couldn't open Claude Code — opened in browser instead. You can change this in AI settings."
      );
    }
    return;
  }

  // Desktop app — claude:// deep link. Falls back to browser if the OS
  // can't resolve the scheme (app not actually installed).
  if (provider === "desktop") {
    const ok = await openInClaudeDesktop(prompt);
    if (!ok) {
      await openInClaude(prompt);
      vscode.window.showInformationMessage(
        "Couldn't open the desktop app — opened in browser instead. You can change this in AI settings."
      );
    }
    return;
  }

  if (provider === "browser") {
    await openInClaude(prompt);
    return;
  }

  // provider === "api" (or undefined, which we treat as API for back-compat
  // with v0.2). Uses Anthropic Messages API directly.
  const apiKey = await getApiKey(context.secrets);
  if (!apiKey) {
    const pick = await vscode.window.showWarningMessage(
      "No Anthropic API key set.",
      "Set API Key"
    );
    if (pick === "Set API Key") {
      await vscode.commands.executeCommand("checkpoint.setApiKey");
    }
    return;
  }

  pending = true;
  refresh();

  const result = await callClaude(prompt, apiKey, {
    system:
      "You are assisting an engineer inside their editor. The user has compiled the context above using Checkpoint. Be concise, technical, and direct. Skip preamble.",
  });

  pending = false;

  if (result.ok) {
    lastAsk = {
      ok: true,
      text: result.text,
      model: result.model,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      at: new Date().toISOString(),
    };
    channel.clear();
    channel.appendLine(`# claude response (${result.model})`);
    channel.appendLine(`# tokens: ${result.inputTokens} in / ${result.outputTokens} out`);
    channel.appendLine("");
    channel.appendLine(result.text);
    channel.show(true);
  } else {
    lastAsk = { ok: false, text: result.message, at: new Date().toISOString() };
  }

  refresh();
}
