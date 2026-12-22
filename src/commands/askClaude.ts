import * as vscode from "vscode";
import { callClaude, ClaudeError, ClaudeResult } from "../core/ai/claude";
import { getApiKey } from "./setApiKey";

export interface LastAsk {
  ok: boolean;
  text: string;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  truncated?: boolean;
  // Set when the reply stopped partway (cancelled or failed): says why `text` is incomplete.
  incomplete?: string;
  at: string;
  // Folder the request was sent from, so another folder doesn't show the reply.
  root?: string;
}

export const CUT_OFF_NOTICE =
  "Reply cut off: it reached the output token limit, so this answer is incomplete.";
export const CANCELLED_NOTICE =
  "Reply stopped: you cancelled it, so this answer is incomplete.";
export function interruptedNotice(reason: string): string {
  return `Reply interrupted, so this answer is incomplete. ${reason}`;
}

let lastAsk: LastAsk | null = null;
let pending = false;

export function getLastAsk(): LastAsk | null { return lastAsk; }
export function isAskPending(): boolean { return pending; }
export function clearLastAsk(): void { lastAsk = null; }

// API-only path. `send.ts` compiles the prompt once and hands it here so we
// don't duplicate the compile step. `onDelivered` runs only when Claude
// answered, before the final refresh, so the render that shows the reply
// also shows what the send recorded. Resolves true only when Claude answered.
export async function askClaudeApi(
  root: string,
  context: vscode.ExtensionContext,
  channel: vscode.OutputChannel,
  refresh: () => void,
  prompt: string,
  onDelivered?: () => void
): Promise<boolean> {
  const apiKey = await getApiKey(context.secrets);
  if (!apiKey) {
    const pick = await vscode.window.showWarningMessage(
      "You haven't saved an Anthropic API key yet.",
      "Set API Key"
    );
    if (pick === "Set API Key") {
      await vscode.commands.executeCommand("contextpoint.setApiKey");
    }
    return false;
  }

  pending = true;
  refresh();

  // The reply streams into the output channel as it arrives.
  const model = getModel();
  channel.clear();
  channel.appendLine(`# claude response (${model?.trim() || "default model"})`);
  channel.appendLine("");
  channel.show(true);

  let result: ClaudeResult | ClaudeError;
  try {
    result = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: "Claude is replying", cancellable: true },
      (_progress, token) => {
        // Cancelling aborts the HTTP request itself, so the stream stops.
        const controller = new AbortController();
        token.onCancellationRequested(() => controller.abort());
        return callClaude(prompt, apiKey, {
          model,
          maxTokens: getMaxTokens(),
          signal: controller.signal,
          onText: (t) => channel.append(t),
          system:
            "You are assisting an engineer inside their editor. The user has compiled the context above using Contextpoint. Be concise, technical, and direct. Skip preamble.",
        });
      }
    );
  } catch (e: any) {
    // Never leave `pending` stuck true — that strands the button on "sending...".
    result = { ok: false, kind: "api", message: `Unexpected error: ${e?.message ?? String(e)}` };
  } finally {
    pending = false;
  }

  const at = new Date().toISOString();
  channel.appendLine("");
  if (result.ok) {
    lastAsk = {
      ok: true,
      text: result.text,
      model: result.model,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      truncated: result.truncated,
      at,
      root,
    };
    onDelivered?.();
    channel.appendLine("");
    channel.appendLine(`# ${result.model} · tokens: ${result.inputTokens} in / ${result.outputTokens} out`);
    // At the end, where the answer breaks off.
    if (result.truncated) channel.appendLine(`# ${CUT_OFF_NOTICE}`);
  } else if (result.partialText) {
    // Keep what already arrived, marked as incomplete.
    const notice = result.kind === "cancelled" ? CANCELLED_NOTICE : interruptedNotice(result.message);
    lastAsk = { ok: true, text: result.partialText, model: result.model, incomplete: notice, at, root };
    channel.appendLine("");
    channel.appendLine(`# ${notice}`);
  } else if (result.kind === "cancelled") {
    // The user stopped it themselves: no error to report. Drop the older
    // reply so it can't pass for the answer to this prompt.
    lastAsk = null;
    channel.appendLine("# Request cancelled.");
  } else {
    lastAsk = { ok: false, text: result.message, at, root };
    channel.appendLine(`# ${result.message}`);
  }

  refresh();
  return result.ok;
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

function getMaxTokens(): number | undefined {
  try {
    return vscode.workspace.getConfiguration("contextpoint").get<number>("maxOutputTokens");
  } catch {
    return undefined;
  }
}
