import * as vscode from "vscode";
import fs from "fs";
import path from "path";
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
import { connectClaudeCode, writeLauncher, repairMcpConfig } from "./commands/connectMcp";
import {
  loadStateEx,
  backupCorruptState,
  initState,
  saveState,
  loadState,
  mutateState,
  getAutoContextAsync,
  getGitContext,
} from "./core/index";
import { watchBranch } from "./core/git/watcher";
import { watchCommits } from "./core/git/commitWatcher";
import { watchState } from "./core/state/watcher";
import { writeClaudeMd } from "./core/claudeMd";

const DECLINED_KEY = "contextpoint.declinedStateFile";

// Append `.contextpoint/` to the repo's .gitignore unless it's already covered.
function ensureGitignored(root: string) {
  const file = path.join(root, ".gitignore");
  const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const covered = current
    .split(/\r?\n/)
    .some((l) => [".contextpoint", ".contextpoint/", "/.contextpoint", "/.contextpoint/"].includes(l.trim()));
  if (covered) return;
  const sep = current === "" || current.endsWith("\n") ? "" : "\n";
  fs.writeFileSync(file, `${current}${sep}.contextpoint/\n`);
}

export async function activate(context: vscode.ExtensionContext) {
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!root) return;

  const provider = new ContextpointSidebarProvider(root, context.extensionUri);
  provider.hasApiKey = await hasApiKey(context.secrets);
  provider.aiProvider = getProvider(context);

  // Commands both re-render AND kick an async git refresh, so the changed-
  // files list tracks the working tree instead of freezing at first paint.
  const refresh = () => {
    provider.hydrate();
    provider.refresh();
  };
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
    vscode.commands.registerCommand("contextpoint.connectClaudeCode", () =>
      connectClaudeCode(root, context.extensionPath, context.globalStorageUri.fsPath)
    ),
    // Coming back to the window is the natural "what changed?" moment —
    // refresh the git cache so the sidebar reflects work done in terminals.
    vscode.window.onDidChangeWindowState((e) => {
      if (e.focused) provider.hydrate();
    }),
    // MCP writes from the integrated terminal change neither Git nor window
    // focus. Redraw directly: hydrate() only redraws when Git data differs.
    watchState(root, () => provider.refresh())
  );

  // Keep every .mcp.json ever written alive across extension updates: the
  // launcher lives at a version-stable path and is re-pointed here, and a
  // config still naming a dead versioned path is silently healed.
  const launcher = writeLauncher(context.globalStorageUri.fsPath, context.extensionPath);
  if (launcher) repairMcpConfig(root, launcher);

  // Bootstrap: in a git repo with no saved state, offer to auto-detect a task
  // from the last commit and seed important files. We never write into the
  // repo without asking; the prompt is non-blocking.
  // Async so a slow first git launch (antivirus) never blocks activation.
  // A CORRUPT state.json is never auto-overwritten: back it up first.
  const { state: existing, corrupt } = loadStateEx(root);
  if (corrupt) {
    const backup = backupCorruptState(root);
    vscode.window.showWarningMessage(
      backup
        ? `Contextpoint couldn't read your saved state, so it moved the file to ${backup}.`
        : "Contextpoint couldn't read your saved state or back it up, so it left the file alone."
    );
  }
  if (!existing && (!corrupt || backupWorked(root)) && !context.workspaceState.get<boolean>(DECLINED_KEY)) {
    getAutoContextAsync(root).then(async (auto) => {
      // The user may have started a task while git was running.
      if (!auto.suggestedTask || loadState(root)) return;
      const withIgnore = "Create and add to .gitignore";
      const plain = "Create";
      const never = "Not in this repo";
      const choice = await vscode.window.showInformationMessage(
        "Contextpoint wants to create .contextpoint/state.json in this repo to track your task. Create it?",
        withIgnore,
        plain,
        never
      );
      if (choice === never) {
        await context.workspaceState.update(DECLINED_KEY, true);
        return;
      }
      if (choice !== withIgnore && choice !== plain) return;
      // ...or while the prompt was open.
      if (loadState(root)) return;
      const created = initState(root, auto.suggestedTask);
      created.importantFiles = auto.importantFiles;
      created.autoDetected = true;
      saveState(root, created);
      if (choice === withIgnore) ensureGitignored(root);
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
        `You switched from ${oldBranch} to ${newBranch}. Your saved context still describes ${oldBranch}.`,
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
    refresh();
  });
  context.subscriptions.push(branchWatcher);

  // Every git commit is a free, already-written progress summary — record it
  // as a checkpoint automatically (opt-out via setting).
  let autoCheckpoint = true;
  try {
    autoCheckpoint = vscode.workspace
      .getConfiguration("contextpoint")
      .get<boolean>("autoSnapshotOnCommit", true);
  } catch {
    autoCheckpoint = true;
  }
  if (autoCheckpoint) {
    const commitWatcher = watchCommits(root, (hash, message) => {
      const git = getGitContext(root);
      const updated = mutateState(root, (s) => {
        // Dedupe: rebases/amends can re-report; skip if tip already recorded.
        if (s.checkpoints.at(-1)?.commit === hash) return;
        s.checkpoints.push({
          id: `cp_${Date.now()}`,
          createdAt: new Date().toISOString(),
          branch: git.branch ?? undefined,
          commit: hash,
          changedFiles: [],
          summary: message || "commit",
          autoDetected: true,
        });
      });
      if (updated) {
        writeClaudeMd(root, updated, git);
        refresh();
      }
    });
    context.subscriptions.push(commitWatcher);
  }

  vscode.window.setStatusBarMessage("$(bookmark) Contextpoint ready", 3000);
}

// After backupCorruptState renames the bad file away, the path is clear for
// a fresh init. Returns true only when nothing unreadable remains in place.
function backupWorked(root: string): boolean {
  return !loadStateEx(root).corrupt;
}

export function deactivate() {}
