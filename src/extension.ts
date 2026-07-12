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
import { CheckpointSidebarProvider } from "./views/SidebarProvider";
import { loadState, initState, saveState, getAutoContext, getGitContext } from "./core/index";
import { watchBranch } from "./core/git/watcher";
import { writeClaudeMd } from "./core/claudeMd";

export async function activate(context: vscode.ExtensionContext) {
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!root) return;

  const provider = new CheckpointSidebarProvider(root, context.extensionUri);
  provider.hasApiKey = await hasApiKey(context.secrets);
  provider.aiProvider = getProvider(context);

  const refresh = () => provider.refresh();
  const refreshKey = async () => {
    provider.hasApiKey = await hasApiKey(context.secrets);
    provider.aiProvider = getProvider(context);
    provider.refresh();
  };

  // Single reusable output view for compiled prompts and AI responses.
  const output = vscode.window.createOutputChannel("Checkpoint");

  context.subscriptions.push(
    output,
    vscode.window.registerWebviewViewProvider(
      CheckpointSidebarProvider.viewType,
      provider
    ),
    vscode.commands.registerCommand("checkpoint.startTask",     (value?: string) => startTask(root, value).then(refresh)),
    vscode.commands.registerCommand("checkpoint.renameTask",    (value?: string) => renameTask(root, value).then(refresh)),
    vscode.commands.registerCommand("checkpoint.addConstraint", (value?: string) => addConstraint(root, value).then(refresh)),
    vscode.commands.registerCommand("checkpoint.addNote",       (value?: string) => addNote(root, value).then(refresh)),
    vscode.commands.registerCommand("checkpoint.addFailed",     (value?: string) => addFailed(root, value).then(refresh)),
    vscode.commands.registerCommand("checkpoint.savePoint",     () => savePoint(root).then(refresh)),
    vscode.commands.registerCommand("checkpoint.compile",       () => compilePrompt(root, output).then(refresh)),
    vscode.commands.registerCommand("checkpoint.setApiKey",     () => setApiKey(context.secrets).then(refreshKey)),
    vscode.commands.registerCommand("checkpoint.send",          () => send(root, context, output, refresh)),
    vscode.commands.registerCommand("checkpoint.askClaude",     () => send(root, context, output, refresh)),
    vscode.commands.registerCommand("checkpoint.changeAiProvider", () => chooseProvider(context).then(refreshKey)),
    vscode.commands.registerCommand("checkpoint.resetSettings",    () => resetSettings(context).then(refreshKey))
  );

  // Zero-input bootstrap: in a git repo with no saved state, auto-detect a
  // task from the last commit and seed important files. No typing required.
  const existing = loadState(root);
  if (!existing) {
    const auto = getAutoContext(root);
    if (auto.suggestedTask && auto.suggestedTask !== "") {
      const created = initState(root, auto.suggestedTask);
      created.importantFiles = auto.importantFiles;
      created.autoDetected = true;
      saveState(root, created);
      provider.refresh();
    }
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
        `Branch changed: ${oldBranch} → ${newBranch}. Checkpoint context may be stale.`,
        "Save Checkpoint",
        "Dismiss"
      )
      .then((action) => {
        if (action === "Save Checkpoint") {
          vscode.commands.executeCommand("checkpoint.savePoint");
        }
      });

    const current = loadState(root);
    if (current) {
      writeClaudeMd(root, current, getGitContext(root));
    }
    provider.refresh();
  });
  context.subscriptions.push(branchWatcher);

  vscode.window.setStatusBarMessage("$(bookmark) Checkpoint ready", 3000);
}

export function deactivate() {}
