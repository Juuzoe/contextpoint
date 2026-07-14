#!/usr/bin/env node
import { startServer } from "./server";

startServer().catch((err) => {
  // MCP uses stdout for protocol — errors go to stderr only.
  // eslint-disable-next-line no-console
  console.error("[contextpoint-mcp] fatal:", err);
  process.exit(1);
});
