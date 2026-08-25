/**
 * Token-cost report: measures what an LLM client actually pays in context to
 * answer each demo question — the tool-result text per question plus the
 * one-time tools/list schema cost.
 *
 *   npm run build && npm run cost
 *
 * Token counts are ESTIMATES (chars ÷ 4, a standard heuristic for JSON/English;
 * real tokenizers vary ±20%). The point is relative cost and regression
 * tracking, not billing-grade precision. Runs fully offline.
 */
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const client = new Client({ name: "cost-report", version: "1.0.0" });
await client.connect(
  new StdioClientTransport({ command: "node", args: [join(repo, "dist", "src", "server", "index.js")] }),
);
const est = (chars) => Math.round(chars / 4);

const { tools } = await client.listTools();
const schemaChars = JSON.stringify(tools).length;

/** Expected tool sequence per demo question (mirrors docs/DEMO.md). */
const SEQUENCES = {
  "Q1  top-5 operators + facility counts": [
    ["operator_concentration", { topN: 5 }],
    ["operator_metrics", { operators: ["Ciena", "Consulate", "Maplewood", "Saber", "Agemo"] }],
  ],
  "Q2  staffing below national average": [
    ["operator_metrics", { operators: ["CommuniCare", "Saber", "Ciena", "Genesis", "Nexion"] }],
  ],
  "Q3  largest operator stars + trend": [
    ["operator_concentration", { topN: 1 }],
    ["operator_metrics", { operators: ["Maplewood", "CommuniCare"] }],
  ],
  "Q4  portfolio occupancy": [["portfolio_occupancy", {}]],
  "Q5  exposure briefing": [
    ["portfolio_overview", {}],
    ["resolve_operator", { query: "Maplewood" }],
  ],
};

console.log(`one-time  tools/list schemas: ${schemaChars} chars ≈ ${est(schemaChars)} tokens\n`);
let total = 0;
for (const [label, calls] of Object.entries(SEQUENCES)) {
  let chars = 0;
  for (const [name, args] of calls) {
    const result = await client.callTool({ name, arguments: args });
    if (result.isError) throw new Error(`${name} errored: ${JSON.stringify(result.content)}`);
    chars += result.content[0].text.length;
  }
  total += chars;
  console.log(`${label}: ${calls.length} call(s), ${chars} chars ≈ ${est(chars)} tokens`);
}
console.log(`\nfive-question session: ${total} chars ≈ ${est(total)} tokens (+ one-time schemas ≈ ${est(schemaChars)})`);
await client.close();
