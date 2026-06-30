import * as vscode from "vscode";
import { loadState, getGitContext, getAutoContext } from "../core/index";
import { getLastCompile } from "../commands/compilePrompt";
import { getLastAsk, isAskPending, clearLastAsk } from "../commands/askClaude";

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

export class CheckpointSidebarProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "checkpointView";

  private _view?: vscode.WebviewView;
  public hasApiKey = false;
  public aiProvider: "code" | "desktop" | "browser" | "api" | undefined = undefined;

  constructor(
    private readonly root: string,
    private readonly extensionUri: vscode.Uri
  ) {}

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ): void {
    this._view = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };

    webviewView.webview.onDidReceiveMessage(async (msg: { command?: string; value?: string }) => {
      switch (msg.command) {
        case "startTask":     await vscode.commands.executeCommand("checkpoint.startTask", msg.value); break;
        case "addConstraint": await vscode.commands.executeCommand("checkpoint.addConstraint", msg.value); break;
        case "addNote":       await vscode.commands.executeCommand("checkpoint.addNote", msg.value); break;
        case "addFailed":     await vscode.commands.executeCommand("checkpoint.addFailed", msg.value); break;
        case "savePoint":     await vscode.commands.executeCommand("checkpoint.savePoint"); break;
        case "compile":       await vscode.commands.executeCommand("checkpoint.compile"); break;
        case "askClaude":     await vscode.commands.executeCommand("checkpoint.askClaude"); break;
        case "setApiKey":     await vscode.commands.executeCommand("checkpoint.setApiKey"); break;
        case "clearAsk":      clearLastAsk(); break;
        case "changeProvider": await vscode.commands.executeCommand("checkpoint.changeAiProvider"); break;
        case "resetSettings": await vscode.commands.executeCommand("checkpoint.resetSettings"); break;
        case "copyMcpConfig": {
          const snippet = JSON.stringify(
            { checkpoint: { command: "npx", args: ["checkpoint-ctx"] } },
            null,
            2
          );
          await vscode.env.clipboard.writeText(snippet);
          vscode.window.showInformationMessage("MCP config copied to clipboard.");
          return;
        }
        default: return;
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
    this._view.webview.html = this.getHtml(this._view.webview);
  }

  private getHtml(webview: vscode.Webview): string {
    const state = loadState(this.root);
    // Always pull git fresh so changed files reflect real current repo state.
    const git = getGitContext(this.root);
    const last = getLastCompile();
    const ask = getLastAsk();
    const askPending = isAskPending();
    const nonce = getNonce();

    const hasTask = !!state && state.status === "active";
    const noGit = git.branch === "no git";

    // ---- Header ----
    let headerSection: string;
    if (state) {
      const dotClass = hasTask ? "active" : "idle";
      const branchTag = !noGit ? `<span class="branch">${esc(git.branch)}</span>` : "";
      headerSection = `
        <div class="section">
          <div class="status">
            <div class="status-left">
              <span class="dot ${dotClass}"></span>
              <span class="goal">${esc(state.taskGoal)}</span>
              ${state.autoDetected ? `<span class="autotag">[auto]</span>` : ""}
            </div>
            ${branchTag}
          </div>
        </div>`;
    } else {
      const auto = getAutoContext(this.root);
      const suggest = auto.suggestedTask
        ? `
            <div class="suggest">
              <span class="suggest-text">detected: ${esc(auto.suggestedTask)}</span>
              <button class="usethis" id="usethis" data-value="${esc(auto.suggestedTask)}">use this</button>
            </div>`
        : "";
      headerSection = `
        <div class="section">
          <div class="status">
            <div class="status-left">
              <span class="dot idle"></span>
              <span class="goal muted">no active task</span>
            </div>
          </div>
          ${suggest}
        </div>`;
    }

    // ---- Saved context (omit empty sections) ----
    const constraintsSection = state && state.constraints.length
      ? `
        <div class="section">
          <div class="label-row">
            <span class="label">constraints</span>
            <span class="badge">${state.constraints.length}</span>
          </div>
          ${state.constraints.map((c) => `<div class="item constraint">${esc(c)}</div>`).join("")}
        </div>`
      : "";

    const failedSection = state && state.failedAttempts.length
      ? `
        <div class="section">
          <div class="label-row">
            <span class="label">failed attempts</span>
            <span class="badge">${state.failedAttempts.length}</span>
          </div>
          ${state.failedAttempts.map((f) => `<div class="item failed">${esc(f)}</div>`).join("")}
        </div>`
      : "";

    const notesSection = state && state.notes.length
      ? `
        <div class="section">
          <div class="label-row">
            <span class="label">notes</span>
            <span class="badge">${state.notes.length}</span>
          </div>
          ${state.notes.map((n) => `<div class="item note">${esc(n)}</div>`).join("")}
        </div>`
      : "";

    // ---- Changed files (fresh from git; hidden if no git or none) ----
    const filesSection = !noGit && git.changedFiles.length
      ? `
        <div class="section">
          <div class="label">changed files</div>
          ${git.changedFiles
            .map((f) => {
              const name = f.split(/[\\/]/).pop() ?? f;
              return `<div class="file"><span class="sq">&#9642;</span>${esc(name)}</div>`;
            })
            .join("")}
        </div>`
      : "";

    // ---- AI section ----
    const providerLabels: Record<string, string> = {
      code: "open in claude code",
      desktop: "open in claude app",
      browser: "open in claude.ai",
      api: "ask claude",
    };
    const baseLabel = providerLabels[this.aiProvider ?? "api"];
    const askLabel = askPending ? "asking..." : baseLabel;
    const askDisabled = askPending ? "disabled" : "";

    // Only the API path shows the key affordance + inline response.
    const isApi = this.aiProvider === "api" || this.aiProvider === undefined;

    const respBlock = isApi && ask
      ? (() => {
          const meta = ask.ok
            ? `${esc(ask.model ?? "")}  &middot;  ${ask.inputTokens ?? 0}/${ask.outputTokens ?? 0} tok`
            : "error";
          const cls = ask.ok ? "resp" : "resp err";
          return `
            <div class="${cls}">
              <div class="resp-head">
                <span class="resp-meta">${meta}</span>
                <button class="dismiss" data-cmd="clearAsk">dismiss</button>
              </div>
              ${esc(ask.text)}
            </div>`;
        })()
      : "";

    const keyButton = isApi
      ? `<button class="key-btn" data-cmd="setApiKey">${this.hasApiKey ? "key set" : "set key"}</button>`
      : "";
    const keyWarning = isApi && !this.hasApiKey
      ? `<div class="key-warning">add an anthropic api key to enable</div>`
      : "";

    const aiSection = `
      <div class="section">
        <div class="ai-row">
          <button class="ask-btn" data-cmd="askClaude" ${askDisabled}>${askLabel}</button>
          ${keyButton}
        </div>
        ${keyWarning}
        <div class="ai-links">
          <button class="link" data-cmd="changeProvider">change provider</button>
          <span class="link-sep">&middot;</span>
          <button class="link" data-cmd="resetSettings">reset</button>
        </div>
        ${respBlock}
      </div>`;

    // ---- MCP setup snippet (only for subscription-via-Claude paths) ----
    const showMcp = this.aiProvider === "code" || this.aiProvider === "desktop";
    const mcpJson = `{
  "checkpoint": {
    "command": "npx",
    "args": ["checkpoint-ctx"]
  }
}`;
    const mcpSection = showMcp
      ? `
        <div class="section">
          <div class="label-row">
            <span class="label">claude code integration</span>
            <button class="link" data-cmd="copyMcpConfig">copy config</button>
          </div>
          <div class="mcp-help">Add to your Claude Code MCP settings:</div>
          <pre class="mcp-code">${esc(mcpJson)}</pre>
          <div class="mcp-help">Once connected, Claude can read and update your Checkpoint context automatically.</div>
        </div>`
      : "";

    const compileStats = last
      ? `<div class="cstats">${last.beforeLines.toLocaleString()} &rarr; ${last.afterLines.toLocaleString()} lines  &middot;  ${last.reductionPercent}% smaller  &middot;  ${esc(
          new Date(last.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
        )}</div>`
      : "";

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

    /* padding reduced ~20% for a tighter, tool-like feel */
    .section {
      padding: 8px 10px;
      border-bottom: 1px solid var(--vscode-widget-border, var(--vscode-editorWidget-border));
    }
    .section:last-child { border-bottom: none; }

    /* ---- Header status row ---- */
    .status {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .status-left {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      flex: 1;
    }
    .dot { width: 6px; height: 6px; border-radius: 50%; flex: none; }
    .dot.active { background: #4CAF50; }
    .dot.idle { background: #555; }
    .goal {
      font-size: 13px;
      font-weight: 500;
      color: var(--vscode-editor-foreground);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      min-width: 0;
    }
    .goal.muted { color: var(--vscode-descriptionForeground); font-weight: 400; }
    .autotag {
      flex: none;
      font-size: 9px;
      opacity: 0.5;
      color: var(--vscode-descriptionForeground);
      margin-left: 6px;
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

    /* ---- Auto-context suggestion ---- */
    .suggest {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-top: 6px;
    }
    .suggest-text {
      flex: 1;
      min-width: 0;
      font-size: 11px;
      color: var(--vscode-descriptionForeground);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .usethis {
      flex: none;
      background: transparent;
      border: none;
      color: var(--vscode-editor-foreground);
      font-family: var(--vscode-editor-font-family);
      font-size: 10px;
      letter-spacing: 0.06em;
      cursor: pointer;
      opacity: 0.6;
    }
    .usethis:hover { opacity: 1; }

    /* ---- Quick action chips: editor-native cursor-line feel ---- */
    .actions {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 5px;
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
      padding: 0 6px;
      user-select: none;
    }
    .chip:hover {
      color: var(--vscode-editor-foreground);
      background: var(--vscode-list-hoverBackground);
      border-left: 2px solid var(--vscode-editor-foreground);
    }
    .chip:active { opacity: 0.8; }
    .chip.full { grid-column: 1 / -1; }
    /* checkpoint is rarer: de-emphasised until hover */
    .chip.checkpoint { opacity: 0.5; }
    .chip.checkpoint:hover { opacity: 1; }

    /* ---- Inline input row ---- */
    .inputrow {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-top: 6px;
    }
    .inlineinput {
      flex: 1;
      width: 100%;
      box-sizing: border-box;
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
      flex: none;
      background: transparent;
      border: none;
      color: var(--vscode-editor-foreground);
      font-family: var(--vscode-editor-font-family);
      font-size: 10px;
      letter-spacing: 0.1em;
      cursor: pointer;
    }

    /* ---- Labels & badges ---- */
    .label {
      font-size: 9px;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      font-weight: 400;
      color: var(--vscode-descriptionForeground);
      opacity: 0.5;
    }
    .section:hover .label { opacity: 1; }
    .label-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 5px;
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

    /* ---- Saved context items ---- */
    .item {
      padding: 3px 8px 3px 10px;
      font-size: 11px;
      border-left: 2px solid;
      margin: 1px 0;
      color: var(--vscode-editor-foreground);
      font-family: var(--vscode-editor-font-family);
      word-break: break-word;
    }
    .constraint { border-color: #4FC3F7; }
    .failed { border-color: #FFB74D; }
    .note { border-color: #888; }

    /* ---- Compile: stark inverted button, not AI-blue ---- */
    .compile-btn {
      background: var(--vscode-editor-foreground);
      color: var(--vscode-editor-background);
      border: none;
      border-radius: 0;
      width: 100%;
      height: 26px;
      font-size: 10px;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      font-family: var(--vscode-editor-font-family);
      cursor: pointer;
      opacity: 1;
    }
    .compile-btn:hover { opacity: 0.85; }
    .cstats {
      font-size: 10px;
      opacity: 0.6;
      letter-spacing: 0.02em;
      margin-top: 4px;
      color: var(--vscode-descriptionForeground);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    /* ---- Changed files ---- */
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
    .sq { color: var(--vscode-terminal-ansiYellow, #FFB74D); font-size: 10px; flex: none; }

    /* ---- AI section ---- */
    .ai-row {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-top: 6px;
    }
    .ask-btn {
      flex: 1;
      background: transparent;
      border: 1px solid var(--vscode-widget-border, var(--vscode-editorWidget-border));
      border-radius: 0;
      height: 24px;
      color: var(--vscode-editor-foreground);
      font-family: var(--vscode-editor-font-family);
      font-size: 10px;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      cursor: pointer;
    }
    .ask-btn:hover { background: var(--vscode-list-hoverBackground); }
    .ask-btn[disabled] { opacity: 0.5; cursor: progress; }
    .key-btn {
      flex: none;
      background: transparent;
      border: none;
      color: var(--vscode-descriptionForeground);
      font-family: var(--vscode-editor-font-family);
      font-size: 10px;
      letter-spacing: 0.06em;
      cursor: pointer;
      opacity: 0.7;
    }
    .key-btn:hover { opacity: 1; color: var(--vscode-editor-foreground); }
    .key-warning {
      font-size: 10px;
      color: var(--vscode-descriptionForeground);
      margin-top: 4px;
      opacity: 0.7;
    }
    .resp {
      margin-top: 8px;
      border-left: 2px solid var(--vscode-textLink-foreground, #4FC3F7);
      padding: 6px 8px;
      background: var(--vscode-textBlockQuote-background, transparent);
      font-size: 11px;
      max-height: 240px;
      overflow-y: auto;
      white-space: pre-wrap;
      word-break: break-word;
      font-family: var(--vscode-editor-font-family);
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

    .ai-links {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-top: 6px;
    }
    .link {
      background: transparent;
      border: none;
      padding: 0;
      color: var(--vscode-descriptionForeground);
      font-family: var(--vscode-editor-font-family);
      font-size: 10px;
      letter-spacing: 0.04em;
      cursor: pointer;
      opacity: 0.55;
    }
    .link:hover { opacity: 1; color: var(--vscode-editor-foreground); }
    .link-sep {
      color: var(--vscode-descriptionForeground);
      opacity: 0.4;
      font-size: 10px;
    }

    /* ---- MCP integration block ---- */
    .mcp-help {
      font-size: 10px;
      color: var(--vscode-descriptionForeground);
      opacity: 0.75;
      margin: 4px 0;
    }
    .mcp-code {
      background: var(--vscode-textBlockQuote-background, transparent);
      border-left: 2px solid var(--vscode-textBlockQuote-border, var(--vscode-widget-border, #444));
      font-size: 10px;
      font-family: var(--vscode-editor-font-family);
      padding: 8px 10px;
      margin: 4px 0;
      white-space: pre;
      overflow-x: auto;
      color: var(--vscode-editor-foreground);
    }
  </style>
</head>
<body>
  ${headerSection}

  <div class="section">
    <div class="actions">
      <button class="chip" data-action="startTask" data-ph="describe the task">+ task</button>
      <button class="chip" data-action="addConstraint" data-ph="add a constraint">+ constraint</button>
      <button class="chip" data-action="addNote" data-ph="add a note">+ note</button>
      <button class="chip" data-action="addFailed" data-ph="what failed?">+ failed</button>
      <button class="chip checkpoint full" data-cmd="savePoint">&#9673; checkpoint</button>
    </div>
    <div class="inputrow" id="inputrow" style="display:none;">
      <input class="inlineinput" id="inlineinput" type="text" />
      <button class="savebtn" id="savebtn">save</button>
    </div>
  </div>

  ${constraintsSection}
  ${failedSection}
  ${notesSection}

  <div class="section">
    <button class="compile-btn" data-cmd="compile">compile prompt</button>
    ${compileStats}
  </div>

  ${aiSection}

  ${mcpSection}

  ${filesSection}

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const row = document.getElementById('inputrow');
    const input = document.getElementById('inlineinput');
    const saveBtn = document.getElementById('savebtn');
    let activeAction = null;

    function openInput(action, ph) {
      activeAction = action;
      input.placeholder = ph || '';
      input.value = '';
      row.style.display = 'flex';
      input.focus();
    }
    function closeInput() {
      activeAction = null;
      input.value = '';
      row.style.display = 'none';
    }
    function submitInput() {
      const v = input.value.trim();
      const action = activeAction;
      closeInput();
      if (action && v) {
        vscode.postMessage({ command: action, value: v });
      }
    }

    // Action chips open an inline input row (others collapse)
    document.querySelectorAll('[data-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.getAttribute('data-action');
        if (activeAction === action) { closeInput(); return; }
        openInput(action, btn.getAttribute('data-ph'));
      });
    });

    // Direct-command buttons (checkpoint, compile)
    document.querySelectorAll('[data-cmd]').forEach((btn) => {
      btn.addEventListener('click', () => {
        vscode.postMessage({ command: btn.getAttribute('data-cmd') });
      });
    });

    // "use this" suggestion → start task pre-filled
    const useBtn = document.getElementById('usethis');
    if (useBtn) {
      useBtn.addEventListener('click', () => {
        vscode.postMessage({ command: 'startTask', value: useBtn.getAttribute('data-value') });
      });
    }

    saveBtn.addEventListener('click', submitInput);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); submitInput(); }
      else if (e.key === 'Escape') { e.preventDefault(); closeInput(); }
    });

    // Click elsewhere collapses the open input row
    document.addEventListener('click', (e) => {
      if (!activeAction) return;
      if (row.contains(e.target)) return;
      if (e.target.closest('[data-action]')) return;
      closeInput();
    });
  </script>
</body>
</html>`;
  }
}
