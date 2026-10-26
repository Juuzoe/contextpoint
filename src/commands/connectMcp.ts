import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";

// Absolute path to the MCP server that ships inside this installed extension.
// `npx contextpoint` does NOT work — the package isn't on npm — so we point
// Claude Code straight at the bundled server script.
export function mcpServerPath(extensionPath: string): string {
  return path.join(extensionPath, "dist", "mcp", "index.js");
}

export function mcpEntry(extensionPath: string) {
  return { command: "node", args: [mcpServerPath(extensionPath)] };
}

// Writes/merges a project-scoped .mcp.json so Claude Code discovers the
// Contextpoint server automatically. Preserves any other servers already
// configured. Returns the path written, or null on failure. If an existing
// .mcp.json can't be parsed, it is left untouched and null is returned, so a
// corrupt file never causes the user's other servers to be overwritten.
export function writeMcpConfig(root: string, extensionPath: string): string | null {
  const mcpFile = path.join(root, ".mcp.json");

  let config: any = {};
  if (fs.existsSync(mcpFile)) {
    try {
      config = JSON.parse(fs.readFileSync(mcpFile, "utf8"));
    } catch {
      return null;
    }
    if (!config || typeof config !== "object" || Array.isArray(config)) return null;
  }
  if (!config.mcpServers || typeof config.mcpServers !== "object") config.mcpServers = {};
  config.mcpServers.contextpoint = mcpEntry(extensionPath);

  try {
    fs.writeFileSync(mcpFile, JSON.stringify(config, null, 2) + "\n");
    return mcpFile;
  } catch {
    return null;
  }
}

export async function connectClaudeCode(root: string, extensionPath: string): Promise<void> {
  const written = writeMcpConfig(root, extensionPath);
  if (!written) {
    vscode.window.showErrorMessage(
      "Contextpoint couldn't update .mcp.json. If the file exists, make sure it contains valid JSON (it was left unchanged); otherwise check folder permissions."
    );
    return;
  }

  const pick = await vscode.window.showInformationMessage(
    "Claude Code connected — wrote .mcp.json. Open Claude Code in this folder, then approve the “contextpoint” server when it asks. Restart Claude Code (or run /mcp) if it's already open.",
    "How it works"
  );
  if (pick === "How it works") {
    vscode.commands.executeCommand("contextpoint.showHelp");
  }
}
