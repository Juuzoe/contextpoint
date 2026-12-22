import * as fs from "fs";
import * as path from "path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequest,
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  loadState,
  saveState,
  initState,
  mutateState,
  getStatePath,
  archiveForNewTask,
  ArchiveResult,
} from "../core/state/store";
import { listArchivedTasks, restoreArchivedTask, describeArchivedTask } from "../core/state/archive";
import { getGitContext, getAutoContext, getDiffSince } from "../core/git/context";
import { needsGitignore } from "../core/git/ignore";
import { compile } from "../core/compiler/compile";
import { writeClaudeMd } from "../core/claudeMd";
import { findNearDuplicate } from "../core/state/dedupe";
import { estimateTokens, formatTokens } from "../core/tokens";
import { SavedCheckpoint } from "../core/state/types";

const SERVER_NAME = "contextpoint";
const SERVER_VERSION = "1.2.0";

const ROOT_PROP = {
  type: "string",
  description:
    "Absolute path to the project root. Optional — defaults to the folder Claude Code is running in (walking up to find existing Contextpoint state within the same Git repository).",
};

const TOOLS = [
  {
    name: "get_context",
    description:
      "Get the current Contextpoint context for this project: task, constraints, failed attempts, notes, changed files, and git state. Returns the compiled prompt. If nothing changed since your last call, returns a one-line confirmation instead of re-sending the full prompt (pass force:true to override).",
    inputSchema: {
      type: "object",
      properties: {
        root: ROOT_PROP,
        force: { type: "boolean", description: "Return the full prompt even if unchanged since the last call" },
        max_tokens: { type: "number", description: "Optional token budget; low-priority sections are trimmed to fit" },
      },
    },
  },
  {
    name: "get_changes_since_checkpoint",
    description:
      "What happened since the last saved checkpoint: commits, changed files, and a branch-mismatch warning. Call this to catch up after a break before re-reading files or running git yourself.",
    inputSchema: {
      type: "object",
      properties: {
        root: ROOT_PROP,
        checkpoint_id: { type: "string", description: "Optional checkpoint id; defaults to the most recent" },
      },
    },
  },
  {
    name: "start_task",
    description:
      "Start (or replace) the Contextpoint task for this project. Use when there is no context yet, or the user asks to switch tasks. Any existing task is archived to .contextpoint/archive/ first.",
    inputSchema: {
      type: "object",
      properties: {
        root: ROOT_PROP,
        goal: { type: "string", description: "What is being built or fixed" },
      },
      required: ["goal"],
    },
  },
  {
    name: "list_archived_tasks",
    description:
      "List tasks archived in .contextpoint/archive/ (newest first), with each one's ID, goal, status, archive time and item counts. Pass an ID to restore_archived_task to bring one back.",
    inputSchema: {
      type: "object",
      properties: { root: ROOT_PROP },
    },
  },
  {
    name: "restore_archived_task",
    description:
      "Make an archived task the current task again. The current task is archived first, so nothing is lost. Get IDs from list_archived_tasks.",
    inputSchema: {
      type: "object",
      properties: {
        root: ROOT_PROP,
        archive_id: { type: "string", description: "ID from list_archived_tasks" },
      },
      required: ["archive_id"],
    },
  },
  {
    name: "complete_task",
    description:
      "Mark the current task done, recording a final checkpoint with a summary of what was accomplished.",
    inputSchema: {
      type: "object",
      properties: {
        root: ROOT_PROP,
        summary: { type: "string", description: "What got done" },
      },
      required: ["summary"],
    },
  },
  {
    name: "add_constraint",
    description: "Save a constraint to Contextpoint: a rule the assistant must not change or break.",
    inputSchema: {
      type: "object",
      properties: {
        root: ROOT_PROP,
        constraint: { type: "string", description: "The constraint text" },
      },
      required: ["constraint"],
    },
  },
  {
    name: "add_failed_attempt",
    description: "Record something that was tried and failed, so Claude doesn't repeat it.",
    inputSchema: {
      type: "object",
      properties: {
        root: ROOT_PROP,
        attempt: { type: "string", description: "Description of what was tried and why it failed" },
      },
      required: ["attempt"],
    },
  },
  {
    name: "add_note",
    description: "Save a note about the current task.",
    inputSchema: {
      type: "object",
      properties: {
        root: ROOT_PROP,
        note: { type: "string", description: "The note text" },
      },
      required: ["note"],
    },
  },
  {
    name: "add_non_goal",
    description: "Record something that is out of scope for this task.",
    inputSchema: {
      type: "object",
      properties: {
        root: ROOT_PROP,
        non_goal: { type: "string", description: "What is out of scope" },
      },
      required: ["non_goal"],
    },
  },
  {
    name: "add_important_file",
    description: "Mark a file as central to this task (repo-relative path).",
    inputSchema: {
      type: "object",
      properties: {
        root: ROOT_PROP,
        file: { type: "string", description: "Repo-relative path of the key file" },
      },
      required: ["file"],
    },
  },
  {
    name: "remove_item",
    description:
      "Remove a stale or obsolete context item so it stops costing tokens in every future prompt. Call this when a constraint no longer applies or a note is outdated.",
    inputSchema: {
      type: "object",
      properties: {
        root: ROOT_PROP,
        kind: {
          type: "string",
          enum: ["constraint", "note", "failed_attempt", "non_goal", "important_file"],
        },
        match: { type: "string", description: "Substring identifying the item to remove" },
      },
      required: ["kind", "match"],
    },
  },
  {
    name: "save_checkpoint",
    description:
      "Save a checkpoint of the current state with a summary of what was decided or completed. Call this at the end of a session so the next session resumes for free.",
    inputSchema: {
      type: "object",
      properties: {
        root: ROOT_PROP,
        summary: { type: "string", description: "Short summary of progress at this checkpoint" },
      },
      required: ["summary"],
    },
  },
  {
    name: "set_task_status",
    description: "Set the task status: active, paused, or done.",
    inputSchema: {
      type: "object",
      properties: {
        root: ROOT_PROP,
        status: { type: "string", enum: ["active", "paused", "done"] },
      },
      required: ["status"],
    },
  },
  {
    name: "get_state",
    description: "Get the raw Contextpoint state as JSON.",
    inputSchema: {
      type: "object",
      properties: { root: ROOT_PROP },
    },
  },
];

