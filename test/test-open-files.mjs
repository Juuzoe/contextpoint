// Open tabs outside the workspace must never reach the prompt: asRelativePath
// hands back their full local path, username and all.

import { createRequire } from "node:module";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { URI } from "vscode-uri";

const require = createRequire(import.meta.url);
const REPO = fileURLToPath(new URL("..", import.meta.url));

class TabInputText { constructor(uri) { this.uri = uri; } }

// Mirrors VS Code: a relative path inside a folder (prefixed with the folder
// name in a multi-root workspace), the full path for everything else.
const folderOf = (u) => vscodeMock.workspace.workspaceFolders?.find((f) => u.path.startsWith(f.uri.path + "/"));

const vscodeMock = {
  TabInputText,
  workspace: {
    workspaceFolders: undefined,
    textDocuments: [],
    getWorkspaceFolder: (u) => folderOf(u),
    asRelativePath: (u) => {
      const folder = folderOf(u);
      if (!folder) return u.fsPath;
      const rel = u.path.slice(folder.uri.path.length + 1);
      return vscodeMock.workspace.workspaceFolders.length > 1 ? `${folder.name}/${rel}` : rel;
    },
  },
  window: { activeTextEditor: undefined, tabGroups: { all: [] } },
};
const orig = Module._resolveFilename;
Module._resolveFilename = function (r, p, ...x) { if (r === "vscode") return "vscode-mock"; return orig.call(this, r, p, ...x); };
require.cache["vscode-mock"] = { id: "vscode-mock", filename: "vscode-mock", loaded: true, exports: vscodeMock };

const { collectOpenFiles } = require(join(REPO, "dist/commands/openFiles.js"));
const { compile } = require(join(REPO, "dist/core/compiler/compile.js"));

let passed = 0, failed = 0;
const check = (c, m) => c ? (console.log("  ✓ " + m), passed++) : (console.error("  ✗ " + m), failed++);

const folder = (name) => ({ name, uri: URI.file(`/home/alice/${name}`) });
const inside = URI.file("/home/alice/app/src/main.ts");
const second = URI.file("/home/alice/lib/util.ts");
const outside = URI.file("/home/alice/secret-client/plan.md");

const open = (folders, active, tabs, docs = []) => {
  vscodeMock.workspace.workspaceFolders = folders;
  vscodeMock.workspace.textDocuments = docs.map((uri) => ({ uri, isUntitled: false }));
  vscodeMock.window.activeTextEditor = active && { document: { uri: active, isUntitled: false } };
  vscodeMock.window.tabGroups.all = [{ tabs: tabs.map((u) => ({ input: new TabInputText(u) })) }];
  return collectOpenFiles();
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const promptFor = (files) => compile(
  { taskGoal: "t", constraints: [], nonGoals: [], notes: [], failedAttempts: [], importantFiles: [], checkpoints: [] },
  { changedFiles: [], diffStat: "" },
  files
).prompt;
const leaks = (p) => /alice|secret-client|plan\.md/.test(p);

console.log("\n[open files]");

let files = open([folder("app")], outside, [outside, inside]);
check(same(files, ["src/main.ts"]), "outside tab and active editor are left out");
check(!leaks(promptFor(files)), "prompt has no outside path");

files = open([folder("app"), folder("lib")], inside, [inside, second, outside]);
check(same(files, ["app/src/main.ts", "lib/util.ts"]), "every folder of a multi-root workspace is listed");

files = open(undefined, outside, [outside, inside]);
check(same(files, []), "nothing is listed without a workspace folder");
check(!leaks(promptFor(files)), "prompt has no path without a workspace folder");

files = open([folder("app")], undefined, [outside], [inside]);
check(same(files, []), "outside-only tabs don't pull in background documents");

files = open([folder("app")], undefined, [], [outside, inside]);
check(same(files, ["src/main.ts"]), "the no-tabs fallback filters too");

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
