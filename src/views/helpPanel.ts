import * as vscode from "vscode";

let panel: vscode.WebviewPanel | undefined;

// Opens (or reveals) a single instructions panel in an editor tab. Static
// content, no scripts — the CSP blocks everything except inline styles.
export function showHelp(): void {
  if (panel) {
    panel.reveal(vscode.ViewColumn.Active);
    return;
  }

  panel = vscode.window.createWebviewPanel(
    "contextpointHelp",
    "Contextpoint: How It Works",
    vscode.ViewColumn.Active,
    { enableScripts: false, retainContextWhenHidden: true }
  );

  panel.webview.html = helpHtml(panel.webview);
  panel.onDidDispose(() => { panel = undefined; });
}

function helpHtml(webview: vscode.Webview): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline';" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <style>
    * { box-sizing: border-box; }
    body {
      font-family: var(--vscode-font-family);
      font-size: 14px;
      line-height: 1.6;
      color: var(--vscode-editor-foreground);
      background: var(--vscode-editor-background);
      margin: 0;
      padding: 32px 20px 64px;
    }
    .wrap { max-width: 640px; margin: 0 auto; }
    h1 { font-size: 22px; margin: 0 0 4px; }
    .tag { color: var(--vscode-descriptionForeground); margin: 0 0 28px; }
    h2 {
      font-size: 15px;
      margin: 30px 0 8px;
      padding-top: 18px;
      border-top: 1px solid var(--vscode-widget-border, var(--vscode-editorWidget-border));
    }
    p { margin: 8px 0; }
    ul { margin: 8px 0; padding-left: 20px; }
    li { margin: 5px 0; }
    b { color: var(--vscode-editor-foreground); }
    code, .kbd {
      font-family: var(--vscode-editor-font-family);
      font-size: 12px;
      background: var(--vscode-textBlockQuote-background, rgba(127,127,127,0.12));
      padding: 1px 5px;
      border-radius: 3px;
    }
    .ex {
      color: var(--vscode-descriptionForeground);
      font-style: normal;
    }
    pre.code {
      background: var(--vscode-textBlockQuote-background, rgba(127,127,127,0.12));
      border-left: 3px solid var(--vscode-widget-border, var(--vscode-editorWidget-border));
      font-family: var(--vscode-editor-font-family);
      font-size: 12px;
      line-height: 1.5;
      padding: 12px 14px;
      margin: 10px 0;
      overflow-x: auto;
    }
    .note-inline {
      color: var(--vscode-descriptionForeground);
      font-size: 12px;
    }
    .foot {
      margin-top: 36px;
      padding-top: 16px;
      border-top: 1px solid var(--vscode-widget-border, var(--vscode-editorWidget-border));
      color: var(--vscode-descriptionForeground);
      font-size: 12px;
    }
  </style>
