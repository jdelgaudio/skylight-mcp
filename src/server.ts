import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { loadConfig } from "./config.js";
import { initializeClient } from "./api/client.js";
import { registerCalendarTools } from "./tools/calendar.js";
import { registerChoreTools } from "./tools/chores.js";
import { registerListTools } from "./tools/lists.js";
import { registerTaskTools } from "./tools/tasks.js";
import { registerFamilyTools } from "./tools/family.js";
import { registerRewardTools } from "./tools/rewards.js";
import { registerMiscTools } from "./tools/misc.js";
import { registerMealTools } from "./tools/meals.js";
import { registerPhotoTools } from "./tools/photos.js";

const pkg = JSON.parse(
  readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "..", "package.json"),
    "utf8",
  ),
) as { version: string };

/**
 * Validate config and log in to Skylight. Cheap to call more than once -
 * the underlying client caches its resolved token, so this only performs
 * the actual login on the first call.
 */
export async function initializeSkylight(): Promise<{ hasPlus: boolean }> {
  // Validate configuration before starting
  loadConfig();

  // Initialize client and get subscription status BEFORE tool registration
  const client = await initializeClient();
  return { hasPlus: client.hasPlus() };
}

/**
 * Build a fresh McpServer with all tools registered. Tools read the shared
 * Skylight client singleton themselves, so this does no network I/O and is
 * safe to call once per transport/session (required for Streamable HTTP,
 * where each client session needs its own McpServer instance).
 */
export function buildMcpServer(hasPlus: boolean): McpServer {
  const server = new McpServer({
    name: "skylight",
    version: pkg.version,
  });

  // Register base tools (always available)
  registerCalendarTools(server);
  registerChoreTools(server);
  registerListTools(server);
  registerTaskTools(server);
  registerFamilyTools(server);
  registerMiscTools(server);

  // Register Plus-only tools (hidden for non-Plus users)
  if (hasPlus) {
    registerRewardTools(server);
    registerMealTools(server);
    registerPhotoTools(server);
  }

  return server;
}

/**
 * Create and configure the MCP server for stdio transport (local usage,
 * launched directly by an MCP client like Claude Desktop).
 */
export async function createServer(): Promise<{
  start: () => Promise<void>;
}> {
  const { hasPlus } = await initializeSkylight();
  const server = buildMcpServer(hasPlus);

  return {
    start: async () => {
      const transport = new StdioServerTransport();
      await server.connect(transport);
      console.error(`Skylight MCP Server started (Plus: ${hasPlus})`);
    },
  };
}
