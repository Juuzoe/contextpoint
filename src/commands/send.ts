import * as vscode from "vscode";
import { loadState, getGitContextAsync, compile, recordSend, savedTokens, formatTokens } from "../core/index";
import { writeClaudeMd } from "../core/claudeMd";
import { warnClaudeMd } from "./warnClaudeMd";
import { getProvider, chooseProvider } from "./chooseProvider";
import { openInClaudeCode } from "./openInClaudeCode";
import { openInClaudeDesktop } from "./openInClaudeDesktop";
import { openInClaude } from "./openInClaude";
import { askClaudeApi } from "./askClaude";
import { collectOpenFiles } from "./openFiles";

// Guards against an impatient double-click firing two sends. On the API path
// that would be billed twice; on the deep-link paths it opens two chats.
let inFlight = false;

// One-click "do the thing": compile the current context, write CLAUDE.md,
// and route to the active provider. If no provider is set, run the picker
// inline; if API + no key, kick off the key prompt.
export async function send(
  root: string,
  context: vscode.ExtensionContext,
  channel: vscode.OutputChannel,
  refresh: () => void
): Promise<void> {
  if (inFlight) return;
  inFlight = true;
  try {
    await runSend(root, context, channel, refresh);
  } finally {
    inFlight = false;
    refresh();
  }
}

async function runSend(
  root: string,
  context: vscode.ExtensionContext,
  channel: vscode.OutputChannel,
  refresh: () => void
): Promise<void> {
  const noTask = "No active task. Click the header to name one.";
  if (!loadState(root)) {
    vscode.window.showErrorMessage(noTask);
    return;
  }

  let provider = getProvider(context);
  if (provider === undefined) {
    provider = await chooseProvider(context);
    refresh();
    if (!provider) return;
  }

  // Open files as they were at the click, before waiting on git.
  const openFiles = collectOpenFiles();
  const git = await getGitContextAsync(root);

  // Load after the git wait: state.json may have changed in the meantime.
  const state = loadState(root);
  if (!state) {
    vscode.window.showErrorMessage(noTask);
    return;
  }

  const budget = getMaxPromptTokens();
  const result = compile(state, git, openFiles, { budgetTokens: budget });
  writeClaudeMd(root, state, git, warnClaudeMd);

  // Honest accounting, recorded only once the prompt was delivered: the
  // prompt costs promptTokens; the saving is what pasting the full context
  // would have cost beyond that (estimated, never negative).
  const recordDelivered = (): void => {
    const ledger = recordSend(
      root,
      result.promptTokens,
      savedTokens(result.baselineTokens, result.promptTokens)
    );
    // Stats for the "last send" line in the sidebar.
    setLastSend({
      provider: provider as string,
      beforeLines: result.beforeLines,
      afterLines: result.afterLines,
      reductionPercent: result.reductionPercent,
      promptTokens: result.promptTokens,
      savedTotal: ledger.tokensSaved,
      at: new Date().toISOString(),
      root,
    });
  };

  const tokenNote = `~${formatTokens(result.promptTokens)} tok`;

  if (provider === "code") {
    // The deep-link helpers write the prompt to the clipboard themselves —
    // and the API path must NOT touch the clipboard at all.
    const ok = await openInClaudeCode(result.prompt, root);
    if (ok) {
      vscode.window.setStatusBarMessage(
        `$(rocket) Claude Code opened · prompt copied (${tokenNote})`,
        4000
      );
      recordDelivered();
    } else if (await openInClaude(result.prompt)) {
      vscode.window.showInformationMessage(
        "Claude Code didn't open, so Contextpoint opened claude.ai in your browser instead."
      );
      recordDelivered();
    }
    refresh();
    return;
  }

  if (provider === "desktop") {
    const ok = await openInClaudeDesktop(result.prompt);
    if (ok) {
      vscode.window.setStatusBarMessage(
        `$(rocket) Claude app opened · prompt copied (${tokenNote})`,
        4000
      );
      recordDelivered();
    } else if (await openInClaude(result.prompt)) {
      vscode.window.showInformationMessage(
        "The Claude app didn't open, so Contextpoint opened claude.ai in your browser instead."
      );
      recordDelivered();
    }
    refresh();
    return;
  }

  if (provider === "browser") {
    // Nothing opened = nothing delivered; openInClaude already said so.
    if (await openInClaude(result.prompt)) {
      vscode.window.setStatusBarMessage(
        `$(rocket) claude.ai opened · prompt copied (${tokenNote})`,
        4000
      );
      recordDelivered();
    }
    refresh();
    return;
  }

  // API — reuse the existing inline-response flow so the panel shows the reply.
  // A missing key or a failed request records nothing. A successful one is
  // recorded before askClaudeApi's last refresh, so that render already shows
  // the new total and last-send line, even when git state is unchanged.
  await askClaudeApi(root, context, channel, refresh, result.prompt, recordDelivered);
}

// Defensive read: unavailable in minimal test hosts.
function getMaxPromptTokens(): number {
  try {
    const v = vscode.workspace.getConfiguration("contextpoint").get<number>("maxPromptTokens", 0);
    return v && v > 0 ? v : 0;
  } catch {
    return 0;
  }
}

export interface LastSend {
  provider: string;
  beforeLines: number;
  afterLines: number;
  reductionPercent: number;
  promptTokens: number;
  savedTotal: number;
  at: string;
  // Folder the send was made from, so another folder doesn't show it.
  root?: string;
}
let lastSend: LastSend | null = null;
export function getLastSend(): LastSend | null { return lastSend; }
export function setLastSend(s: LastSend): void { lastSend = s; }
export function clearLastSend(): void { lastSend = null; }
