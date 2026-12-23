import * as vscode from "vscode";
import * as path from "path";
import { loadState, getCachedGit, refreshGit, getAutoContextAsync, loadLedger, formatTokens } from "../core/index";
import { getChangedFilePaths, isChangedFilePath } from "../core/git/cache";
import { getLastAsk, isAskPending, clearLastAsk, CUT_OFF_NOTICE } from "../commands/askClaude";
import { getLastSend } from "../commands/send";
import { addSavedItem, changeSavedItem, removeSavedSnapshot } from "../commands/editItem";
import { checkpointKey, isItemKind } from "../core/state/store";
import { snapshotLine } from "../core/compiler/compile";
import { SavedCheckpoint } from "../core/state/types";
import { listArchivedTasks } from "../core/state/archive";
import { EMPTY_ARCHIVE_MESSAGE } from "../commands/browseArchive";

function esc(s: string | null | undefined): string {
  return (s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getNonce(): string {
  let text = "";
  const possible = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  for (let i = 0; i < 32; i++) {
    text += possible.charAt(Math.floor(Math.random() * possible.length));
  }
  return text;
}

const PROVIDER_LABEL: Record<string, string> = {
  code: "claude code",
  desktop: "claude app",
  browser: "claude.ai",
  api: "anthropic api",
};

export class ContextpointSidebarProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "contextpointView";

  private _view?: vscode.WebviewView;
  public hasApiKey = false;
  public aiProvider: "code" | "desktop" | "browser" | "api" | undefined = undefined;

  // Cached with a short TTL — only used in the no-task state, and computing
  // it shells out to git (git log). A forever-cache went stale the moment
  // the user made their first commit.
  private _autoSuggest: { value: string; at: number } | null = null;
  private _autoSuggestLoading = false;

  // Shown in the top bar when the workspace has several folders.
  private folderName: string | undefined;
  private multiRoot = false;

  // The archived-tasks list is read from disk only while it is open.
  public showArchive = false;

  // Snapshots opened for review, kept here so a re-render leaves them open.
  public openSnapshots = new Set<string>();

  constructor(
    private root: string | undefined,
    private readonly extensionUri: vscode.Uri
  ) {}

  // Point the sidebar at another folder, or at none.
  setFolder(root: string | undefined, folderName?: string, multiRoot = false): void {
    const changed = root !== this.root;
    this.root = root;
    this.folderName = folderName;
    this.multiRoot = multiRoot;
    if (changed) {
      this._autoSuggest = null;
      this.showArchive = false;
      this.openSnapshots.clear();
      this.hydrate();
    }
    this.refresh();
  }

  // Pull fresh git state off the main thread, then re-render when it lands.
  hydrate(): void {
    if (this.root) refreshGit(this.root, () => this.refresh());
  }

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ): void {
    this._view = webviewView;

    // A hidden/closed view disposes its webview; rendering into it throws.
    webviewView.onDidDispose(() => {
      if (this._view === webviewView) this._view = undefined;
    });

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };

    // First paint is instant (cache/HEAD read); real git state hydrates async.
    this.hydrate();

    webviewView.webview.onDidReceiveMessage(async (msg: { command?: string; value?: string; kind?: string; index?: number; text?: string }) => {
      // Visible in the Extension Development Host's Debug Console. Makes a
      // posted-vs-handled mismatch obvious instead of silently falling
      // through to `default: return`.
      console.log("[contextpoint] webview -> ext:", JSON.stringify(msg));

      switch (msg.command) {
        case "startTask":     await vscode.commands.executeCommand("contextpoint.startTask", msg.value); break;
        case "setUpClaude":   await vscode.commands.executeCommand("contextpoint.changeAiProvider"); break;
        case "renameTask":    await vscode.commands.executeCommand("contextpoint.renameTask", msg.value); break;
        case "setStatus":     await vscode.commands.executeCommand("contextpoint.setStatus"); break;
        case "addConstraint": await vscode.commands.executeCommand("contextpoint.addConstraint", msg.value); break;
        case "addNote":       await vscode.commands.executeCommand("contextpoint.addNote", msg.value); break;
        case "addFailed":     await vscode.commands.executeCommand("contextpoint.addFailed", msg.value); break;
        case "addNonGoal":    if (msg.value && this.root) await addSavedItem(this.root, "nonGoals", msg.value); break;
        case "addKeyFile":    if (msg.value && this.root) await addSavedItem(this.root, "importantFiles", msg.value); break;
        case "editItem":
          if (this.root && isItemKind(msg.kind) && typeof msg.index === "number" && typeof msg.text === "string" && msg.value) {
            await changeSavedItem(this.root, msg.kind, msg.index, msg.text, msg.value);
          }
          break;
        case "deleteItem":
          if (this.root && isItemKind(msg.kind) && typeof msg.index === "number" && typeof msg.text === "string") {
            await changeSavedItem(this.root, msg.kind, msg.index, msg.text, null);
          }
          break;
        case "toggleSnapshot":
          if (msg.value && !this.openSnapshots.delete(msg.value)) this.openSnapshots.add(msg.value);
          break;
        case "deleteSnapshot":
          if (this.root && msg.value) await removeSavedSnapshot(this.root, msg.value);
          break;
        case "openFile":
          // Only files the panel is listing can be opened.
          if (this.root && msg.value && isChangedFilePath(this.root, msg.value)) {
            await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(path.join(this.root, msg.value)));
          }
          return;
        case "toggleArchive": this.showArchive = !this.showArchive; break;
        case "restoreArchived":
          if (this.root && msg.value) {
            await vscode.commands.executeCommand("contextpoint.browseArchive", msg.value);
            this.showArchive = false;
          }
          break;
        case "openFolder":await vscode.commands.executeCommand("vscode.openFolder"); return;
        case "chooseFolder":  await vscode.commands.executeCommand("contextpoint.chooseFolder"); return;
        case "savePoint":     await vscode.commands.executeCommand("contextpoint.savePoint"); break;
        case "compile":       await vscode.commands.executeCommand("contextpoint.compile"); break;
        case "send":          await vscode.commands.executeCommand("contextpoint.send"); return;
        case "setApiKey":     await vscode.commands.executeCommand("contextpoint.setApiKey"); break;
        case "clearAsk":      clearLastAsk(); break;
        case "changeProvider": await vscode.commands.executeCommand("contextpoint.changeAiProvider"); break;
        case "resetSettings": await vscode.commands.executeCommand("contextpoint.resetSettings"); break;
        case "showHelp":      await vscode.commands.executeCommand("contextpoint.showHelp"); return;
        case "connectClaudeCode": await vscode.commands.executeCommand("contextpoint.connectClaudeCode"); return;
        default:
          console.warn("[contextpoint] unhandled webview command:", msg.command);
          return;
      }
      this.refresh();
    });

    this.render();
  }

  refresh(): void {
    this.render();
  }

  private render(): void {
    if (!this._view) return;
    try {
      this._view.webview.html = this.getHtml(this._view.webview);
    } catch {
      // Disposed between the check and the assignment — drop the reference
      // so later refreshes stop trying.
      this._view = undefined;
    }
  }

  private getHtml(webview: vscode.Webview): string {
    const root = this.root;
    const state = root ? loadState(root) : null;
    // Subprocess-free: branch from .git/HEAD, changed files from the async cache.
    const git = root ? getCachedGit(root) : { branch: "no git", changedFiles: [] as string[] };
    // A reply or send from another folder belongs to that folder, not this one.
    const ownFolder = <T extends { root?: string }>(x: T | null): T | null => (x && (!x.root || x.root === root) ? x : null);
    const ask = ownFolder(getLastAsk());
    const askPending = isAskPending();
    const lastSend = ownFolder(getLastSend());
    const nonce = getNonce();

    const noGit = git.branch === "no git";
    const provider = this.aiProvider;
    const isApi = provider === "api";
    const needsKey = isApi && !this.hasApiKey;

    // ---- Header: task name is click-to-rename ----
    let headerSection: string;
    if (state) {
      const branchTag = !noGit ? `<span class="branch">${esc(git.branch)}</span>` : "";
      headerSection = `
        <div class="section">
          <div class="status">
            <div class="status-left">
              <span class="dot ${state.status}"></span>
              <button class="goal-btn" data-action="renameTask" data-ph="rename task" data-prefill="${esc(state.taskGoal)}" title="Click to rename this task">${esc(state.taskGoal)}</button>
              ${state.autoDetected ? `<span class="autotag" title="Detected from your latest git commit">[auto]</span>` : ""}
              <button class="status-btn" data-cmd="setStatus" title="Click to set active, paused or done">${state.status}</button>
            </div>
            ${branchTag}
          </div>
        </div>`;
    } else {
      // Compute the git-derived suggestion at most once a minute.
      // Async: render with what we have now, re-render once it lands.
      const stale = !this._autoSuggest || Date.now() - this._autoSuggest.at > 60_000;
      if (root && stale && !this._autoSuggestLoading) {
        this._autoSuggestLoading = true;
        getAutoContextAsync(root)
          .then((a) => a.suggestedTask || "")
          .catch(() => "")
          .then((value) => {
            this._autoSuggestLoading = false;
            // A suggestion for a folder no longer in use is dropped.
            if (this.root !== root) return;
            this._autoSuggest = { value, at: Date.now() };
            this.render();
          });
      }
      const suggested = this._autoSuggest?.value ?? "";
      const suggest = suggested
        ? `<button class="usethis" data-action="startTask" data-prefill="${esc(suggested)}" data-ph="start task">start: ${esc(suggested)}</button>`
        : `<button class="goal-btn muted" data-action="startTask" data-ph="describe the task">click to name a task</button>`;
      headerSection = `
        <div class="section">
          <div class="status">
            <div class="status-left">
              <span class="dot idle"></span>
              ${suggest}
            </div>
          </div>
        </div>`;
    }

    // ---- Actions: only meaningful once a task exists ----
    const actionsSection = state
      ? `
      <div class="section">
        <div class="actions">
          <button class="chip" data-action="addConstraint" data-ph="constraint: don't ..." title="A rule Claude must not violate">+ constraint</button>
          <button class="chip" data-action="addFailed"     data-ph="what already failed?" title="A dead end you already hit. Claude won't suggest it again.">+ failed</button>
          <button class="chip" data-action="addNote"       data-ph="note"                 title="Reference info about the codebase or task">+ note</button>
          <button class="chip" data-action="addNonGoal"    data-ph="out of scope: ..."    title="Something this task should not do">+ non-goal</button>
          <button class="chip" data-action="addKeyFile"    data-ph="path/to/file"         title="A file that matters for this task">+ key file</button>
        </div>
        <button class="chip checkpoint full" data-cmd="savePoint" title="Snapshot current progress with branch, commit, and a summary">&#9673; save snapshot</button>
        <div class="inputrow" id="inputrow" style="display:none;">
          <input class="inlineinput" id="inlineinput" type="text" aria-label="Context entry" />
          <button class="savebtn" id="savebtn">save</button>
        </div>
      </div>`
      : `
      <div class="section">
        <div class="inputrow" id="inputrow" style="display:none;">
          <input class="inlineinput" id="inlineinput" type="text" aria-label="Context entry" />
          <button class="savebtn" id="savebtn">save</button>
        </div>
      </div>`;

    // ---- Saved context ----
    // Each item gets edit/delete buttons. The original text rides along so the
    // handler can detect a stale index (state.json changed under the sidebar).
    const itemRow = (kind: string, cls: string, text: string, i: number) => `
          <div class="item ${cls}">
            <span class="item-text">${esc(text)}</span>
            <span class="item-actions">
              <button class="item-btn" data-edit="${kind}" data-index="${i}" data-text="${esc(text)}" title="Edit" aria-label="Edit">&#9998;</button>
              <button class="item-btn" data-del="${kind}" data-index="${i}" data-text="${esc(text)}" title="Delete" aria-label="Delete">&times;</button>
            </span>
          </div>`;
    const constraintsSection = state && state.constraints.length
      ? `
        <div class="section">
          <div class="label-row">
            <span class="label">constraints</span>
            <span class="badge">${state.constraints.length}</span>
          </div>
          ${state.constraints.map((c, i) => itemRow("constraints", "constraint", c, i)).join("")}
        </div>`
      : "";

    const nonGoalsSection = state && state.nonGoals.length
      ? `
        <div class="section">
          <div class="label-row">
            <span class="label">non-goals</span>
            <span class="badge">${state.nonGoals.length}</span>
          </div>
          ${state.nonGoals.map((n, i) => itemRow("nonGoals", "nongoal", n, i)).join("")}
        </div>`
      : "";

    const keyFilesSection = state && state.importantFiles.length
      ? `
        <div class="section">
          <div class="label-row">
            <span class="label">key files</span>
            <span class="badge">${state.importantFiles.length}</span>
          </div>
          ${state.importantFiles.map((f, i) => itemRow("importantFiles", "keyfile", f, i)).join("")}
        </div>`
      : "";

    const failedSection = state && state.failedAttempts.length
      ? `
        <div class="section">
          <div class="label-row">
            <span class="label">failed attempts</span>
            <span class="badge">${state.failedAttempts.length}</span>
          </div>
          ${state.failedAttempts.map((f, i) => itemRow("failedAttempts", "failed", f, i)).join("")}
        </div>`
      : "";

    const notesSection = state && state.notes.length
      ? `
        <div class="section">
          <div class="label-row">
            <span class="label">notes</span>
            <span class="badge">${state.notes.length}</span>
          </div>
          ${state.notes.map((n, i) => itemRow("notes", "note", n, i)).join("")}
        </div>`
      : "";

    // ---- Snapshots: newest first. Only the newest one goes into prompts ----
    const checkpoints = state?.checkpoints ?? [];
    const snapshotRow = (c: SavedCheckpoint, latest: boolean) => {
      const key = checkpointKey(c);
      const open = this.openSnapshots.has(key);
      const files = c.changedFiles.length;
      const meta = [
        c.autoDetected ? "from commit" : "saved",
        c.createdAt ? `${c.createdAt.slice(0, 19).replace("T", " ")} UTC` : "",
        c.branch ?? "",
        c.commit ?? "",
        files ? `${files} changed file${files === 1 ? "" : "s"}` : "",
        latest ? "in prompts now" : "",
      ].filter(Boolean).map(esc).join(" &middot; ");
      const line = snapshotLine(c);
      const review = open
        ? `
            <div class="snapshot-review">
              <div class="file-path">${latest ? "In prompts now:" : "In prompts once it is the newest snapshot:"}</div>
              <div class="snapshot-content">${esc(line || "(nothing)")}</div>
            </div>`
        : "";
      return `
          <div class="item snapshot">
            <span class="item-text">${esc(c.summary || "(no summary)")}<br /><span class="file-path">${meta}</span>${review}</span>
            <button class="link" data-snapshot="${key}" aria-expanded="${open}" title="Show what this snapshot puts into prompts">${open ? "hide" : "view"}</button>
            <button class="item-btn" data-snapshot-del="${key}" title="Delete" aria-label="Delete snapshot">&times;</button>
          </div>`;
    };
    const snapshotsSection = `
        <div class="section">
          <div class="label-row">
            <span class="label">snapshots</span>
            <span class="badge">${checkpoints.length}</span>
          </div>
          ${checkpoints.length
            ? checkpoints.map((c, i) => snapshotRow(c, i === checkpoints.length - 1)).reverse().join("")
            : `<div class="no-folder-text">No snapshots yet.</div>`}
        </div>`;

    // ---- The primary action: SEND ----
    const routeLabel = provider
      ? `via ${PROVIDER_LABEL[provider]}`
      : "pick a claude provider";
    const noTask = !state;
    const ledger = root ? loadLedger(root) : { sends: 0, tokensSaved: 0 };
    const lastLine = lastSend
      ? `~${formatTokens(lastSend.promptTokens)} tok sent &middot; est. ~${formatTokens(ledger.tokensSaved)} tok trimmed vs. full context so far &middot; ${esc(
          new Date(lastSend.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
        )}`
      : ledger.sends > 0
      ? `${ledger.sends} sends &middot; est. ~${formatTokens(ledger.tokensSaved)} tok trimmed vs. full context so far`
      : noTask
      ? "name a task, then send with one click"
      : provider
      ? "one click compiles context and sends"
      : "pick a provider to enable one-click sending";
    const sendLabel = askPending
      ? "sending..."
      : noTask
      ? "name a task first"
      : provider
      ? "send to claude"
      : "set up claude →";

    // The button routes by what it actually says. With no provider it opens
    // the picker; with no task it starts one. Only disable while a send is
    // genuinely in flight — a disabled button swallows the click entirely,
    // which reads as "the button does nothing".
    const sendCmd = noTask ? "startTask" : provider ? "send" : "setUpClaude";
    const sendDisabled = askPending ? "disabled" : "";
    const kbd = process.platform === "darwin" ? "Cmd+Alt+S" : "Ctrl+Alt+S";
    const sendTitle = noTask
      ? "No task yet. Click to name one."
      : provider
      ? `Compile your context and send it to Claude (${kbd})`
      : "Choose how Contextpoint should send your context to Claude";

    const respBlock = isApi && ask
      ? (() => {
          // A cut-short stream has no final token counts to show.
          const meta = ask.ok
            ? ask.incomplete
              ? esc(ask.model ?? "")
              : `${esc(ask.model ?? "")}  &middot;  ${ask.inputTokens ?? 0}/${ask.outputTokens ?? 0} tok`
            : "error";
          const cls = ask.ok ? "resp" : "resp err";
          // Above the text: the reply box scrolls, so a footer could be missed.
          const notice = ask.truncated ? CUT_OFF_NOTICE : ask.incomplete;
          const cutOff = notice
            ? `<div class="resp-cutoff" role="status">${esc(notice)}</div>`
            : "";
          return `
            <div class="${cls}">
              <div class="resp-head">
                <span class="resp-meta">${meta}</span>
                <button class="dismiss" data-cmd="clearAsk">dismiss</button>
              </div>
              ${cutOff}${esc(ask.text)}
            </div>`;
        })()
      : "";

    const utilityRow = (() => {
      const items: string[] = [];
      if (provider) items.push(`<button class="link" data-cmd="changeProvider" title="Choose a different Claude target">change</button>`);
      else items.push(`<button class="link" data-cmd="changeProvider" title="Choose a Claude target">choose provider</button>`);
      items.push(`<button class="link" data-cmd="compile" title="Copy the prompt to the clipboard without opening Claude">copy</button>`);
      if (needsKey) items.push(`<button class="link primary-link" data-cmd="setApiKey">add api key</button>`);
      else if (isApi) items.push(`<button class="link" data-cmd="setApiKey" title="Replace your Anthropic API key">change key</button>`);
      return items.join(`<span class="link-sep">&middot;</span>`);
    })();

    const shortcutHint = provider && !noTask ? `<span class="kbd">${kbd}</span>` : "";
    const sendSection = `
      <div class="section send-section">
        <button class="send-btn" data-cmd="${sendCmd}" ${sendDisabled} title="${esc(sendTitle)}">${sendLabel}</button>
        <div class="route">${routeLabel} ${shortcutHint}</div>
        <div class="stats">${lastLine}</div>
        <div class="ai-links">${utilityRow}</div>
        ${respBlock}
      </div>`;

    // ---- MCP: one-click connect (only relevant when using Claude Code) ----
    const mcpSection = provider === "code"
      ? `
        <div class="section mcp-section">
          <button class="mcp-btn" data-cmd="connectClaudeCode" title="Write .mcp.json so Claude Code can read and update your context">connect claude code</button>
          <div class="mcp-help">Lets Claude Code read &amp; update your context automatically. One click writes the config; approve it once in Claude Code.</div>
        </div>`
      : "";

    // ---- Changed files ----
    const filesSection = !noGit && git.changedFiles.length
      ? `
        <div class="section files-section">
          <div class="label">changed files (${git.changedFiles.length})</div>
          ${git.changedFiles
            .map((f) => {
              const files = root ? getChangedFilePaths(root, f) : [];
              // Roll-up entries like "(+3 lockfile/generated files)" aren't
              // files, so there is nothing to open.
              if (!files.length) return `<div class="file"><span class="sq">&#9642;</span>${esc(f)}</div>`;
              return files
                .map((file) => `<button class="file file-open" data-open="${esc(file)}" title="Open ${esc(file)}"><span class="sq">&#9642;</span><span class="file-text"><span>${esc(file.split("/").pop())}</span> <span class="file-path">${esc(file)}</span></span></button>`)
                .join("");
            })
            .join("")}
        </div>`
      : "";

    // ---- Folder: which one is in use, and how to change it ----
    const folderButton = root && this.multiRoot
      ? `<button class="folder-btn" data-cmd="chooseFolder" title="Contextpoint is using ${esc(root)}. Click to choose another folder.">folder: ${esc(this.folderName ?? root)} &#9662;</button>`
      : "";

    const archiveButton = root
      ? `<button class="folder-btn archive-btn" data-cmd="toggleArchive" title="Archived tasks">${this.showArchive ? "hide archived" : "archived"}</button>`
      : "";

    // ---- Archived tasks: listed only while open ----
    const archiveSection = root && this.showArchive
      ? (() => {
          const tasks = listArchivedTasks(root);
          const rows = tasks.length
            ? tasks
                .map((t) => {
                  const meta = [
                    t.status,
                    `${t.archivedAt.slice(0, 16).replace("T", " ")} UTC`,
                    t.branch ?? "",
                    `${t.constraints} constraints`,
                    `${t.checkpoints} snapshots`,
                  ].filter(Boolean).map(esc).join(" &middot; ");
                  return `
          <div class="item archived">
            <span class="item-text">${esc(t.taskGoal || "(untitled)")}<br /><span class="file-path">${meta}</span></span>
            <button class="link" data-restore="${esc(t.id)}" title="Make this the current task. The current task is archived first.">restore</button>
          </div>`;
                })
                .join("")
            : `<div class="no-folder-text">${esc(EMPTY_ARCHIVE_MESSAGE)}</div>`;
          return `
        <div class="section archive-section">
          <div class="label-row">
            <span class="label">archived tasks</span>
            <span class="badge">${tasks.length}</span>
          </div>
          ${rows}
        </div>`;
        })()
      : "";

    // With no folder there is nowhere to keep a task, so say so instead.
    // The hidden input row stays because the page script expects it.
    const body = root
      ? [
          archiveSection,
          headerSection,
          actionsSection,
          constraintsSection,
          nonGoalsSection,
          failedSection,
          notesSection,
          keyFilesSection,
          sendSection,
          mcpSection,
          snapshotsSection,
          filesSection,
        ].join("\n")
      : `
      <div class="section no-folder">
        <div class="no-folder-text">No folder is open. Contextpoint keeps your task in the folder you work in, so open one to get started.</div>
        <button class="mcp-btn" data-cmd="openFolder" title="Open a folder in this window">open folder</button>
        <div class="inputrow" id="inputrow" style="display:none;">
          <input class="inlineinput" id="inlineinput" type="text" aria-label="Context entry" />
          <button class="savebtn" id="savebtn">save</button>
        </div>
      </div>`;

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <style nonce="${nonce}">
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; }
    body {
      font-family: var(--vscode-editor-font-family);
      font-size: 12px;
      line-height: 1.4;
      color: var(--vscode-editor-foreground);
      background: var(--vscode-editor-background);
      overflow-y: auto;
      overflow-x: hidden;
    }
    ::-webkit-scrollbar { width: 4px; }
    ::-webkit-scrollbar-thumb { background: var(--vscode-scrollbarSlider-background); }
    ::-webkit-scrollbar-thumb:hover { background: var(--vscode-scrollbarSlider-hoverBackground); }

    .section {
      padding: 8px 10px;
      border-bottom: 1px solid var(--vscode-widget-border, var(--vscode-editorWidget-border));
    }
    .section:last-child { border-bottom: none; }
    .send-section { padding: 10px; }

    /* ---- Top bar: info button in the top-right corner ---- */
    .topbar {
      display: flex;
      justify-content: flex-end;
      padding: 4px 6px 0;
    }
    .info-btn {
      width: 16px;
      height: 16px;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 0;
      border: 1px solid var(--vscode-descriptionForeground);
      border-radius: 50%;
      background: transparent;
      color: var(--vscode-descriptionForeground);
      font-family: Georgia, "Times New Roman", serif;
      font-style: italic;
      font-size: 11px;
      line-height: 1;
      cursor: pointer;
      opacity: 0.65;
    }
    .info-btn:hover {
      opacity: 1;
      color: var(--vscode-editor-foreground);
      border-color: var(--vscode-editor-foreground);
    }
    .folder-btn {
      margin-right: auto;
      min-width: 0;
      background: transparent;
      border: none;
      padding: 0 4px;
      color: var(--vscode-descriptionForeground);
      font-family: var(--vscode-editor-font-family);
      font-size: 10px;
      cursor: pointer;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .folder-btn:hover { color: var(--vscode-editor-foreground); }
    .archive-btn { margin-right: 6px; flex: none; }
    .archived { border-color: #666; align-items: center; }
    .no-folder-text {
      font-size: 11px;
      color: var(--vscode-descriptionForeground);
      margin-bottom: 8px;
    }

    /* ---- Header ---- */
    .status { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .status-left { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; }
    .dot { width: 6px; height: 6px; border-radius: 50%; flex: none; }
    .dot.active { background: #4CAF50; }
    .dot.paused { background: #FFB74D; }
    .dot.done { background: #4FC3F7; }
    .dot.idle { background: #666; }
    .status-btn {
      flex: none;
      background: transparent;
      border: 1px solid var(--vscode-widget-border, var(--vscode-editorWidget-border));
      border-radius: 2px;
      padding: 0 4px;
      color: var(--vscode-descriptionForeground);
      font-family: var(--vscode-editor-font-family);
      font-size: 10px;
      cursor: pointer;
    }
    .status-btn:hover { color: var(--vscode-editor-foreground); border-color: var(--vscode-editor-foreground); }
    .goal-btn {
      background: transparent;
      border: none;
      padding: 0;
      color: var(--vscode-editor-foreground);
      font-family: var(--vscode-editor-font-family);
      font-size: 13px;
      font-weight: 500;
      text-align: left;
      cursor: pointer;
      min-width: 0;
      flex: 1;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .goal-btn:hover { text-decoration: underline; text-decoration-color: var(--vscode-descriptionForeground); }
    .goal-btn.muted { color: var(--vscode-descriptionForeground); font-weight: 400; }
    .autotag {
      flex: none;
      font-size: 9px;
      opacity: 0.5;
      color: var(--vscode-descriptionForeground);
      white-space: nowrap;
    }
    .branch {
      flex: none;
      background: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground);
      padding: 1px 5px;
      font-size: 10px;
      font-family: var(--vscode-editor-font-family);
      white-space: nowrap;
    }
    .usethis {
      background: transparent;
      border: 1px dashed var(--vscode-widget-border, var(--vscode-editorWidget-border));
      color: var(--vscode-editor-foreground);
      font-family: var(--vscode-editor-font-family);
      font-size: 12px;
      cursor: pointer;
      opacity: 0.9;
      text-align: left;
      min-width: 0;
      flex: 1;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      padding: 4px 6px;
    }
    .usethis:hover {
      opacity: 1;
      border-color: var(--vscode-editor-foreground);
      background: var(--vscode-list-hoverBackground);
    }
    .goal-btn.muted {
      border: 1px dashed var(--vscode-widget-border, var(--vscode-editorWidget-border));
      padding: 4px 6px;
    }
    .goal-btn.muted:hover {
      border-color: var(--vscode-editor-foreground);
      color: var(--vscode-editor-foreground);
      text-decoration: none;
    }

    /* ---- Chips (3 columns) ---- */
    .actions {
      display: grid;
      grid-template-columns: 1fr 1fr 1fr;
      gap: 4px;
      margin-bottom: 4px;
    }
    .chip {
      height: 24px;
      display: flex;
      align-items: center;
      justify-content: flex-start;
      background: transparent;
      border: none;
      border-left: 2px solid transparent;
      color: var(--vscode-descriptionForeground);
      font-family: var(--vscode-editor-font-family);
      font-size: 11px;
      cursor: pointer;
      padding: 0 4px;
      user-select: none;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .chip:hover {
      color: var(--vscode-editor-foreground);
      background: var(--vscode-list-hoverBackground);
      border-left: 2px solid var(--vscode-editor-foreground);
    }
    .chip.full { width: 100%; margin-top: 2px; }
    .chip.contextpoint { opacity: 0.55; justify-content: center; }
    .chip.contextpoint:hover { opacity: 1; }

    /* ---- Inline input ---- */
    .inputrow { display: flex; align-items: center; gap: 6px; margin-top: 6px; }
    .inlineinput {
      flex: 1;
      width: 100%;
      background: var(--vscode-input-background);
      border: 1px solid var(--vscode-focusBorder);
      border-radius: 0;
      padding: 4px 6px;
      font-family: var(--vscode-editor-font-family);
      font-size: 11px;
      color: var(--vscode-input-foreground, var(--vscode-editor-foreground));
    }
    .inlineinput:focus { outline: none; }
    .savebtn {
      background: transparent;
      border: none;
      color: var(--vscode-editor-foreground);
      font-family: var(--vscode-editor-font-family);
      font-size: 10px;
      letter-spacing: 0.1em;
      cursor: pointer;
    }

    /* ---- Labels & items ---- */
    .label {
      font-size: 11px;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      font-weight: 400;
      color: var(--vscode-descriptionForeground);
    }
    .label-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 4px;
    }
    .badge {
      min-width: 16px;
      height: 16px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 0 4px;
      font-size: 10px;
      background: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground);
    }
    .item {
      padding: 3px 8px 3px 10px;
      font-size: 11px;
      border-left: 2px solid;
      margin: 1px 0;
      color: var(--vscode-editor-foreground);
      word-break: break-word;
    }
    .item { display: flex; align-items: flex-start; gap: 4px; }
    .item-text { flex: 1; min-width: 0; }
    .item-actions { flex: none; display: flex; opacity: 0; }
    .item:hover .item-actions, .item:focus-within .item-actions { opacity: 1; }
    .item-btn {
      background: transparent;
      border: none;
      padding: 0 3px;
      color: var(--vscode-descriptionForeground);
      font-size: 12px;
      line-height: 1.2;
      cursor: pointer;
    }
    .item-btn:hover { color: var(--vscode-editor-foreground); }
    .constraint { border-color: #4FC3F7; }
    .failed { border-color: #FFB74D; }
    .note { border-color: #888; }
    .nongoal { border-color: #BA68C8; }
    .keyfile { border-color: #81C784; }
    .snapshot { border-color: #4CAF50; margin: 4px 0; }
    .snapshot-review { margin-top: 4px; }
    .snapshot-content {
      padding: 4px 6px;
      background: var(--vscode-textBlockQuote-background, transparent);
      white-space: pre-wrap;
    }

    /* ---- SEND: the star ---- */
    .send-btn {
      background: var(--vscode-editor-foreground);
      color: var(--vscode-editor-background);
      border: none;
      border-radius: 0;
      width: 100%;
      height: 32px;
      font-size: 11px;
      letter-spacing: 0.16em;
      text-transform: uppercase;
      font-family: var(--vscode-editor-font-family);
      font-weight: 600;
      cursor: pointer;
    }
    .send-btn:hover { opacity: 0.88; }
    .send-btn[disabled] { opacity: 0.5; cursor: progress; }
    .route {
      margin-top: 5px;
      font-size: 10px;
      letter-spacing: 0.06em;
      color: var(--vscode-descriptionForeground);
      text-align: center;
    }
    .stats {
      font-size: 11px;
      color: var(--vscode-descriptionForeground);
      text-align: center;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .kbd {
      display: inline-block;
      padding: 0 4px;
      margin-left: 4px;
      font-size: 11px;
      border: 1px solid var(--vscode-widget-border, var(--vscode-editorWidget-border));
      border-radius: 2px;
      font-family: var(--vscode-editor-font-family);
      color: var(--vscode-descriptionForeground);
    }

    /* ---- Links row ---- */
    .ai-links {
      display: flex;
      align-items: center;
      justify-content: center;
      flex-wrap: wrap;
      gap: 4px;
      margin-top: 8px;
    }
    .link {
      background: transparent;
      border: none;
      padding: 0;
      color: var(--vscode-descriptionForeground);
      font-family: var(--vscode-editor-font-family);
      font-size: 11px;
      cursor: pointer;
    }
    .link:hover { color: var(--vscode-editor-foreground); }
    .link.primary-link { color: var(--vscode-textLink-foreground, #4FC3F7); }
    .link-sep {
      color: var(--vscode-descriptionForeground);
      opacity: 0.35;
      font-size: 10px;
    }

    /* ---- API response ---- */
    .resp {
      margin-top: 10px;
      border-left: 2px solid var(--vscode-textLink-foreground, #4FC3F7);
      padding: 6px 8px;
      background: var(--vscode-textBlockQuote-background, transparent);
      font-size: 11px;
      max-height: 260px;
      overflow-y: auto;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .resp.err { border-color: #E57373; color: var(--vscode-errorForeground, #E57373); }
    .resp-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 6px;
      font-size: 9px;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: var(--vscode-descriptionForeground);
    }
    .resp-meta { opacity: 0.7; }
    .resp-cutoff {
      margin-bottom: 6px;
      padding: 4px 6px;
      border: 1px solid var(--vscode-editorWarning-foreground, #FFB74D);
      color: var(--vscode-editorWarning-foreground, #FFB74D);
      font-weight: 600;
    }
    .dismiss {
      background: transparent;
      border: none;
      color: var(--vscode-descriptionForeground);
      font-family: var(--vscode-editor-font-family);
      font-size: 10px;
      cursor: pointer;
      opacity: 0.6;
    }
    .dismiss:hover { opacity: 1; }

    /* ---- MCP connect ---- */
    .mcp-btn {
      width: 100%;
      height: 26px;
      background: transparent;
      border: 1px solid var(--vscode-widget-border, var(--vscode-editorWidget-border));
      border-radius: 0;
      color: var(--vscode-editor-foreground);
      font-family: var(--vscode-editor-font-family);
      font-size: 10px;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      cursor: pointer;
    }
    .mcp-btn:hover {
      background: var(--vscode-list-hoverBackground);
      border-color: var(--vscode-editor-foreground);
    }
    .mcp-help {
      font-size: 10px;
      color: var(--vscode-descriptionForeground);
      opacity: 0.75;
      margin: 6px 0 0;
      line-height: 1.4;
    }

    /* ---- Files ---- */
    .files-section { opacity: 0.85; }
    .files-section:hover { opacity: 1; }
    .file {
      display: flex;
      align-items: center;
      gap: 6px;
      font-family: var(--vscode-editor-font-family);
      font-size: 11px;
      color: var(--vscode-editor-foreground);
      padding: 2px 0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .file-open {
      width: 100%;
      background: transparent;
      border: none;
      text-align: left;
      cursor: pointer;
    }
    .file-open:hover { background: var(--vscode-list-hoverBackground); }
    /* Paths wrap so that their differences stay visible in a narrow panel. */
    .file-text { min-width: 0; white-space: pre-wrap; word-break: break-all; }
    .file-path { font-size: 10px; color: var(--vscode-descriptionForeground); }
    .sq {color: var(--vscode-terminal-ansiYellow, #FFB74D); font-size: 10px; flex: none; }
  </style>
</head>
<body>
  <div class="topbar">
    ${folderButton}
    ${archiveButton}
    <button class="info-btn" data-cmd="showHelp" title="How Contextpoint works" aria-label="How Contextpoint works">i</button>
  </div>
  ${body}

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    // Saved UI state only applies to the folder it was saved in: an input
    // opened for one folder must not reappear, prefilled, in another.
    const FOLDER = ${JSON.stringify(root ?? "").replace(/</g, "\\u003c")};
    const row = document.getElementById('inputrow');
    const input = document.getElementById('inlineinput');
    const saveBtn = document.getElementById('savebtn');
    let activeAction = null;
    let activeExtra = null;
    let opener = null;

    // Every refresh replaces the whole document. Persist the inline input and
    // the focused control through getState/setState, so a background re-render
    // (git refresh, MCP write) can't wipe typing or drop keyboard focus.
    let lastFocusKey = null;
    let inputFocused = false;

    // A stable selector for a control, so it can be found after a re-render.
    function focusKey(el) {
      if (!el || el === document.body) return null;
      if (el.id) return '#' + el.id;
      const a = el.getAttribute('data-action');
      if (a) return '[data-action="' + a + '"]';
      const c = el.getAttribute('data-cmd');
      if (c) return '[data-cmd="' + c + '"]';
      const o = el.getAttribute('data-open');
      if (o) return '[data-open="' + CSS.escape(o) + '"]';
      for (const k of ['data-snapshot', 'data-snapshot-del']) {
        const id = el.getAttribute(k);
        if (id) return '[' + k + '="' + id + '"]';
      }
      // Per-item edit/delete buttons repeat, so the key needs the index too.
      for (const k of ['data-edit', 'data-del']) {
        const kind = el.getAttribute(k);
        if (kind) return '[' + k + '="' + kind + '"][data-index="' + el.getAttribute('data-index') + '"]';
      }
      return null;
    }
    function findByKey(key) {
      return key ? document.querySelector(key) : null;
    }
    function saveUiState() {
      const ui = { folder: FOLDER, focusKey: lastFocusKey, inputFocused };
      if (activeAction) {
        Object.assign(ui, {
          activeAction,
          activeExtra,
          openerKey: focusKey(opener),
          value: input.value,
          ph: input.placeholder,
        });
      }
      vscode.setState(ui);
    }

    function openInput(action, ph, prefill, from, extra) {
      activeAction = action;
      activeExtra = extra || null;
      opener = from || null;
      input.placeholder = ph || '';
      input.setAttribute('aria-label', ph || 'Context entry');
      input.value = prefill || '';
      row.style.display = 'flex';
      input.focus();
      if (prefill) input.select();
      saveUiState();
    }
    function closeInput() {
      const hadFocus = document.activeElement === input;
      activeAction = null;
      activeExtra = null;
      input.value = '';
      row.style.display = 'none';
      if (hadFocus && opener && opener.isConnected) opener.focus();
      saveUiState();
    }
    function submitInput() {
      const v = input.value.trim();
      const action = activeAction;
      const extra = activeExtra;
      closeInput();
      if (action && v) {
        vscode.postMessage(Object.assign({ command: action, value: v }, extra));
      }
    }

    input.addEventListener('input', saveUiState);
    document.addEventListener('focusin', (e) => {
      inputFocused = e.target === input;
      lastFocusKey = focusKey(inputFocused ? opener : e.target);
      saveUiState();
    });

    // Restore an in-progress input, then focus, after a re-render.
    const saved = vscode.getState();
    const prev = saved && saved.folder === FOLDER ? saved : null;
    if (!prev && saved) vscode.setState(null);
    if (prev) {
      lastFocusKey = prev.focusKey || null;
      const restoreInput = Boolean(prev.activeAction && row);
      if (restoreInput) {
        activeAction = prev.activeAction;
        activeExtra = prev.activeExtra || null;
        opener = findByKey(prev.openerKey);
        input.placeholder = prev.ph || '';
        input.setAttribute('aria-label', prev.ph || 'Context entry');
        input.value = prev.value || '';
        row.style.display = 'flex';
      }
      if (restoreInput && prev.inputFocused) {
        input.focus();
      } else {
        const el = findByKey(prev.focusKey);
        if (el && el !== input && el.offsetParent !== null) el.focus();
      }
    }

    // All [data-action] elements open the input row
    document.querySelectorAll('[data-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.getAttribute('data-action');
        if (activeAction === action) { closeInput(); return; }
        openInput(
          action,
          btn.getAttribute('data-ph'),
          btn.getAttribute('data-prefill'),
          btn
        );
      });
    });

    // Per-item edit (reuses the input row, prefilled) and delete (confirmed host-side)
    function itemInfo(btn, key) {
      return {
        kind: btn.getAttribute(key),
        index: Number(btn.getAttribute('data-index')),
        text: btn.getAttribute('data-text'),
      };
    }
    document.querySelectorAll('[data-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const info = itemInfo(btn, 'data-edit');
        openInput('editItem', 'edit', info.text, btn, info);
      });
    });
    document.querySelectorAll('[data-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        vscode.postMessage(Object.assign({ command: 'deleteItem' }, itemInfo(btn, 'data-del')));
      });
    });

    // Direct-command buttons (send, savePoint, links)
    document.querySelectorAll('[data-cmd]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        vscode.postMessage({ command: btn.getAttribute('data-cmd') });
      });
    });

    document.querySelectorAll('[data-open]').forEach((btn) => {
      btn.addEventListener('click', () => {
        vscode.postMessage({ command: 'openFile', value: btn.getAttribute('data-open') });
      });
    });

    document.querySelectorAll('[data-snapshot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        vscode.postMessage({ command: 'toggleSnapshot', value: btn.getAttribute('data-snapshot') });
      });
    });
    document.querySelectorAll('[data-snapshot-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        vscode.postMessage({ command: 'deleteSnapshot', value: btn.getAttribute('data-snapshot-del') });
      });
    });

    document.querySelectorAll('[data-restore]').forEach((btn) => {
      btn.addEventListener('click', () => {
        vscode.postMessage({ command: 'restoreArchived', value: btn.getAttribute('data-restore') });
      });
    });

    saveBtn.addEventListener('click', submitInput);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); submitInput(); }
      else if (e.key === 'Escape') { e.preventDefault(); closeInput(); }
    });

    // Click elsewhere collapses the open input row
    document.addEventListener('click', (e) => {
      if (!activeAction) return;
      if (row.contains(e.target)) return;
      if (e.target.closest('[data-action], [data-edit]')) return;
      closeInput();
    });
  </script>
</body>
</html>`;
  }
}