function text(s: string) {
  return { content: [{ type: "text", text: s }] };
}

// Tool-level failures are results the model can read and react to, not
// JSON-RPC protocol errors (which some clients surface as connection faults).
function errText(s: string) {
  return { content: [{ type: "text", text: s }], isError: true };
}

// Claude Code may launch this server (or be launched itself) from a
// subdirectory of the project. Walk up from the requested root to the nearest
// existing Contextpoint state, but never past the folder holding .git (a file
// in worktrees and submodules): anything above it is another project's task.
// Outside a repository nothing marks where the project ends, so only the
// requested root is used.
function resolveRoot(requested: string): string {
  if (fs.existsSync(getStatePath(requested))) return requested;
  let found: string | null = null;
  let dir = path.resolve(requested);
  for (;;) {
    if (!found && fs.existsSync(getStatePath(dir))) found = dir;
    if (fs.existsSync(path.join(dir, ".git"))) return found ?? requested;
    const parent = path.dirname(dir);
    if (parent === dir) return requested;
    dir = parent;
  }
}

class NoStateError extends Error {}

function requireState(root: string) {
  const state = loadState(root);
  if (!state) {
    throw new NoStateError(
      `No Contextpoint task at ${root}. Call start_task with a goal to begin, or ask the user to name one in the VS Code panel.`
    );
  }
  return state;
}

// Change-aware get_context: per-root fingerprint of the last served context.
// The stdio server is a per-session process, so in-memory lifetime matches
// the Claude Code session exactly.
const lastServed = new Map<string, { fingerprint: string; at: string; taskGoal: string }>();

