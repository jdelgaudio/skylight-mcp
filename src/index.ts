#!/usr/bin/env node

import { createServer } from "./server.js";
import { startHttpServer } from "./httpServer.js";

async function main() {
  if (process.env.PORT) {
    // Render (and most PaaS hosts) set PORT to signal "run as a persistent
    // web service" - switch to Streamable HTTP transport instead of stdio,
    // which just exits immediately with nothing attached to its stdin.
    await startHttpServer();
  } else {
    const server = await createServer();
    await server.start();
  }
}

main().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});
