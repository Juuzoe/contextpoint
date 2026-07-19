import * as vscode from "vscode";
import { loadState, getGitContext, compile } from "../core/index";
import { writeClaudeMd } from "../core/claudeMd";
import { getProvider, chooseProvider } from "./chooseProvider";
import { openInClaudeCode } from "./openInClaudeCode";
import { openInClaudeDesktop } from "./openInClaudeDesktop";
import { openInClaude } from "./openInClaude";
import { askClaudeApi } from "./askClaude";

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
  const state = loadState(root);
  if (!state) {
    vscode.window.showErrorMessage("No active task. Click the header to name one.");
    return;
  }

  let provider = getProvider(context);
  if (provider === undefined) {
    provider = await chooseProvider(context);
    refresh();
    if (!provider) return;
  }

  const git = getGitContext(root);
  const openFiles = vscode.workspace.textDocuments
    .filter((d) => !d.isUntitled && d.uri.scheme === "file")
    .map((d) => vscode.workspace.asRelativePath(d.uri))
    .filter((f) => !f.includes("node_modules"))
    .slice(0, 5);

  const result = compile(state, git, openFiles);
  writeClaudeMd(root, state, git);
  await vscode.env.clipboard.writeText(result.prompt);

  // Record stats for the "last send" line in the sidebar.
  setLastSend({
    provider,
    beforeLines: result.beforeLines,
    afterLines: result.afterLines,
    reductionPercent: result.reductionPercent,
    at: new Date().toISOString(),
  });

  if (provider === "code") {
    const ok = await openInClaudeCode(result.prompt, root);
    if (!ok) {
      await openInClaude(result.prompt);
      vscode.window.showInformationMessage(
        "Couldn't open Claude Code — opened in browser instead."
      );
    } else {
      vscode.window.setStatusBarMessage(
        `$(rocket) Claude Code opened · prompt copied (${result.afterLines} lines)`,
        4000
      );
    }
    refresh();
    return;
  }

  if (provider === "desktop") {
    const ok = await openInClaudeDesktop(result.prompt);
    if (!ok) {
      await openInClaude(result.prompt);
      vscode.window.showInformationMessage(
        "Couldn't open Claude app — opened in browser instead."
      );
    } else {
      vscode.window.setStatusBarMessage(
        `$(rocket) Claude app opened · prompt copied (${result.afterLines} lines)`,
        4000
      );
    }
    refresh();
    return;
  }

  if (provider === "browser") {
    await openInClaude(result.prompt);
    vscode.window.setStatusBarMessage(
      `$(rocket) claude.ai opened · prompt copied (${result.afterLines} lines)`,
      4000
    );
    refresh();
    return;
  }

  // API — reuse the existing inline-response flow so the panel shows the reply.
  await askClaudeApi(root, context, channel, refresh, result.prompt);
}

export interface LastSend {
  provider: string;
  beforeLines: number;
  afterLines: number;
  reductionPercent: number;
  at: string;
}
let lastSend: LastSend | null = null;
export function getLastSend(): LastSend | null { return lastSend; }
export function setLastSend(s: LastSend): void { lastSend = s; }
export function clearLastSend(): void { lastSend = null; }