export function createServer(): Server {
  const server = new Server(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

  // onProblem collects what the user should hear about a CLAUDE.md that
  // couldn't be updated. The tool itself still succeeds.
  const callTool = async (req: CallToolRequest, onProblem: (message: string) => void) => {
    const { name, arguments: args = {} } = req.params;
    const a = args as Record<string, unknown>;
    const root = resolveRoot(String(a.root ?? "").trim() || process.cwd());

    try {
      switch (name) {
        case "get_context": {
          const state = loadState(root);
          const git = getGitContext(root);
          if (!state) {
            const auto = getAutoContext(root);
            const hint = auto.suggestedTask
              ? ` Suggested from the last commit: "${auto.suggestedTask}".`
              : "";
            return text(
              `No Contextpoint task yet at ${root}.${hint} Call start_task to begin tracking context.`
            );
          }

          const fingerprint = [
            state.updatedAt,
            git.branch,
            git.commit,
            git.changedFiles.join("|"),
          ].join("::");
          const prev = lastServed.get(root);
          const force = a.force === true;

          if (!force && prev && prev.fingerprint === fingerprint) {
            return text(
              `Context unchanged since ${prev.at} — task: ${prev.taskGoal}. Pass force:true for the full prompt.`
            );
          }

          const budget = Number(a.max_tokens) > 0 ? Number(a.max_tokens) : 0;
          const result = compile(state, git, [], { budgetTokens: budget });
          lastServed.set(root, {
            fingerprint,
            at: new Date().toISOString().slice(11, 16),
            taskGoal: state.taskGoal,
          });
          return text(result.prompt + `\n\n(~${formatTokens(result.promptTokens)} tokens)`);
        }

        case "get_changes_since_checkpoint": {
          const state = requireState(root);
          if (!state.checkpoints.length) {
            return errText(
              "No checkpoints saved yet. Call save_checkpoint at the end of a session so the next one can resume cheaply."
            );
          }
          const wantedId = String(a.checkpoint_id ?? "").trim();
          const cp = wantedId
            ? state.checkpoints.find((c) => c.id === wantedId)
            : state.checkpoints.at(-1);
          if (!cp) return errText(`No checkpoint with id ${wantedId}.`);

          const git = getGitContext(root);
          const lines: string[] = [
            `# since checkpoint "${cp.summary}" (${cp.createdAt.slice(0, 16).replace("T", " ")})`,
          ];
          if (cp.branch && git.branch && cp.branch !== git.branch) {
            lines.push(`⚠ BRANCH MISMATCH: checkpoint was on ${cp.branch}, you are on ${git.branch}`);
          }
          if (cp.commit && git.commit && cp.commit !== "no commit") {
            const diff = getDiffSince(root, cp.commit);
            lines.push(
              diff.commits.length
                ? `## commits since\n${diff.commits.map((c) => `- ${c}`).join("\n")}`
                : "No new commits since the checkpoint."
            );
            if (diff.files.length) {
              lines.push(`## files changed since\n${diff.files.map((f) => `- ${f}`).join("\n")}`);
            }
          }
          if (git.changedFiles.length) {
            lines.push(
              `## uncommitted right now\n${git.changedFiles.slice(0, 20).map((f) => `- ${f}`).join("\n")}`
            );
          }
          return text(lines.join("\n\n"));
        }

        case "start_task": {
          const goal = String(a.goal ?? "").trim();
          if (!goal) return errText("Missing 'goal'");
          const auto = getAutoContext(root);
          // Keep the old task (or a damaged file) recoverable. If that fails,
          // state.json is left as it was and no new task starts.
          let archived: ArchiveResult;
          try {
            archived = archiveForNewTask(root);
          } catch (e) {
            return errText(
              `Could not back up the existing state.json, so no new task was started and the file was left unchanged: ${e instanceof Error ? e.message : String(e)}`
            );
          }
          const state = initState(root, goal);
          state.importantFiles = auto.importantFiles;
          saveState(root, state);
          writeClaudeMd(root, state, getGitContext(root), onProblem);
          const note =
            archived.kind === "archived"
              ? ` Previous task "${archived.state.taskGoal}" (${archived.state.status}) archived to ${archived.path}.`
              : archived.kind === "backedUp"
                ? ` The old state.json could not be read; its original contents were backed up to ${archived.path}.`
                : "";
          const ignoreNote = (await needsGitignore(root))
            ? " Note: Git does not ignore .contextpoint/ here, so task notes, failed attempts and archives could be committed. Ask the user before adding .contextpoint/ to .gitignore."
            : "";
          return text(`Task started: ${goal}${note}${ignoreNote}`);
        }

        case "list_archived_tasks": {
          const tasks = listArchivedTasks(root);
          if (!tasks.length) {
            return text(`No archived tasks at ${root}. Starting a new task archives the current one.`);
          }
          return text(
            `${tasks.length} archived task${tasks.length === 1 ? "" : "s"}, newest first:\n` +
              tasks.map((t) => `- ${t.id}: ${describeArchivedTask(t)}`).join("\n")
          );
        }

        case "restore_archived_task": {
          const id = String(a.archive_id ?? "").trim();
          if (!id) return errText("Missing 'archive_id'. Call list_archived_tasks for IDs.");
          const result = restoreArchivedTask(root, id);
          if (!result.ok) return errText(result.error);
          writeClaudeMd(root, result.state, getGitContext(root), onProblem);
          const prev = result.previous;
          const note =
            prev.kind === "archived"
              ? ` Previous task "${prev.state.taskGoal}" (${prev.state.status}) archived to ${prev.path}.`
              : prev.kind === "backedUp"
                ? ` The old state.json could not be read; its original contents were backed up to ${prev.path}.`
                : "";
          return text(`Task restored: ${result.state.taskGoal} (${result.state.status}).${note}`);
        }

        case "complete_task": {
          const summary = String(a.summary ?? "").trim() || "task completed";
          requireState(root);
          const git = getGitContext(root);
          const updated = mutateState(root, (s) => {
            s.status = "done";
            s.checkpoints.push({
              id: `cp_${Date.now()}`,
              createdAt: new Date().toISOString(),
              branch: git.branch ?? undefined,
              commit: git.commit ?? undefined,
              changedFiles: git.changedFiles,
              summary: `✔ ${summary}`,
            });
          });
          if (updated) writeClaudeMd(root, updated, git, onProblem);
          return text(`Task marked done: ${summary}`);
        }

        case "add_constraint":
          return addItem(root, "constraints", String(a.constraint ?? ""), "Constraint", onProblem);
        case "add_failed_attempt":
          return addItem(root, "failedAttempts", String(a.attempt ?? ""), "Failed attempt", onProblem);
        case "add_note":
          return addItem(root, "notes", String(a.note ?? ""), "Note", onProblem);
        case "add_non_goal":
          return addItem(root, "nonGoals", String(a.non_goal ?? ""), "Non-goal", onProblem);

        case "add_important_file": {
          const file = String(a.file ?? "").trim().replace(/\\/g, "/");
          if (!file) return errText("Missing 'file'");
          requireState(root);
          const updated = mutateState(root, (s) => {
            if (!s.importantFiles.includes(file)) {
              s.importantFiles.push(file);
              if (s.importantFiles.length > 10) s.importantFiles = s.importantFiles.slice(-10);
            }
          });
          if (updated) writeClaudeMd(root, updated, getGitContext(root), onProblem);
          return text(`Key file recorded: ${file}`);
        }

        case "remove_item": {
          const kind = String(a.kind ?? "");
          const match = String(a.match ?? "").trim().toLowerCase();
          if (!match) return errText("Missing 'match'");
          const field = (
            {
              constraint: "constraints",
              note: "notes",
              failed_attempt: "failedAttempts",
              non_goal: "nonGoals",
              important_file: "importantFiles",
            } as const
          )[kind as "constraint" | "note" | "failed_attempt" | "non_goal" | "important_file"];
          if (!field) return errText(`Unknown kind: ${kind}`);

          requireState(root);
          let removed: string | null = null;
          let candidates: string[] = [];
          const updated = mutateState(root, (s) => {
            const list = s[field];
            const hits = list.filter((x) => x.toLowerCase().includes(match));
            if (hits.length === 1) {
              removed = hits[0];
              s[field] = list.filter((x) => x !== hits[0]);
            } else {
              candidates = hits;
            }
          });
          if (removed && updated) {
            writeClaudeMd(root, updated, getGitContext(root), onProblem);
            return text(`Removed ${kind}: ${removed}`);
          }
          if (candidates.length === 0) return errText(`No ${kind} contains "${match}".`);
          return errText(
            `Ambiguous — ${candidates.length} items match:\n${candidates.map((c) => `- ${c}`).join("\n")}\nCall again with a more specific match.`
          );
        }

        case "save_checkpoint": {
          const summary = String(a.summary ?? "").trim() || "checkpoint";
          requireState(root);
          const git = getGitContext(root);
          const cp: SavedCheckpoint = {
            id: `cp_${Date.now()}`,
            createdAt: new Date().toISOString(),
            branch: git.branch ?? undefined,
            commit: git.commit ?? undefined,
            changedFiles: git.changedFiles,
            summary,
          };
          const updated = mutateState(root, (s) => {
            s.checkpoints.push(cp);
          });
          if (updated) writeClaudeMd(root, updated, git, onProblem);
          return text(`Snapshot saved on ${git.branch ?? "unknown"} @ ${git.commit ?? "unknown"}`);
        }

        case "set_task_status": {
          const status = String(a.status ?? "");
          if (status !== "active" && status !== "paused" && status !== "done") {
            return errText(`Invalid status: ${status}`);
          }
          requireState(root);
          const updated = mutateState(root, (s) => {
            s.status = status;
          });
          if (updated) writeClaudeMd(root, updated, getGitContext(root), onProblem);
          return text(`Task status: ${status}`);
        }

        case "get_state": {
          const state = loadState(root);
          if (!state) {
            return text(
              `No Contextpoint task has been started for ${root} yet. ` +
                `Call start_task, or ask the user to name a task in the Contextpoint panel.`
            );
          }
          return text(JSON.stringify(state, null, 2));
        }

        default:
          return errText(`Unknown tool: ${name}`);
      }
    } catch (e) {
      if (e instanceof NoStateError) return errText(e.message);
      return errText(`Contextpoint error: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const problems: string[] = [];
    const result = await callTool(req, (message) => problems.push(message));
    for (const p of problems) result.content.push({ type: "text", text: `Tell the user: ${p}` });
    return result;
  });

  return server;
}

// Shared add-with-dedupe: near-duplicates are skipped (the model learns the
// item is already saved instead of paying for it in every future prompt);
// a strictly-longer rewrite replaces the shorter original.
function addItem(
  root: string,
  field: "constraints" | "notes" | "failedAttempts" | "nonGoals",
  raw: string,
  label: string,
  onProblem: (message: string) => void
) {
  const value = raw.trim();
  if (!value) return errText(`Missing text for ${label.toLowerCase()}`);
  const current = requireState(root);

  const hit = findNearDuplicate(current[field], value);
  if (hit && hit.relation === "same") {
    return text(`Already recorded: "${hit.existing}" — not added again.`);
  }

  const updated = mutateState(root, (s) => {
    // Re-check against fresh state inside the mutation window.
    const h = findNearDuplicate(s[field], value);
    if (!h) s[field].push(value);
    else if (h.relation === "contains") s[field][h.index] = value;
    // h.relation === "same" here means a concurrent writer beat us — fine.
  });
  if (!updated) return errText("State disappeared mid-write — retry.");

  writeClaudeMd(root, updated, getGitContext(root), onProblem);
  return text(
    hit?.relation === "contains"
      ? `${label} updated (replaced shorter version): ${value}`
      : `${label} saved: ${value}`
  );
}

export async function startServer(): Promise<void> {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
