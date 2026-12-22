import * as vscode from "vscode";
import { startTask }     from "./commands/startTask";
import { renameTask }    from "./commands/renameTask";
import { setStatus }     from "./commands/setStatus";
import { browseArchive } from "./commands/browseArchive";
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
  getGitContextAsync,
} from "./core/index";
import { watchBranch } from "./core/git/watcher";
import { watchCommits } from "./core/git/commitWatcher";
import { watchState } from "./core/state/watcher";
import { ensureGitignored } from "./core/git/ignore";
import { writeClaudeMdUnlessTracked } from "./core/claudeMd";
import { warnClaudeMd } from "./commands/warnClaudeMd";

const DECLINED_KEY = "contextpoint.declinedStateFile";
// URI of the folder the user picked in a multi-root workspace.
const FOLDER_KEY = "contextpoint.activeFolder";

// Contextpoint keeps its state inside a folder, so most commands need one.
async function explainNoFolder(): Promise<void> {
  const open = "Open Folder";
  const choice = await vscode.window.showInformationMessage(
    "Contextpoint needs an open folder to store your task. Open a folder to get started.",
    open
  );
  if (choice === open) await vscode.commands.executeCommand("vscode.openFolder");
}

export async function activate(context: vscode.ExtensionContext) {
  const provider = new ContextpointSidebarProvider(undefined, context.extensionUri);
  provider.hasApiKey = await hasApiKey(context.secrets);
  provider.aiProvider = getProvider(context);

  // The folder in use. Undefined when the window has no folder open.
  let root: string | undefined;
  let session: vscode.Disposable | undefined;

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

  // Wraps a command that works on the folder in use: it reads the folder
  // when it runs, and explains instead of failing when there is none.
  const withRoot = <A extends unknown[]>(fn: (root: string, ...args: A) => unknown) =>
    async (...args: A) => {
      const r = root;
      if (!r) return explainNoFolder();
      return fn(r, ...args);
    };

  // Single reusable output view for compiled prompts and AI responses.
  const output = vscode.window.createOutputChannel("Contextpoint");

  // Shows the folder in use when the workspace has several.
  const folderStatus = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 0);
  folderStatus.command = "contextpoint.chooseFolder";

  // The saved choice if it is still in the workspace, otherwise the first folder.
  const pickFolder = (): vscode.WorkspaceFolder | undefined => {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const saved = context.workspaceState.get<string>(FOLDER_KEY);
    return folders.find((f) => f.uri.toString() === saved) ?? folders[0];
  };

  const useFolder = (folder: vscode.WorkspaceFolder | undefined) => {
    const next = folder?.uri.fsPath;
    const multiRoot = (vscode.workspace.workspaceFolders?.length ?? 0) > 1;

    if (folder && multiRoot) {
      folderStatus.text = `$(bookmark) ${folder.name}`;
      folderStatus.tooltip = `Contextpoint is using ${next}. Click to choose another folder.`;
      folderStatus.show();
    } else {
      folderStatus.hide();
    }

    if (next === root) {
      provider.setFolder(root, folder?.name, multiRoot);
      return;
    }
    session?.dispose();
    session = undefined;
    root = next;
    provider.setFolder(root, folder?.name, multiRoot);
    if (root) session = startSession(root, multiRoot ? folder?.name : undefined);
  };

  // Branch and commit events wait on async git, so their work runs one at a
  // time in event order: a slow older event can't overwrite a newer one.
  let watcherJobs: Promise<void> = Promise.resolve();
  const queueWatcherJob = (job: () => Promise<void>) => {
    watcherJobs = watcherJobs.then(job).catch((err) => console.error("Contextpoint:", err));
  };

  // Everything tied to one folder. Disposed when the folder in use changes.
  const startSession = (root: string, folderName: string | undefined): vscode.Disposable => {
    const disposables: vscode.Disposable[] = [];
    let active = true;
    const where = folderName ? `the ${folderName} folder` : "this repo";

    // MCP writes from the integrated terminal change neither Git nor window
    // focus. Redraw directly: hydrate() only redraws when Git data differs.
    disposables.push(watchState(root, () => provider.refresh()));

    // Keep every .mcp.json ever written alive across extension updates: the
    // launcher lives at a version-stable path and is re-pointed here, and a
    // config still naming a dead versioned path is silently healed, unless Git
    // tracks the file.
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
    // In a multi-root workspace, declining applies to that folder only.
    const declinedKey = folderName ? `${DECLINED_KEY}:${root}` : DECLINED_KEY;
    const declined =
      context.workspaceState.get<boolean>(DECLINED_KEY) || context.workspaceState.get<boolean>(declinedKey);
    if (!existing && (!corrupt || backupWorked(root)) && !declined) {
      getAutoContextAsync(root).then(async (auto) => {
        // The user may have started a task, or switched folders, while git was running.
        if (!active || !auto.suggestedTask || loadState(root)) return;
        const withIgnore = "Create and add to .gitignore";
        const plain = "Create";
        const never = folderName ? "Not in this folder" : "Not in this repo";
        const choice = await vscode.window.showInformationMessage(
          `Contextpoint wants to create .contextpoint/state.json in ${where} to track your task. Create it?`,
          withIgnore,
          plain,
          never
        );
        if (choice === never) {
          await context.workspaceState.update(declinedKey, true);
          return;
        }
        if (choice !== withIgnore && choice !== plain) return;
        // ...or while the prompt was open.
        if (loadState(root)) return;
        const created = initState(root, auto.suggestedTask);
        created.importantFiles = auto.importantFiles;
        created.autoDetected = true;
        saveState(root, created);
        if (choice === withIgnore) ensureGitignored(root, (m) => void vscode.window.showWarningMessage(m));
        provider.hydrate();
        provider.refresh();
      }).catch(() => {});
    }

    // Branch change → warn, rewrite CLAUDE.md with new git state, refresh.
    disposables.push(watchBranch(root, (newBranch, oldBranch) => {
      vscode.window
        .showWarningMessage(
          `You switched from ${oldBranch} to ${newBranch}. Your saved context still describes ${oldBranch}.`,
          "Save Snapshot",
          "Dismiss"
        )
        .then((action) => {
          if (action === "Save Snapshot") {
            savePoint(root).then(refresh);
          }
        });

      // A committed CLAUDE.md is left alone; the branch is shown in the sidebar.
      queueWatcherJob(async () => {
        if (!loadState(root)) return;
        const git = await getGitContextAsync(root);
        // Loaded after git answers, so saves made in the meantime are kept.
        const current = loadState(root);
        if (current) await writeClaudeMdUnlessTracked(root, current, git, warnClaudeMd);
      });
      refresh();
    }));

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
      disposables.push(watchCommits(root, (hash, message) => {
        queueWatcherJob(async () => {
          const git = await getGitContextAsync(root);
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
            refresh();
            // A committed CLAUDE.md is left alone; the checkpoint lives in state.
            await writeClaudeMdUnlessTracked(root, updated, git, warnClaudeMd);
          }
        });
      }));
    }

    return {
      dispose: () => {
        active = false;
        disposables.forEach((d) => d.dispose());
      },
    };
  };

  const chooseFolder = async () => {
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (folders.length === 0) return explainNoFolder();
    if (folders.length === 1) {
      vscode.window.showInformationMessage(`Contextpoint is using ${folders[0].name}, the only open folder.`);
      return;
    }
    const picked = await vscode.window.showQuickPick(
      folders.map((f) => ({
        label: f.name,
        description: f.uri.fsPath === root ? "in use" : undefined,
        detail: f.uri.fsPath,
        folder: f,
      })),
      { placeHolder: "Choose the folder Contextpoint works on" }
    );
    // The folder may have been removed while the picker was open.
    if (!picked || !vscode.workspace.workspaceFolders?.includes(picked.folder)) return;
    await context.workspaceState.update(FOLDER_KEY, picked.folder.uri.toString());
    useFolder(picked.folder);
  };

  context.subscriptions.push(
    output,
    folderStatus,
    { dispose: () => session?.dispose() },
    vscode.window.registerWebviewViewProvider(
      ContextpointSidebarProvider.viewType,
      provider
    ),
    vscode.commands.registerCommand("contextpoint.startTask",     withRoot((r, value?: string) => startTask(r, value).then(refresh))),
    vscode.commands.registerCommand("contextpoint.renameTask",    withRoot((r, value?: string) => renameTask(r, value).then(refresh))),
    vscode.commands.registerCommand("contextpoint.setStatus",     withRoot((r, value?: string) => setStatus(r, value).then(refresh))),
    vscode.commands.registerCommand("contextpoint.browseArchive",withRoot((r, id?: string) => browseArchive(r, id).then(refresh))),
    vscode.commands.registerCommand("contextpoint.addConstraint", withRoot((r, value?: string) => addConstraint(r, value).then(refresh))),
    vscode.commands.registerCommand("contextpoint.addNote",       withRoot((r, value?: string) => addNote(r, value).then(refresh))),
    vscode.commands.registerCommand("contextpoint.addFailed",     withRoot((r, value?: string) => addFailed(r, value).then(refresh))),
    vscode.commands.registerCommand("contextpoint.savePoint",     withRoot((r) => savePoint(r).then(refresh))),
    vscode.commands.registerCommand("contextpoint.compile",       withRoot((r) => compilePrompt(r, output).then(refresh))),
    vscode.commands.registerCommand("contextpoint.setApiKey",     () => setApiKey(context.secrets).then(refreshKey)),
    vscode.commands.registerCommand("contextpoint.send",          withRoot((r) => send(r, context, output, refresh))),
    vscode.commands.registerCommand("contextpoint.askClaude",     withRoot((r) => send(r, context, output, refresh))),
    vscode.commands.registerCommand("contextpoint.changeAiProvider", () => chooseProvider(context).then(refreshKey)),
    vscode.commands.registerCommand("contextpoint.resetSettings",    () => resetSettings(context).then(refreshKey)),
    vscode.commands.registerCommand("contextpoint.showHelp",         () => showHelp()),
    vscode.commands.registerCommand("contextpoint.connectClaudeCode", withRoot((r) =>
      connectClaudeCode(r, context.extensionPath, context.globalStorageUri.fsPath)
    )),
    vscode.commands.registerCommand("contextpoint.chooseFolder", chooseFolder),
    // Coming back to the window is the natural "what changed?" moment —
    // refresh the git cache so the sidebar reflects work done in terminals.
    vscode.window.onDidChangeWindowState((e) => {
      if (e.focused) provider.hydrate();
    }),
    // Folders opened, added or removed: keep the choice if it is still
    // there, otherwise fall back to the first remaining folder.
    vscode.workspace.onDidChangeWorkspaceFolders((e) => {
      const removedActive = e.removed.some((f) => f.uri.fsPath === root);
      if (removedActive) context.workspaceState.update(FOLDER_KEY, undefined);
      const next = pickFolder();
      useFolder(next);
      if (removedActive && next) {
        vscode.window.setStatusBarMessage(`$(bookmark) Contextpoint now uses ${next.name}`, 5000);
      }
    })
  );

  useFolder(pickFolder());

  if (root) vscode.window.setStatusBarMessage("$(bookmark) Contextpoint ready", 3000);
}

// After backupCorruptState renames the bad file away, the path is clear for
// a fresh init. Returns true only when nothing unreadable remains in place.
function backupWorked(root: string): boolean {
  return !loadStateEx(root).corrupt;
}

export function deactivate() {}
