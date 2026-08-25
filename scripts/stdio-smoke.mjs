/**
 * Pre-demo smoke test: connects a real MCP client to the COMPILED server
 * (dist/) over stdio — the same transport Claude Desktop / Claude Code /
 * MCP Inspector use — from a foreign working directory, and runs one call.
 *
 *   npm run build && npm run smoke
 */
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");

const transport = new StdioClientTransport({
  command: "node",
  args: [join(repo, "dist", "src", "server", "index.js")],
  cwd: "/", // deliberately NOT the repo — proves the server is cwd-independent
});
const client = new Client({ name: "smoke", version: "1.0.0" });
await client.connect(transport);

const { tools } = await client.listTools();
console.log(`tools (${tools.length}):`, tools.map((t) => t.name).join(", "));

const res = await client.callTool({ name: "operator_concentration", arguments: { topN: 5 } });
const env = res.structuredContent;
console.log("operator_concentration status:", env.status);
console.log(
  "FY2020 top-5:",
  env.data.fy2020FullRanking.ranked
    .map((r) => `${r.operator} ${r.pctOfTotalPortfolio}%`)
    .join(" | "),
);

const { resources } = await client.listResources();
console.log("resources:", resources.map((r) => r.uri).join(", "));

await client.close();
console.log("SMOKE OK");
