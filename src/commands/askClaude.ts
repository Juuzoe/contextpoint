import * as vscode from "vscode";
import { callClaude } from "../core/ai/claude";
import { recordCalibration } from "../core/ledger";
import { getApiKey } from "./setApiKey";

export interface LastAsk {
  ok: boolean;
  text: string;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  truncated?: boolean;
  at: string;
  // Folder the request was sent from, so another folder doesn't show the reply.
  root?: string;
}

export const CUT_OFF_NOTICE =
  "Reply cut off: it reached the output token limit, so this answer is incomplete.";

let lastAsk: LastAsk | null = null;
let pending = false;

export function getLastAsk(): LastAsk | null { return lastAsk; }
export function isAskPending(): boolean { return pending; }
export function clearLastAsk(): void { lastAsk = null; }

// API-only path. `send.ts` compiles the prompt once and hands it here so we
// don't duplicate the compile step.
export async function askClaudeApi(
  root: string,
  context: vscode.ExtensionContext,
  channel: vscode.OutputChannel,
  refresh: () => void,
  prompt: string,
  estimatedTokens = 0
): Promise<void> {
  const apiKey = await getApiKey(context.secrets);
  if (!apiKey) {
    const pick = await vscode.window.showWarningMessage(
      "You haven't saved an Anthropic API key yet.",
      "Set API Key"
    );
    if (pick === "Set API Key") {
      await vscode.commands.executeCommand("contextpoint.setApiKey");
    }
    return;
  }

  pending = true;
  refresh();

  let result;
  try {
    result = await callClaude(prompt, apiKey, {
      model: getModel(),
      system:
        "You are assisting an engineer inside their editor. The user has compiled the context above using Contextpoint. Be concise, technical, and direct. Skip preamble.",
    });
  } catch (e: any) {
    // Never leave `pending` stuck true — that strands the button on "sending...".
    result = { ok: false as const, message: `Unexpected error: ${e?.message ?? String(e)}` };
  } finally {
    pending = false;
  }

  if (result.ok) {
    lastAsk = {
      ok: true,
      text: result.text,
      model: result.model,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      truncated: result.truncated,
      at: new Date().toISOString(),
      root,
    };
    // Real usage came back — tighten the token estimator with it.
    if (estimatedTokens > 0 && result.inputTokens > 0) {
      recordCalibration(root, estimatedTokens, result.inputTokens);
    }
    channel.clear();
    channel.appendLine(`# claude response (${result.model})`);
    channel.appendLine(`# tokens: ${result.inputTokens} in / ${result.outputTokens} out`);
    channel.appendLine("");
    channel.appendLine(result.text);
    // At the end, where the answer breaks off.
    if (result.truncated) {
      channel.appendLine("");
      channel.appendLine(`# ${CUT_OFF_NOTICE}`);
    }
    channel.show(true);
  } else {
    lastAsk = { ok: false, text: result.message, at: new Date().toISOString(), root };
  }

  refresh();
}

// Read on every request, so a changed setting applies to the next one.
// Defensive read: unavailable in minimal test hosts.
function getModel(): string | undefined {
  try {
    return vscode.workspace.getConfiguration("contextpoint").get<string>("model");
  } catch {
    return undefined;
  }
}
