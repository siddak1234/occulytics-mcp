/**
 * End-to-end: a real MCP client talking to the real server over an in-memory
 * transport, against the committed data artifacts. One test per demo question —
 * this is the executable version of docs/DEMO.md.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server/index.js";
import type { Envelope } from "../src/domain/types.js";

let client: Client;

beforeAll(async () => {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = buildServer();
  await server.connect(serverTransport);
  client = new Client({ name: "e2e-test", version: "1.0.0" });
  await client.connect(clientTransport);
});

async function call<T = Record<string, any>>(name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  expect(result.isError, `tool ${name} returned an error: ${JSON.stringify(result.content)}`).toBeFalsy();
  const envelope = result.structuredContent as unknown as Envelope<T>;
  expect(envelope, `tool ${name} returned no structuredContent`).toBeTruthy();
  expect(envelope.provenance.length, `tool ${name} must carry provenance`).toBeGreaterThan(0);
  // Every envelope self-reports its estimated payload cost, honestly labeled.
  expect(envelope.cost?.estTokens, `tool ${name} must stamp cost`).toBeGreaterThan(0);
  expect(envelope.cost?.basis).toMatch(/estimate/i);
  return envelope;
}

it("exposes the expected tool surface", async () => {
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name).sort()).toEqual([
    "data_coverage",
    "find_facility",
    "national_benchmarks",
    "operator_concentration",
    "operator_facilities",
    "operator_metrics",
    "portfolio_occupancy",
    "portfolio_overview",
    "resolve_operator",
  ]);
});

describe("Q1 — top five operators by % of investment, and facilities each runs", () => {
  it("returns both vintages, never a blended ranking, with the FY2020 top-5 correct", async () => {
    const env = await call<any>("operator_concentration", { topN: 5 });
    expect(env.status).toBe("partial"); // no complete current ranking exists — by design
    expect(env.data.fy2020FullRanking.ranked).toHaveLength(5);
    expect(env.data.fy2020FullRanking.ranked.map((r: any) => r.operator)).toEqual([
      "Ciena Healthcare",
      "Consulate Health Care",
      "Maplewood Real Estate Holdings, LLC",
      "Saber Health Group",
      "Agemo Holdings LLC",
    ]);
    expect(env.data.fy2020FullRanking.asOf).toBe("2020-12-31");
    expect(env.data.fy2025Disclosed.asOf).toBe("2025-12-31");
    expect(env.data.largestOperator.byInvestment).toBe("Maplewood");
    expect(env.data.largestOperator.byRevenue).toBe("CommuniCare");
    expect(env.caveats.join(" ")).toMatch(/discontinued/i);
  });

  it("reports how many facilities an operator actually runs today (CMS chain)", async () => {
    const env = await call<any>("operator_facilities", { operator: "Saber", limit: 5 });
    expect(env.status).toBe("complete");
    expect(env.data.totalCount).toBeGreaterThan(100); // 127 as of Jul 2026; count drifts monthly
    expect(env.data.facilities).toHaveLength(5);
    expect(env.data.summary.facilityCount).toBe(env.data.totalCount);
  });
});

describe("Q2 — share of top operators' facilities below national staffing average", () => {
  it("computes per-operator and pooled shares deterministically", async () => {
    const env = await call<any>("operator_metrics", {
      operators: ["CommuniCare", "Saber", "Ciena", "Genesis", "Nexion"],
    });
    expect(env.status).toBe("complete");
    for (const op of env.data.perOperator) {
      expect(op.status).toBe("complete");
      expect(op.staffingVsNational.shareBelowNational).toBeGreaterThanOrEqual(0);
      expect(op.staffingVsNational.shareBelowNational).toBeLessThanOrEqual(1);
    }
    expect(env.data.pooled).toBeTruthy();
    expect(env.data.pooled.facilityCount).toBeGreaterThan(300);
    expect(env.data.nationalStaffingMeanHprd).toBeGreaterThan(3);
    expect(env.data.nationalStaffingMeanHprd).toBeLessThan(5);
  });
});

describe("Q3 — largest operator's star average and two-year direction", () => {
  it("is UNSUPPORTED for Maplewood (largest by investment) with the reason", async () => {
    const env = await call<any>("operator_metrics", { operators: ["Maplewood"] });
    expect(env.status).toBe("unsupported");
    expect(env.data.perOperator[0].status).toBe("unsupported");
    expect(env.data.perOperator[0].reason).toMatch(/senior living|assisted/i);
  });

  it("works for CommuniCare (largest by revenue) with a real constant panel", async () => {
    const env = await call<any>("operator_metrics", { operators: ["CommuniCare"] });
    expect(env.status).toBe("complete");
    const op = env.data.perOperator[0];
    expect(op.starRating.mean).toBeGreaterThanOrEqual(1);
    expect(op.starRating.mean).toBeLessThanOrEqual(5);
    expect(op.starTrend.panelSize).toBeGreaterThan(50);
    expect(op.starTrend.fromSnapshot).toBe("2024-07");
    expect(op.starTrend.toSnapshot).toBe("2026-07");
    expect(["improved", "declined", "flat"]).toContain(op.starTrend.direction);
  });
});

describe("rephrased-question robustness (beyond the five verbatim questions)", () => {
  it("'how many of Genesis's facilities are 1-star?' — per-star distribution is server-computed", async () => {
    const env = await call<any>("operator_metrics", { operators: ["Genesis"] });
    const dist = env.data.perOperator[0].starRating.distribution;
    const total = Object.values(dist).reduce((a: number, b: any) => a + b, 0);
    expect(total).toBe(env.data.perOperator[0].starRating.ratedCount);
    expect(dist["1"]).toBeGreaterThan(0); // Genesis skews low; exact count drifts monthly
  });

  it("'how has their occupancy/staffing moved?' — trends exist with real panels", async () => {
    const env = await call<any>("operator_metrics", { operators: ["CommuniCare"] });
    const op = env.data.perOperator[0];
    for (const trend of [op.occupancyTrend, op.staffingTrend]) {
      expect(trend.panelSize).toBeGreaterThan(50);
      expect(["improved", "declined", "flat"]).toContain(trend.direction);
      expect(trend.method).toMatch(/constant panel/i);
    }
    expect(op.occupancyTrend.from).toBeGreaterThan(0.4);
    expect(op.occupancyTrend.to).toBeLessThan(1);
  });

  it("'what about the portfolio occupancy trend?' — proxy trend on the portfolio roll-up", async () => {
    const env = await call<any>("portfolio_occupancy", {});
    expect(env.data.proxyOccupancyTrend.panelSize).toBeGreaterThan(300);
    expect(["improved", "declined", "flat"]).toContain(env.data.proxyOccupancyTrend.direction);
  });

  it("'tell me about Maplewood Healthcare Center in WV' — facility drill-down with reverse operator mapping", async () => {
    const env = await call<any>("find_facility", { query: "Maplewood Healthcare Center", state: "WV" });
    expect(env.status).toBe("complete");
    const f = env.data.facilities[0];
    // Name collision by design: this WV facility is CommuniCare-affiliated, NOT Maplewood Senior Living.
    expect(f.omegaOperator?.id).toBe("communicare");
    expect(f.history["2024-07"]).toBeTruthy();
    expect(env.caveats.join(" ")).toMatch(/does not establish/i);
  });

  it("facility lookup by exact CCN works and unknown facilities come back unsupported", async () => {
    const byName = await call<any>("find_facility", { query: "Maplewood Healthcare Center", state: "WV" });
    const ccn = byName.data.facilities[0].ccn;
    const byCcn = await call<any>("find_facility", { query: ccn });
    expect(byCcn.data.facilities[0].name).toBe(byName.data.facilities[0].name);

    // Clients legitimately send all-digit CCNs as JSON numbers — must coerce, not reject.
    const numericCcn = await call<any>("find_facility", { query: Number(ccn) });
    expect(numericCcn.data.facilities[0]?.ccn ?? "none").toBe(ccn);

    const missing = await call<any>("find_facility", { query: "Definitely Not A Real Facility ZZZ" });
    expect(missing.status).toBe("unsupported");
  });
});

describe("Q4 — portfolio occupancy", () => {
  it("returns a labeled proxy with coverage accounting, excluding Maplewood and low-confidence maps", async () => {
    const env = await call<any>("portfolio_occupancy", {});
    expect(env.status).toBe("partial"); // proxy by design — never presented as complete
    expect(env.data.proxyOccupancy.bedWeightedRate).toBeGreaterThan(0.5);
    expect(env.data.proxyOccupancy.bedWeightedRate).toBeLessThan(1);
    const excluded = env.data.coverage.excludedOperators.map((e: any) => e.operator);
    expect(excluded).toContain("Maplewood Real Estate Holdings, LLC");
    expect(excluded).toContain("Healthcare Homes");
    expect(excluded).toContain("Agemo Holdings LLC"); // low confidence, excluded by default
    expect(env.data.coverage.fy2020InvestmentShareCovered).toBeGreaterThan(20);
    expect(env.caveats.join(" ")).toMatch(/proxy/i);
  });

  it("includes low-confidence mappings only on request", async () => {
    const env = await call<any>("portfolio_occupancy", { includeLowConfidence: true });
    const included = env.data.coverage.includedOperators.map((e: any) => e.operator);
    expect(included).toContain("Agemo Holdings LLC");
  });
});

describe("Q5 — exposure briefing facts for the largest operator", () => {
  it("supplies every deterministic fact the model needs for the paragraph", async () => {
    const overview = await call<any>("portfolio_overview");
    const maplewood = overview.data.operatorConcentration.operators.find(
      (o: any) => o.operatorShort === "Maplewood",
    );
    expect(maplewood.pctOfTotalInvestments.value).toBe(10.0);
    expect(maplewood.pctOfTotalRevenues["2025"]).toBe(6.6);

    const resolved = await call<any>("resolve_operator", { query: "Maplewood" });
    expect(resolved.status).toBe("complete");
    expect(resolved.data.resolved.cmsFacilityCount).toBeNull();
    expect(resolved.caveats.join(" ")).toMatch(/unsupported/i);
  });
});

describe("cross-source questions (10-K piece ↔ CMS piece)", () => {
  it("every operator name from the 10-K ranking resolves directly in CMS-backed tools", async () => {
    const conc = await call<any>("operator_concentration", { topN: 15 });
    const names = conc.data.fy2020FullRanking.ranked.map((r: any) => r.operator);
    const metrics = await call<any>("operator_metrics", { operators: names.slice(0, 10) });
    for (const op of metrics.data.perOperator) {
      expect(op.operator?.canonicalName, `unresolved: ${JSON.stringify(op.query)}`).toBeTruthy();
    }
  });

  it("operator blocks carry 10-K context so cross-source answers need one call", async () => {
    const env = await call<any>("operator_metrics", { operators: ["CommuniCare"] });
    const ctx = env.data.perOperator[0].operator.omegaContext;
    expect(ctx.fy2020.rank).toBe(6);
    expect(ctx.fy2025.pctOfTotalInvestments).toBe(7.2);
    expect(ctx.fy2025.largestBy).toEqual(["revenue"]);

    const maplewood = await call<any>("resolve_operator", { query: "Maplewood" });
    expect(maplewood.data.resolved.omegaContext.fy2025.largestBy).toEqual(["investment"]);
  });
});

describe("honesty guarantees", () => {
  it("never invents an operator: unknown names come back unsupported with the known universe", async () => {
    const env = await call<any>("resolve_operator", { query: "Brookdale" });
    expect(env.status).toBe("unsupported");
    expect(env.data.resolved).toBeNull();
    expect(env.data.knownOperators.length).toBeGreaterThan(5);
  });

  it("data_coverage discloses vintages, mappings and known gaps", async () => {
    const env = await call<any>("data_coverage");
    expect(env.status).toBe("complete");
    expect(env.data.knownGaps.length).toBeGreaterThanOrEqual(4);
    expect(env.data.operatorMappings.some((m: any) => m.method === "none")).toBe(true);
  });
});
