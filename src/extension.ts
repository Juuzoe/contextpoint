import * as vscode from "vscode";
import { startTask }     from "./commands/startTask";
import { renameTask }    from "./commands/renameTask";
import { addConstraint } from "./commands/addConstraint";
import { addNote }       from "./commands/addNote";
import { addFailed }     from "./commands/addFailed";
import { savePoint }     from "./commands/savePoint";
import { compilePrompt } from "./commands/compilePrompt";
import { setApiKey, hasApiKey } from "./commands/setApiKey";
import { send }          from "./commands/send";
import { chooseProvider, getProvider } from "./commands/chooseProvider";
import { resetSettings } from "./commands/resetSettings";
import { ContextpointSidebarProvider } from "./views/SidebarProvider";
import { showHelp } from "./views/helpPanel";
import { connectClaudeCode } from "./commands/connectMcp";
import { loadState, initState, saveState, getAutoContextAsync, getGitContext } from "./core/index";
import { watchBranch } from "./core/git/watcher";
import { writeClaudeMd } from "./core/claudeMd";

export async function activate(context: vscode.ExtensionContext) {
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!root) return;

  const provider = new ContextpointSidebarProvider(root, context.extensionUri);
  provider.hasApiKey = await hasApiKey(context.secrets);
  provider.aiProvider = getProvider(context);

  const refresh = () => provider.refresh();
  const refreshKey = async () => {
    provider.hasApiKey = await hasApiKey(context.secrets);
    provider.aiProvider = getProvider(context);
    provider.refresh();
  };

  // Single reusable output view for compiled prompts and AI responses.
  const output = vscode.window.createOutputChannel("Contextpoint");

  context.subscriptions.push(
    output,
    vscode.window.registerWebviewViewProvider(
      ContextpointSidebarProvider.viewType,
      provider
    ),
    vscode.commands.registerCommand("contextpoint.startTask",     (value?: string) => startTask(root, value).then(refresh)),
    vscode.commands.registerCommand("contextpoint.renameTask",    (value?: string) => renameTask(root, value).then(refresh)),
    vscode.commands.registerCommand("contextpoint.addConstraint", (value?: string) => addConstraint(root, value).then(refresh)),
    vscode.commands.registerCommand("contextpoint.addNote",       (value?: string) => addNote(root, value).then(refresh)),
    vscode.commands.registerCommand("contextpoint.addFailed",     (value?: string) => addFailed(root, value).then(refresh)),
    vscode.commands.registerCommand("contextpoint.savePoint",     () => savePoint(root).then(refresh)),
    vscode.commands.registerCommand("contextpoint.compile",       () => compilePrompt(root, output).then(refresh)),
    vscode.commands.registerCommand("contextpoint.setApiKey",     () => setApiKey(context.secrets).then(refreshKey)),
    vscode.commands.registerCommand("contextpoint.send",          () => send(root, context, output, refresh)),
    vscode.commands.registerCommand("contextpoint.askClaude",     () => send(root, context, output, refresh)),
    vscode.commands.registerCommand("contextpoint.changeAiProvider", () => chooseProvider(context).then(refreshKey)),
    vscode.commands.registerCommand("contextpoint.resetSettings",    () => resetSettings(context).then(refreshKey)),
    vscode.commands.registerCommand("contextpoint.showHelp",         () => showHelp()),
    vscode.commands.registerCommand("contextpoint.connectClaudeCode", () => connectClaudeCode(root, context.extensionPath))
  );

  // Zero-input bootstrap: in a git repo with no saved state, auto-detect a
  // task from the last commit and seed important files. No typing required.
  // Async so a slow first git launch (antivirus) never blocks activation.
  if (!loadState(root)) {
    getAutoContextAsync(root).then((auto) => {
      // The user may have started a task while git was running.
      if (!auto.suggestedTask || loadState(root)) return;
      const created = initState(root, auto.suggestedTask);
      created.importantFiles = auto.importantFiles;
      created.autoDetected = true;
      saveState(root, created);
      provider.hydrate();
      provider.refresh();
    }).catch(() => {});
  }

  // First-run AI provider picker. If "Decide later" or dismissed, we'll
  // ask again on the next activation.
  if (getProvider(context) === undefined) {
    chooseProvider(context).then(refreshKey);
  }

  // Branch change → warn, rewrite CLAUDE.md with new git state, refresh.
  const branchWatcher = watchBranch(root, (newBranch, oldBranch) => {
    vscode.window
      .showWarningMessage(
        `Branch changed: ${oldBranch} → ${newBranch}. Contextpoint context may be stale.`,
        "Save Snapshot",
        "Dismiss"
      )
      .then((action) => {
        if (action === "Save Snapshot") {
          vscode.commands.executeCommand("contextpoint.savePoint");
        }
      });

    const current = loadState(root);
    if (current) {
      writeClaudeMd(root, current, getGitContext(root));
    }
    provider.hydrate();
    provider.refresh();
  });
  context.subscriptions.push(branchWatcher);

  vscode.window.setStatusBarMessage("$(bookmark) Contextpoint ready", 3000);
}

export function deactivate() {}