</head>
<body>
  <div class="wrap">
    <h1>Contextpoint</h1>
    <p class="tag">Keep your coding context in one place and hand it to Claude without re-explaining it every session.</p>

    <p>Contextpoint tracks what you're working on and turns it into a short prompt. You stop re-typing the same task, rules, and dead ends each time you open a new chat.</p>

    <h2>Your task</h2>
    <p>When you open a project, Contextpoint reads your last git commit and suggests a task. The <code>[auto]</code> tag means it came from git. Click the task name to rename it. A rename keeps your constraints, notes, and snapshots.</p>

    <h2>Three things you add by hand</h2>
    <p>Git can't know these, so you type them. Each one saves the moment you add it.</p>
    <ul>
      <li><b>Constraint</b>: a rule Claude must not break. <span class="ex">"Keep session login working."</span></li>
      <li><b>Failed attempt</b>: something you already tried that didn't work, so Claude won't suggest it again. <span class="ex">"Rewrote the parser, broke the tests."</span></li>
      <li><b>Note</b>: background Claude should know. <span class="ex">"auth.js holds the legacy cookie helpers."</span></li>
    </ul>

    <h2>Save a snapshot</h2>
    <p>Click <b>save snapshot</b> to record where you are: branch, commit, changed files, and a one-line summary. Do it before you switch branches or step away.</p>
    <p>Every git commit also records a snapshot on its own, using the commit message as the summary. You get a progress journal with no typing. Turn it off with the <code>contextpoint.autoSnapshotOnCommit</code> setting.</p>

    <h2>Send to Claude</h2>
    <p>Press <b>send</b> or hit <span class="kbd">Ctrl+Alt+S</span>. Contextpoint builds a compact prompt from everything above, copies it to your clipboard, and opens Claude. Paste it with <span class="kbd">Ctrl+V</span>.</p>
    <p>The first time you send, you pick where it opens:</p>
    <ul>
      <li><b>Claude Code</b>: opens a session in this project folder.</li>
      <li><b>Claude desktop app</b>: opens the app.</li>
      <li><b>Browser</b>: opens claude.ai.</li>
      <li><b>Anthropic API key</b>: sends the prompt and shows Claude's reply inside the panel. This one needs your own key.</li>
    </ul>
    <p>Switch targets any time with the <b>change</b> link under the button.</p>

    <h2>The compact prompt</h2>
    <p>The prompt holds your task, constraints, failed attempts, notes, current branch, and changed files. It leaves out everything else, so Claude gets the point in a few lines.</p>

    <h2>CLAUDE.md</h2>
    <p>Every time you add something or send, Contextpoint writes a <code>CLAUDE.md</code> file to your project root. Claude Code reads it on its own at the start of each session, so your context shows up with nothing to paste.</p>

    <h2>Connect Claude Code directly (MCP)</h2>
    <p>This lets Claude Code read and update your Contextpoint context on its own, with nothing to copy around. Once connected, Claude can:</p>
    <ul>
      <li><code>get_context</code>: read your compiled context (answers with one line if nothing changed, so repeat calls cost almost nothing)</li>
      <li><code>get_changes_since_checkpoint</code>: catch up after a break: commits and files since the last snapshot</li>
      <li><code>start_task</code> / <code>complete_task</code>: begin or finish a task from inside Claude Code</li>
      <li><code>list_archived_tasks</code> / <code>restore_archived_task</code>: list archived tasks and make one current again</li>
      <li><code>add_constraint</code>, <code>add_note</code>, <code>add_failed_attempt</code>, <code>add_non_goal</code>, <code>add_important_file</code>: save what it learns as it works. Contextpoint spots near-duplicates and skips them.</li>
      <li><code>remove_item</code>: prune context that no longer applies</li>
      <li><code>save_checkpoint</code>: snapshot progress so the next session resumes for free</li>
    </ul>
    <p><b>One click:</b> pick <b>Claude Code</b> as your target, then press <b>connect claude code</b> in the panel. Contextpoint writes a <code>.mcp.json</code> file in your project folder that points Claude Code at a small launcher in VS Code's global storage. The launcher survives extension updates, so the connection keeps working after Contextpoint upgrades itself.</p>
    <p><b>Then, in Claude Code:</b></p>
    <ul>
      <li>Open Claude Code in this same project folder.</li>
      <li>When it asks whether to trust the <code>contextpoint</code> server, approve it.</li>
      <li>If Claude Code was already open, restart it or run <code>/mcp</code> to pick up the new server.</li>
      <li>Ask Claude to "read my Contextpoint context" to confirm it works.</li>
    </ul>
    <p>Prefer to set it up by hand? Add this to <code>.mcp.json</code> in your project root, then follow the same approval steps. The button fills in the real launcher path for you:</p>
    <pre class="code">{
  "mcpServers": {
    "contextpoint": {
      "command": "node",
      "args": ["&lt;vscode-global-storage&gt;/valten-studio.contextpoint/mcp-launcher.js"]
    }
  }
}</pre>
    <p class="note-inline">The path is specific to your machine, so keep <code>.mcp.json</code> out of shared commits. The button adds it to <code>.gitignore</code>; if you set it up by hand, add it yourself. That has no effect if Git already tracks the file. To stop tracking it, run <code>git rm --cached .mcp.json</code> and commit that with <code>.gitignore</code>. Pulling that commit deletes your teammates' copies, so they should first save any other servers listed in it.</p>

    <h2>Start over</h2>
    <p>Run <b>Contextpoint: Reset AI Settings</b> from the Command Palette (<span class="kbd">Ctrl+Shift+P</span>) to clear your target choice and your saved API key. Contextpoint asks again the next time you send.</p>

    <p class="foot">Everything stays on your machine. Contextpoint reads your repo locally and builds a prompt you see before it goes anywhere.</p>
  </div>
</body>
</html>`;
}
