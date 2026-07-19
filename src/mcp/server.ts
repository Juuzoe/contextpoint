import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { loadState, saveState } from "../core/state/store";
import { getGitContext } from "../core/git/context";
import { compile } from "../core/compiler/compile";
import { writeClaudeMd } from "../core/claudeMd";
import { SavedCheckpoint } from "../core/state/types";

const SERVER_NAME = "contextpoint";
const SERVER_VERSION = "0.3.0";

const ROOT_PROP = {
  type: "string",
  description:
    "Absolute path to the project root. Optional — defaults to the folder Claude Code is running in, which is normally what you want.",
};

const TOOLS = [
  {
    name: "get_context",
    description:
      "Get the current Contextpoint context for this project — task, constraints, failed attempts, notes, changed files, and git state. Returns the compiled prompt.",
    inputSchema: {
      type: "object",
      properties: { root: ROOT_PROP },
    },
  },
  {
    name: "add_constraint",
    description: "Save a constraint to Contextpoint — something Claude must not change or break.",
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
    name: "save_checkpoint",
    description:
      "Save a checkpoint of the current state with a summary of what was decided or completed.",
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

function requireState(root: string) {
  const state = loadState(root);
  if (!state) {
    throw new Error(`No Contextpoint state at ${root}. Start a task in the VS Code panel first.`);
  }
  return state;
}

export function createServer(): Server {
  const server = new Server(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: args = {} } = req.params;
    // Default to the working directory Claude Code launched the server in —
    // with a project-scoped .mcp.json that is the user's project root.
    const root = String((args as any).root ?? "").trim() || process.cwd();

    switch (name) {
      case "get_context": {
        const state = requireState(root);
        const git = getGitContext(root);
        const result = compile(state, git, []);
        return text(result.prompt);
      }
      case "add_constraint": {
        const constraint = String((args as any).constraint ?? "").trim();
        if (!constraint) throw new Error("Missing 'constraint'");
        const state = requireState(root);
        state.constraints.push(constraint);
        saveState(root, state);
        writeClaudeMd(root, state, getGitContext(root));
        return text(`Constraint saved: ${constraint}`);
      }
      case "add_failed_attempt": {
        const attempt = String((args as any).attempt ?? "").trim();
        if (!attempt) throw new Error("Missing 'attempt'");
        const state = requireState(root);
        state.failedAttempts.push(attempt);
        saveState(root, state);
        writeClaudeMd(root, state, getGitContext(root));
        return text(`Failed attempt recorded: ${attempt}`);
      }
      case "add_note": {
        const note = String((args as any).note ?? "").trim();
        if (!note) throw new Error("Missing 'note'");
        const state = requireState(root);
        state.notes.push(note);
        saveState(root, state);
        writeClaudeMd(root, state, getGitContext(root));
        return text(`Note saved: ${note}`);
      }
      case "save_checkpoint": {
        const summary = String((args as any).summary ?? "").trim() || "checkpoint";
        const state = requireState(root);
        const git = getGitContext(root);
        const cp: SavedCheckpoint = {
          id: `cp_${Date.now()}`,
          createdAt: new Date().toISOString(),
          branch: git.branch ?? undefined,
          commit: git.commit ?? undefined,
          changedFiles: git.changedFiles,
          summary,
        };
        state.checkpoints.push(cp);
        saveState(root, state);
        writeClaudeMd(root, state, git);
        return text(`Snapshot saved on ${git.branch ?? "unknown"} @ ${git.commit ?? "unknown"}`);
      }
      case "get_state": {
        const state = loadState(root);
        if (!state) {
          return text(
            `No Contextpoint task has been started for ${root} yet. ` +
              `Ask the user to name a task in the Contextpoint panel, or start one for them.`
          );
        }
        return text(JSON.stringify(state, null, 2));
      }
      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  });

  return server;
}

export async function startServer(): Promise<void> {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
