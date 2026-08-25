/**
 * MCP server entry point (stdio transport — local only, per the brief).
 *
 * All logging goes to stderr: stdout carries the MCP protocol stream.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { getStore } from "../domain/store.js";
import { coverageEnvelope, registerTools } from "./tools.js";

export function buildServer(): McpServer {
  const store = getStore();
  const server = new McpServer({
    name: "occulytics-portfolio",
    version: "1.0.0",
  });
  registerTools(server, store);
  server.registerResource(
    "data-coverage",
    "coverage://data-sources",
    {
      title: "Data sources, vintages and known gaps",
      description: "Same payload as the data_coverage tool, for clients that surface resources.",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(coverageEnvelope(store), null, 2),
        },
      ],
    }),
  );
  return server;
}

// Only start the transport when executed directly (tests import buildServer instead).
const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url.endsWith(process.argv[1].split("/").pop()!);

if (invokedDirectly) {
  const server = buildServer();
  const transport = new StdioServerTransport();
  server
    .connect(transport)
    .then(() => console.error("occulytics-portfolio MCP server ready (stdio)"))
    .catch((err) => {
      console.error("Failed to start MCP server:", err);
      process.exit(1);
    });
}
