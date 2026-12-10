// The sidebar's changed-files list: relative paths, and click to open.
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync, mkdtempSync, existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import Module from "node:module";

const require = createRequire(import.meta.url);
const REPO = fileURLToPath(new URL("..", import.meta.url));

const executed = [];
const vscodeMock = {
  Uri: { parse: (s) => ({ toString: () => s }), file: (fsPath) => ({ fsPath }) },
  commands: { executeCommand: async (...args) => { executed.push(args); } },
  window: {},
  workspace: {},
};
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, ...rest) {
  if (request === "vscode") return "vscode-mock";
  return origResolve.call(this, request, parent, ...rest);
};
require.cache["vscode-mock"] = { id: "vscode-mock", filename: "vscode-mock", loaded: true, exports: vscodeMock };

const { ContextpointSidebarProvider } = require(join(REPO, "dist/views/SidebarProvider.js"));
const { refreshGit } = require(join(REPO, "dist/core/git/cache.js"));

let passed = 0, failed = 0;
function check(cond, label, detail) {
  if (cond) { console.log("  ✓ " + label); passed++; }
  else       { console.error("  ✗ " + label + (detail ? "\n    -> " + detail : "")); failed++; }
}

const WS = mkdtempSync(join(tmpdir(), "changed-files-"));
const git = (cmd) => execSync(`git -c user.name=T -c user.email=t@t ${cmd}`, { cwd: WS, stdio: "ignore" });
const put = (file, text) => {
  mkdirSync(dirname(join(WS, file)), { recursive: true });
  writeFileSync(join(WS, file), text);
};

// Windows forbids " and < in file names.
const odd = process.platform === "win32"
  ? ["my dir/a & b's.ts"]
  : ["my dir/a & b's.ts", 'my dir/<say "hi">.ts'];
const tracked = ["a/index.ts", "pkg/index.ts", ...odd];

git("init");
for (const f of tracked) put(f, "1\n");
git("add -A");
git("commit -m init");
for (const f of tracked) put(f, "2\n");
put("pkg/new/index.ts", "new\n");

// Renders the sidebar for `root` and returns a way to post messages to it.
async function open(root) {
  await new Promise((resolve) => refreshGit(root, resolve));
  let send;
  const webview = { cspSource: "self", options: {}, html: "", onDidReceiveMessage: (fn) => { send = fn; } };
  const provider = new ContextpointSidebarProvider(root, vscodeMock.Uri.parse(REPO));
  provider.hydrate = () => {};
  provider.resolveWebviewView({ webview, onDidDispose: () => {} });
  return { html: webview.html, send };
}

const unesc = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
const listed = (html) => [...html.matchAll(/<button class="file file-open" data-open="([^"]*)"/g)].map((m) => unesc(m[1])).sort();

async function checkRoot(root, expected, label) {
  console.log(`\n[case] ${label}`);
  const { html, send } = await open(root);
  check(JSON.stringify(listed(html)) === JSON.stringify([...expected].sort()), "lists each file by relative path", JSON.stringify(listed(html)));
  for (const file of listed(html)) {
    executed.length = 0;
    await send({ command: "openFile", value: file });
    const [command, uri] = executed[0] ?? [];
    check(command === "vscode.open" && uri.fsPath === join(root, file) && existsSync(uri.fsPath), `opens ${file}`, JSON.stringify(executed));
  }
  return { html, send };
}

const top = await checkRoot(WS, [...tracked, "pkg/new/index.ts"], "workspace is the repo root");
check(top.html.includes("a &amp; b&#39;s.ts") && !top.html.includes("a & b's.ts"), "names are HTML-escaped");
executed.length = 0;
await top.send({ command: "openFile", value: "../outside.ts" });
check(executed.length === 0, "a path that is not listed is ignored");

// Diff output is relative to the repo root, untracked output to the folder.
await checkRoot(
  join(WS, "pkg"),
  ["index.ts", "new/index.ts", "../a/index.ts", ...odd.map((f) => "../" + f)],
  "workspace is a subfolder of the repo"
);

await rm(WS, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });

console.log(`\n=== ${passed} passed, ${failed} failed ===`);
process.exit(failed ? 1 : 0);
