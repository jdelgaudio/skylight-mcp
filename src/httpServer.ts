import { randomUUID } from "node:crypto";
import { createServer as createNodeHttpServer, type IncomingMessage, type ServerResponse } from "node:http";

import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";

import { buildMcpServer, initializeSkylight } from "./server.js";

const MCP_PATH = "/mcp";

interface Session {
  transport: StreamableHTTPServerTransport;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

/**
 * Reads and JSON-parses the request body. Only used for the very first POST
 * of a new session (we have to inspect the body to tell it's an initialize
 * request before a transport exists to hand the raw stream to).
 */
function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk: Buffer) => {
      data += chunk;
    });
    req.on("end", () => {
      if (!data) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(data));
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    req.on("error", reject);
  });
}

/**
 * Accepts either `Authorization: Bearer <token>` or `?token=<token>` as a
 * query param - some MCP clients (e.g. claude.ai's custom connector UI)
 * only offer a plain URL field with no way to set a custom header.
 */
function isAuthorized(req: IncomingMessage, url: URL, accessToken: string): boolean {
  const authHeader = req.headers.authorization;
  if (authHeader === `Bearer ${accessToken}`) {
    return true;
  }
  return url.searchParams.get("token") === accessToken;
}

/**
 * Runs the server over Streamable HTTP, for deployment as a persistent
 * remote service (e.g. Render), instead of stdio (local, launched by an
 * MCP client). One McpServer instance is created per client session,
 * reusing the single already-authenticated Skylight client singleton
 * underneath, so only the very first login costs a real network round trip.
 */
export async function startHttpServer(): Promise<void> {
  const accessToken = process.env.MCP_ACCESS_TOKEN;
  if (!accessToken) {
    console.error(
      "MCP_ACCESS_TOKEN must be set to run over HTTP - refusing to start unauthenticated. " +
        "Set it to a long random secret and pass it back as ?token=... or an Authorization: Bearer header."
    );
    process.exit(1);
  }

  // Log in to Skylight in the background instead of before listen(): if the
  // login fails at boot (bad credentials, Skylight outage, rate limit) the
  // process used to exit before binding PORT, and Render marked the whole
  // service as failed. Now the port is always bound, the health check stays
  // green, and a failed login is retried on the next MCP session.
  let skylightReady: Promise<{ hasPlus: boolean }> | null = null;
  const ensureSkylight = (): Promise<{ hasPlus: boolean }> => {
    if (!skylightReady) {
      skylightReady = initializeSkylight().catch((error: unknown) => {
        skylightReady = null;
        throw error;
      });
    }
    return skylightReady;
  };
  ensureSkylight().then(
    ({ hasPlus }) => console.error(`Skylight login succeeded (Plus: ${hasPlus})`),
    (error: unknown) => console.error("Skylight login failed at startup; will retry on next MCP session:", error)
  );

  const sessions = new Map<string, Session>();

  const httpServer = createNodeHttpServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://localhost");

      if (url.pathname === "/") {
        // Unauthenticated on purpose - no account data here, just a status
        // ping so Render's health check (and a browser hitting the bare
        // URL) sees something other than a 404.
        sendJson(res, 200, { status: "ok", server: "skylight-mcp", mcp_endpoint: MCP_PATH });
        return;
      }

      if (url.pathname !== MCP_PATH) {
        sendJson(res, 404, { error: "Not found" });
        return;
      }

      // Use 403, not 401 - a 401 tells some clients (e.g. claude.ai) "this
      // needs OAuth discovery", which this server doesn't implement and
      // which breaks the connector entirely.
      if (!isAuthorized(req, url, accessToken)) {
        sendJson(res, 403, { error: "Forbidden" });
        return;
      }

      try {
        const sessionId = req.headers["mcp-session-id"];
        const existing = typeof sessionId === "string" ? sessions.get(sessionId) : undefined;

        if (existing) {
          await existing.transport.handleRequest(req, res);
          return;
        }

        if (req.method === "POST") {
          const body = await readJsonBody(req);

          if (isInitializeRequest(body)) {
            const transport = new StreamableHTTPServerTransport({
              sessionIdGenerator: () => randomUUID(),
              onsessioninitialized: (newSessionId) => {
                sessions.set(newSessionId, { transport });
              },
            });
            transport.onclose = () => {
              if (transport.sessionId) {
                sessions.delete(transport.sessionId);
              }
            };

            let hasPlus: boolean;
            try {
              ({ hasPlus } = await ensureSkylight());
            } catch (error) {
              console.error("Skylight login failed:", error);
              sendJson(res, 503, {
                jsonrpc: "2.0",
                error: { code: -32000, message: "Skylight login failed - check server logs and credentials" },
                id: null,
              });
              return;
            }

            const server = buildMcpServer(hasPlus);
            await server.connect(transport);
            await transport.handleRequest(req, res, body);
            return;
          }
        }

        sendJson(res, 400, {
          jsonrpc: "2.0",
          error: { code: -32000, message: "Bad Request: No valid session ID provided" },
          id: null,
        });
      } catch (error) {
        console.error("Error handling MCP request:", error);
        if (!res.headersSent) {
          sendJson(res, 500, { error: "Internal server error" });
        }
      }
    })();
  });

  const port = Number(process.env.PORT);
  httpServer.listen(port, "0.0.0.0", () => {
    console.error(`Skylight MCP Server listening on port ${port}`);
  });
}
