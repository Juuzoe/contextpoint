import * as vscode from "vscode";
import { startTask }     from "./commands/startTask";
import { addConstraint } from "./commands/addConstraint";
import { addNote }       from "./commands/addNote";
import { addFailed }     from "./commands/addFailed";
import { savePoint }     from "./commands/savePoint";
import { compilePrompt } from "./commands/compilePrompt";
import { CheckpointSidebarProvider } from "./views/SidebarProvider";
import { loadState, initState, saveState, getAutoContext } from "./core/index";

export function activate(context: vscode.ExtensionContext) {
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!root) return;

  const provider = new CheckpointSidebarProvider(root, context.extensionUri);
  const refresh = () => provider.refresh();

  // Single reusable output view for compiled prompts.
  const output = vscode.window.createOutputChannel("Checkpoint");

  context.subscriptions.push(
    output,
    vscode.window.registerWebviewViewProvider(
      CheckpointSidebarProvider.viewType,
      provider
    ),
    vscode.commands.registerCommand("checkpoint.startTask",     (value?: string) => startTask(root, value).then(refresh)),
    vscode.commands.registerCommand("checkpoint.addConstraint", (value?: string) => addConstraint(root, value).then(refresh)),
    vscode.commands.registerCommand("checkpoint.addNote",       (value?: string) => addNote(root, value).then(refresh)),
    vscode.commands.registerCommand("checkpoint.addFailed",     (value?: string) => addFailed(root, value).then(refresh)),
    vscode.commands.registerCommand("checkpoint.savePoint",     () => savePoint(root).then(refresh)),
    vscode.commands.registerCommand("checkpoint.compile",       () => compilePrompt(root, output).then(refresh))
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

  vscode.window.setStatusBarMessage("$(bookmark) Checkpoint ready", 3000);
}

export function deactivate() {}
