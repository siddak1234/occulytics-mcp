/**
 * MCP tool surface. Thin layer: parse/validate input (zod), call domain functions,
 * wrap in the answer envelope. No computation happens here beyond assembling
 * responses; no prose is generated here beyond caveat sentences that travel with
 * the numbers they qualify.
 *
 * Design rules (see README "Key decisions"):
 *  - Every tool returns the same envelope: { status, data, caveats, provenance }.
 *  - Every operator-taking tool accepts free text and resolves it internally;
 *    a failed resolution is an `unsupported` answer with candidates, never an error.
 *  - Deterministic aggregation is server-side; narrative belongs to the model.
 *  - Vintages are never merged: FY2020 ranking and FY2025 disclosures are separate
 *    blocks with their own as-of dates.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Store } from "../domain/store.js";
import {
  aggregateFacilities,
  fy2020Ranking,
  occupancyOf,
  occupancyTrend,
  staffingBelowBenchmark,
  staffingTrend,
  starTrend,
  uniqueByCcn,
} from "../domain/metrics.js";
import { SERIES } from "../domain/types.js";
import { resolveOperator } from "../domain/resolve.js";
import type { Envelope, Facility, OperatorMapEntry, Provenance, Status } from "../domain/types.js";

// --- envelope plumbing --------------------------------------------------------

const provenanceSchema = z.object({
  source: z.string(),
  asOf: z.string(),
  detail: z.string().optional(),
  url: z.string().optional(),
});

/** Shared output shape: precise envelope, open data object (schemas per-tool would
 * add validation risk during a live demo for little client benefit). */
const envelopeOutputShape = {
  status: z.enum(["complete", "partial", "unsupported"]),
  data: z.object({}).passthrough(),
  caveats: z.array(z.string()),
  provenance: z.array(provenanceSchema),
  cost: z.object({ chars: z.number(), estTokens: z.number(), basis: z.string() }),
};

function respond<T extends object>(envelope: Envelope<T>) {
  // Self-reported cost: measured on the payload before the cost block is added
  // (the block itself adds ~15 tokens). An estimate — the server never sees the
  // client's real tokenizer — labeled as such via `basis`.
  const chars = JSON.stringify(envelope).length;
  const stamped: Envelope<T> = {
    ...envelope,
    cost: { chars, estTokens: Math.round(chars / 4), basis: "chars/4 estimate, excl. this block" },
  };
  return {
    // Compact JSON: the text block is what LLM clients feed the model, and
    // pretty-print whitespace measured ~26% of per-question token cost
    // (npm run cost). Humans get the same payload rendered via structuredContent.
    content: [{ type: "text" as const, text: JSON.stringify(stamped) }],
    structuredContent: stamped as unknown as Record<string, unknown>,
  };
}

function provOmega(store: Store, filingKey: "fy2025" | "fy2020", detail: string): Provenance {
  const filing = store.omega.filings[filingKey]!;
  return {
    source: `Omega Healthcare Investors ${filing.form} (FY ${filing.fiscalYearEnd.slice(0, 4)})`,
    asOf: filing.fiscalYearEnd,
    detail,
    url: filing.url,
  };
}

function provCms(store: Store, detail?: string): Provenance {
  return {
    source: store.cms.source.dataset,
    asOf: store.cms.source.processingDate,
    ...(detail ? { detail } : {}),
    url: store.cms.source.url,
  };
}

function provCmsHistory(store: Store): Provenance {
  return {
    source: "CMS Provider Information — archived monthly snapshots",
    asOf: store.history.snapshots.map((s) => s.id).join(", "),
    detail: "Monthly archives from the CMS Provider Data Catalog",
    url: "https://data.cms.gov/provider-data/archived-data/nursing-homes",
  };
}

// --- operator resolution helpers ---------------------------------------------

interface ResolvedBlock {
  query: string;
  id: string;
  canonicalName: string;
  matchedVia: string;
  cmsMatch: OperatorMapEntry["cmsMatch"];
  unmappableReason?: string;
  /** 10-K portfolio context, so cross-source questions ("quality of our biggest
   * operator?") resolve in ONE call instead of concentration + metrics. */
  omegaContext: {
    fy2020: { rank: number; pctOfTotalPortfolio: number } | null;
    fy2025: { pctOfTotalInvestments: number; qualifier: string; largestBy: string[] } | null;
  };
}

function resolveBlock(store: Store, query: string): {
  entry: OperatorMapEntry | null;
  block: ResolvedBlock | null;
  candidates: { id: string; canonicalName: string }[];
} {
  const { resolution, candidates } = resolveOperator(query, store.operatorMap);
  if (!resolution) {
    return {
      entry: null,
      block: null,
      candidates: candidates.map((c) => ({ id: c.id, canonicalName: c.canonicalName })),
    };
  }
  const e = resolution.entry;
  return {
    entry: e,
    block: {
      query,
      id: e.id,
      canonicalName: e.canonicalName,
      matchedVia: resolution.matchedVia,
      cmsMatch: e.cmsMatch,
      ...(e.unmappableReason ? { unmappableReason: e.unmappableReason } : {}),
      omegaContext: omegaContextFor(store, e),
    },
    candidates: [],
  };
}

/** Static per-operator 10-K context, computed once at startup. */
const omegaContextCache = new WeakMap<Store, Map<string, ResolvedBlock["omegaContext"]>>();

function omegaContextFor(store: Store, entry: OperatorMapEntry): ResolvedBlock["omegaContext"] {
  let cache = omegaContextCache.get(store);
  if (!cache) {
    cache = new Map();
    const ranking = fy2020Ranking(store.omega);
    const current = store.omega.operatorConcentrationCurrent;
    for (const op of store.operatorMap) {
      const idx = ranking.ranked.findIndex((r) => r.operator === op.canonicalName);
      const disclosed = current.operators.find((o) => o.operator === op.canonicalName);
      const largestBy: string[] = [];
      if (disclosed?.operatorShort === current.largestByInvestment) largestBy.push("investment");
      if (disclosed?.operatorShort === current.largestByRevenue) largestBy.push("revenue");
      cache.set(op.id, {
        fy2020: idx >= 0 ? { rank: idx + 1, pctOfTotalPortfolio: ranking.ranked[idx]!.pctOfTotalPortfolio } : null,
        fy2025: disclosed
          ? {
              pctOfTotalInvestments: disclosed.pctOfTotalInvestments.value,
              qualifier: disclosed.pctOfTotalInvestments.qualifier,
              largestBy,
            }
          : null,
      });
    }
    omegaContextCache.set(store, cache);
  }
  return cache.get(entry.id) ?? { fy2020: null, fy2025: null };
}

function knownOperators(store: Store) {
  return store.operatorMap.map((o) => ({
    id: o.id,
    canonicalName: o.canonicalName,
    cmsCoverage: o.cmsMatch
      ? `${o.cmsMatch.method} (${o.cmsMatch.confidence} confidence)`
      : "none — CMS metrics unsupported",
  }));
}

const SUPERSET_CAVEAT =
  "CMS chain facilities are ALL facilities affiliated with the operator, not only those leased from Omega — Omega does not disclose which facilities it owns, so operator-level CMS metrics describe the operator's whole operation.";

// --- tool registration ---------------------------------------------------------

export function registerTools(server: McpServer, store: Store): void {
  const annotations = { readOnlyHint: true };

  // 1 ─────────────────────────────────────────────────────────────────────────
  server.registerTool(
    "portfolio_overview",
    {
      title: "Portfolio overview (Omega 10-K)",
      description:
        "Omega Healthcare Investors' portfolio as disclosed in the latest 10-K (FY2025): total investments by property type, facility mix, geographic concentration, and the operators named in the concentration note. For a ranked list of operators use operator_concentration — this overview names only the two operators the FY2025 filing discloses.",
      inputSchema: {},
      outputSchema: envelopeOutputShape,
      annotations,
    },
    async () =>
      respond({
        status: "complete",
        data: {
          portfolioSummary: store.omega.portfolioSummary,
          operatorConcentration: store.omega.operatorConcentrationCurrent,
        },
        caveats: [
          "The 10-K does not disclose a facility-level portfolio list, so facility-level portfolio questions require the CMS join described in data_coverage.",
          "Dollar figures are USD thousands, gross investment, as filed.",
        ],
        provenance: [provOmega(store, "fy2025", "Item 1 'Portfolio and Investment Summary'; Note 13 'Concentration of Risk'")],
      }),
  );

  // 2 ─────────────────────────────────────────────────────────────────────────
  server.registerTool(
    "operator_concentration",
    {
      title: "Operator concentration ranking",
      description:
        "Omega's operators ranked by share of total investments. Returns two separately-dated blocks that must not be blended: (1) fy2025Disclosed — the current filing's named concentrations (Maplewood ≥10% of investments, CommuniCare 7.2%; largest-by-revenue vs largest-by-investment differ); (2) fy2020FullRanking — the last complete per-operator table Omega ever filed (Dec 31, 2020), with lease vs mortgage decomposition and computed percentages. Use this for any 'top N operators' question and always report each block's as-of date.",
      inputSchema: {
        topN: z
          .number()
          .int()
          .min(1)
          .max(15)
          .default(10)
          .describe("How many FY2020-ranked operators to return (named operators only; max 15)"),
      },
      outputSchema: envelopeOutputShape,
      annotations,
    },
    async ({ topN }) => {
      const ranking = fy2020Ranking(store.omega);
      return respond({
        status: "partial",
        data: {
          largestOperator: {
            asOf: store.omega.operatorConcentrationCurrent.asOf,
            byInvestment: store.omega.operatorConcentrationCurrent.largestByInvestment,
            byRevenue: store.omega.operatorConcentrationCurrent.largestByRevenue,
            note: "Per the FY2025 10-K: Maplewood approximated or exceeded 10% of total investments; CommuniCare led revenues at 10.3% (and is 7.2% of investments).",
          },
          fy2025Disclosed: store.omega.operatorConcentrationCurrent,
          fy2020FullRanking: {
            ...ranking,
            ranked: ranking.ranked.slice(0, topN),
            rankedTotalAvailable: ranking.ranked.length,
            basisNote:
              "Ranked by TOTAL investment (operating leases + mortgages), matching how Omega's concentration notes express '% of total investments'. Notable: with mortgages included, Ciena Healthcare ($991.2M) — not Consulate — was the largest FY2020 exposure, and CommuniCare ranks 6th. By operating leases alone the top five are Consulate, Maplewood, Saber, Agemo, CommuniCare.",
          },
        },
        caveats: [
          "Status is 'partial' because a complete CURRENT ranking does not exist: Omega discontinued the full per-operator table after the FY2020 10-K. The FY2020 ranking is complete but five years stale (several operators restructured since — e.g. Consulate/LaVie bankruptcy); the FY2025 disclosures are current but name only two operators.",
          "All percentages are computed from disclosed dollar amounts; the filings disclose dollars, facility counts and beds.",
        ],
        provenance: [
          provOmega(store, "fy2020", "Item 2 'Properties' — property investment summary table"),
          provOmega(store, "fy2025", "Note 13 'Concentration of Risk — Operator Concentration'"),
        ],
      });
    },
  );

  // 3 ─────────────────────────────────────────────────────────────────────────
  server.registerTool(
    "resolve_operator",
    {
      title: "Resolve an operator name",
      description:
        "Resolve a free-text operator name to the curated Omega operator record and its CMS chain mapping (method, confidence, caveats). Use to disambiguate names or check whether CMS metrics are even possible for an operator before asking for them. Other tools resolve names internally, so calling this first is optional.",
      inputSchema: {
        query: z.string().min(1).describe("Operator name, e.g. 'Maplewood', 'CommuniCare', 'Saber Health'"),
      },
      outputSchema: envelopeOutputShape,
      annotations,
    },
    async ({ query }) => {
      const { entry, block, candidates } = resolveBlock(store, query);
      if (!entry || !block) {
        return respond({
          status: "unsupported",
          data: { query, resolved: null, candidates, knownOperators: knownOperators(store) },
          caveats: [
            candidates.length > 1
              ? `'${query}' is ambiguous between ${candidates.length} operators — pick one of the candidates.`
              : `'${query}' does not match any operator in Omega's 10-K disclosures. Only operators named in the FY2020 or FY2025 filings are known to this server.`,
          ],
          provenance: [provOmega(store, "fy2020", "Operator universe from the last full operator table")],
        });
      }
      const facilities = store.facilitiesForOperator(entry);
      return respond({
        status: "complete",
        data: {
          resolved: {
            ...block,
            aliases: entry.aliases,
            cmsFacilityCount: entry.cmsMatch ? facilities.length : null,
            mappingCaveats: entry.caveats,
          },
        },
        caveats: entry.cmsMatch
          ? [SUPERSET_CAVEAT]
          : [`CMS metrics for this operator are unsupported: ${entry.unmappableReason}`],
        provenance: [provCms(store, "Chain/legal-name verification"), provOmega(store, "fy2020", "Operator universe")],
      });
    },
  );

  // 4 ─────────────────────────────────────────────────────────────────────────
  server.registerTool(
    "operator_facilities",
    {
      title: "List an operator's CMS facilities",
      description:
        "The CMS-certified nursing facilities affiliated with an operator (via its CMS chain), each with star rating, staffing hours, beds and occupancy, plus an aggregate summary. Output is paged (default 25 rows) — the summary block always covers ALL matching facilities. Accepts free-text operator names.",
      inputSchema: {
        operator: z.string().min(1).describe("Operator name (free text; resolved internally)"),
        state: z.string().length(2).optional().describe("Optional two-letter state filter, e.g. 'OH'"),
        limit: z.number().int().min(1).max(100).default(25),
        offset: z.number().int().min(0).default(0),
      },
      outputSchema: envelopeOutputShape,
      annotations,
    },
    async ({ operator, state, limit, offset }) => {
      const { entry, block, candidates } = resolveBlock(store, operator);
      if (!entry || !block) {
        return respond({
          status: "unsupported",
          data: { query: operator, candidates, knownOperators: knownOperators(store) },
          caveats: [`Could not resolve operator '${operator}'.`],
          provenance: [provOmega(store, "fy2020", "Operator universe")],
        });
      }
      if (!entry.cmsMatch) {
        return respond({
          status: "unsupported",
          data: { operator: block, facilities: [] },
          caveats: [
            `No CMS facilities can be attributed to ${entry.canonicalName}: ${entry.unmappableReason}`,
            ...entry.caveats,
          ],
          provenance: [provCms(store)],
        });
      }
      let facilities = store.facilitiesForOperator(entry);
      const stateFilter = state?.toUpperCase();
      if (stateFilter) facilities = facilities.filter((f) => f.state === stateFilter);
      facilities = [...facilities].sort(
        (a, b) => a.state.localeCompare(b.state) || a.name.localeCompare(b.name),
      );
      const page = facilities.slice(offset, offset + limit);
      const caveats = [SUPERSET_CAVEAT, ...entry.caveats];
      if (facilities.length > page.length) {
        caveats.push(
          `Showing ${page.length} of ${facilities.length} facilities (offset ${offset}). The summary block covers all ${facilities.length}; narrow with 'state' or page with 'offset' for more rows.`,
        );
      }
      return respond({
        status: "complete",
        data: {
          operator: block,
          confidence: entry.cmsMatch.confidence,
          stateFilter: stateFilter ?? null,
          totalCount: facilities.length,
          returnedCount: page.length,
          offset,
          summary: aggregateFacilities(facilities),
          facilities: page.map((f) => ({
            ccn: f.ccn,
            name: f.name,
            city: f.city,
            state: f.state,
            overallRating: f.overallRating,
            totalNurseHprd: f.totalNurseHprd,
            certifiedBeds: f.certifiedBeds,
            avgResidentsPerDay: f.avgResidentsPerDay,
            ownershipType: f.ownershipType,
          })),
        },
        caveats,
        provenance: [provCms(store)],
      });
    },
  );

  // 5 ─────────────────────────────────────────────────────────────────────────
  server.registerTool(
    "operator_metrics",
    {
      title: "Operator quality/staffing/occupancy metrics",
      description:
        "Deterministic CMS metrics for one or more operators (1–10, free-text names): average star rating with per-star distribution, share of facilities below the national average on reported nurse staffing hours per resident day, bed-weighted occupancy, and two-year constant-panel trends (Jul 2024 → Jul 2026) for star rating, staffing HPRD, and occupancy. When multiple operators are given, a server-computed pooled block (union of facilities, deduplicated) is included — do not sum per-operator numbers yourself. Operators without CMS coverage are reported as unsupported with the reason, never silently dropped.",
      inputSchema: {
        operators: z
          .array(z.string().min(1))
          .min(1)
          .max(10)
          .describe("Operator names, e.g. ['CommuniCare', 'Saber', 'Maplewood']"),
      },
      outputSchema: envelopeOutputShape,
      annotations,
    },
    async ({ operators }) => {
      const perOperator: object[] = [];
      const mappedFacilityGroups: Facility[][] = [];
      const mappedNames: string[] = [];
      const caveats = new Set<string>();
      let mappedCount = 0;

      for (const query of operators) {
        const { entry, block, candidates } = resolveBlock(store, query);
        if (!entry || !block) {
          perOperator.push({
            query,
            status: "unsupported" as Status,
            reason: `Could not resolve '${query}' to a known Omega operator.`,
            candidates,
          });
          continue;
        }
        if (!entry.cmsMatch) {
          perOperator.push({
            operator: block,
            status: "unsupported" as Status,
            reason: entry.unmappableReason,
            operatorCaveats: entry.caveats,
          });
          continue;
        }
        const facilities = store.facilitiesForOperator(entry);
        perOperator.push({
          operator: block,
          status: "complete" as Status,
          confidence: entry.cmsMatch.confidence,
          facilityCount: facilities.length,
          starRating: aggregateFacilities(facilities).starRating,
          starTrend: starTrend(facilities, store.history),
          staffingVsNational: staffingBelowBenchmark(facilities, store.benchmarks.staffing.nationalMean),
          staffingTrend: staffingTrend(facilities, store.history),
          occupancy: occupancyOf(facilities),
          occupancyTrend: occupancyTrend(facilities, store.history),
          operatorCaveats: entry.caveats,
        });
        mappedFacilityGroups.push(facilities);
        mappedNames.push(entry.canonicalName);
        mappedCount++;
        if (entry.cmsMatch.confidence === "low") {
          caveats.add(
            `${entry.canonicalName}: mapping confidence is LOW (${entry.caveats[0] ?? "see resolve_operator"}) — treat its numbers as indicative.`,
          );
        }
      }

      let pooled: object | null = null;
      if (mappedFacilityGroups.length >= 2) {
        const union = uniqueByCcn(mappedFacilityGroups);
        pooled = {
          operatorsIncluded: mappedNames,
          facilityCount: union.length,
          starRating: aggregateFacilities(union).starRating,
          starTrend: starTrend(union, store.history),
          staffingVsNational: staffingBelowBenchmark(union, store.benchmarks.staffing.nationalMean),
          staffingTrend: staffingTrend(union, store.history),
          occupancy: occupancyOf(union),
          occupancyTrend: occupancyTrend(union, store.history),
        };
      }

      caveats.add(SUPERSET_CAVEAT);
      caveats.add(
        "Trends use a constant panel (facilities reporting the metric in both endpoint snapshots). Chain membership is as-of the current file — CMS does not publish historical membership — so values from before a facility joined the chain attribute to it.",
      );
      const status: Status =
        mappedCount === 0 ? "unsupported" : mappedCount === operators.length ? "complete" : "partial";
      if (status === "partial") {
        caveats.add(
          "Some requested operators have no CMS coverage — their entries carry the reason. Any roll-up you narrate should say who is excluded.",
        );
      }
      return respond({
        status,
        data: {
          nationalStaffingMeanHprd: store.benchmarks.staffing.nationalMean,
          perOperator,
          pooled,
        },
        caveats: [...caveats],
        provenance: [provCms(store), provCmsHistory(store)],
      });
    },
  );

  // 6 ─────────────────────────────────────────────────────────────────────────
  server.registerTool(
    "portfolio_occupancy",
    {
      title: "Portfolio occupancy (CMS proxy)",
      description:
        "Best-supported occupancy estimate for Omega's portfolio. Omega's 10-K discloses neither occupancy nor a facility list, so this is a defined PROXY: bed-weighted occupancy (avg residents/day ÷ certified beds) across the US nursing facilities of Omega's mapped operator chains, with explicit coverage accounting (who is included, who is excluded and why, and what share of Omega's last fully-disclosed portfolio that covers). Low-confidence operator mappings are excluded unless includeLowConfidence is true.",
      inputSchema: {
        includeLowConfidence: z
          .boolean()
          .default(false)
          .describe("Include operators whose CMS mapping confidence is 'low' (e.g. Agemo→Signature)"),
      },
      outputSchema: envelopeOutputShape,
      annotations,
    },
    async ({ includeLowConfidence }) => {
      const ranking = fy2020Ranking(store.omega);
      const pctFor = (entry: OperatorMapEntry): number | null =>
        ranking.ranked.find((r) => r.operator === entry.canonicalName)?.pctOfTotalPortfolio ?? null;

      const included: OperatorMapEntry[] = [];
      const excluded: { operator: string; reason: string; fy2020PctOfPortfolio: number | null }[] = [];
      for (const entry of store.operatorMap) {
        if (!entry.cmsMatch) {
          excluded.push({
            operator: entry.canonicalName,
            reason: entry.unmappableReason ?? "No CMS mapping",
            fy2020PctOfPortfolio: pctFor(entry),
          });
        } else if (entry.cmsMatch.confidence === "low" && !includeLowConfidence) {
          excluded.push({
            operator: entry.canonicalName,
            reason: "Mapping confidence is 'low'; excluded by default (set includeLowConfidence to include).",
            fy2020PctOfPortfolio: pctFor(entry),
          });
        } else {
          included.push(entry);
        }
      }
      const union = uniqueByCcn(included.map((e) => store.facilitiesForOperator(e)));
      const occupancy = occupancyOf(union);
      const coveredPct = included
        .map(pctFor)
        .filter((p): p is number => p !== null)
        .reduce((a, b) => a + b, 0);

      return respond({
        status: "partial",
        data: {
          proxyOccupancy: occupancy,
          proxyOccupancyTrend: occupancyTrend(union, store.history),
          nationalBenchmark: store.benchmarks.occupancy,
          coverage: {
            includedOperators: included.map((e) => ({
              operator: e.canonicalName,
              confidence: e.cmsMatch!.confidence,
              facilityCount: store.facilitiesForOperator(e).length,
              fy2020PctOfPortfolio: pctFor(e),
            })),
            excludedOperators: excluded,
            fy2020InvestmentShareCovered: Math.round(coveredPct * 100) / 100,
            coverageNote:
              "Coverage shares use the FY2020 10-K (last full per-operator disclosure) — current shares are not disclosed. 'Remaining Operators' (~40% of the FY2020 portfolio) were never itemized and cannot be covered.",
          },
        },
        caveats: [
          "This is a proxy, not Omega's actual portfolio occupancy: Omega discloses no occupancy figure and no facility list, so the computation runs over ALL US nursing facilities of the mapped operator chains — a superset of Omega-owned facilities, and it misses Omega's UK facilities and senior-living (ALF) communities entirely (Maplewood alone is ≥10% of investments).",
          "Formula: sum(Average Number of Residents per Day) ÷ sum(Number of Certified Beds). Certified beds can exceed beds in service, which understates operational occupancy.",
        ],
        provenance: [provCms(store), provOmega(store, "fy2020", "Coverage weights from the operator investment table")],
      });
    },
  );

  // 7 ─────────────────────────────────────────────────────────────────────────
  server.registerTool(
    "find_facility",
    {
      title: "Find a specific facility",
      description:
        "Look up individual CMS-certified nursing facilities by CCN (exact) or name fragment, optionally filtered by state. Returns full current metrics, the two-year metric history per snapshot, and — when the facility's chain or legal name maps back to one of Omega's known operators — that affiliation (which indicates the operator relationship, NOT proof that Omega owns the building). Use for drill-downs like 'tell me about their Dayton facility'.",
      inputSchema: {
        // coerce: clients legitimately send all-digit CCNs as JSON numbers
        query: z.coerce
          .string()
          .min(2)
          .describe("CCN (e.g. '365914') or part of a facility name (e.g. 'Maplewood Healthcare')"),
        state: z.string().length(2).optional().describe("Optional two-letter state filter"),
        limit: z.number().int().min(1).max(25).default(10),
      },
      outputSchema: envelopeOutputShape,
      annotations,
    },
    async ({ query, state, limit }) => {
      const matches = store.searchFacilities(query, state?.toUpperCase());
      if (matches.length === 0) {
        return respond({
          status: "unsupported",
          data: { query, stateFilter: state?.toUpperCase() ?? null, totalMatches: 0, facilities: [] },
          caveats: [
            `No CMS-certified nursing facility matches '${query}'${state ? ` in ${state.toUpperCase()}` : ""}. Note the CMS file covers US nursing homes only — assisted-living/senior-living communities and UK care homes are outside it.`,
          ],
          provenance: [provCms(store)],
        });
      }
      const page = matches.slice(0, limit);
      const snapshotIds = store.history.snapshots.map((s) => s.id);
      const facilities = page.map((f) => {
        const operator = store.operatorForFacility(f);
        const history: Record<string, object | null> = {};
        for (const id of snapshotIds) {
          const rec = store.history.series[f.ccn]?.[id];
          history[id] = rec
            ? {
                overallRating: rec[SERIES.RATING],
                totalNurseHprd: rec[SERIES.HPRD],
                certifiedBeds: rec[SERIES.BEDS],
                avgResidentsPerDay: rec[SERIES.ADR],
              }
            : null;
        }
        return {
          ...f,
          occupancy:
            f.certifiedBeds && f.avgResidentsPerDay !== null
              ? Math.round((f.avgResidentsPerDay / f.certifiedBeds) * 10000) / 10000
              : null,
          omegaOperator: operator
            ? {
                id: operator.id,
                canonicalName: operator.canonicalName,
                matchMethod: operator.cmsMatch!.method,
                confidence: operator.cmsMatch!.confidence,
              }
            : null,
          history,
        };
      });
      const caveats = [
        "omegaOperator indicates chain/legal-name affiliation with a known Omega operator — it does NOT establish that Omega owns this building (Omega's facility-level portfolio is not public).",
      ];
      if (matches.length > page.length) {
        caveats.push(`Showing ${page.length} of ${matches.length} matches — narrow with 'state' or a longer name fragment.`);
      }
      return respond({
        status: "complete",
        data: {
          query,
          stateFilter: state?.toUpperCase() ?? null,
          totalMatches: matches.length,
          returnedCount: page.length,
          facilities,
        },
        caveats,
        provenance: [provCms(store), provCmsHistory(store)],
      });
    },
  );

  // 8 ─────────────────────────────────────────────────────────────────────────
  server.registerTool(
    "national_benchmarks",
    {
      title: "National CMS benchmarks",
      description:
        "National reference values computed from the current CMS Provider Information file: mean reported total nurse staffing HPRD, star-rating mean and distribution, and bed-weighted national occupancy — each with method and sample size. Use these to contextualize operator metrics.",
      inputSchema: {},
      outputSchema: envelopeOutputShape,
      annotations,
    },
    async () =>
      respond({
        status: "complete",
        data: { ...store.benchmarks },
        caveats: ["Benchmarks are computed at ingestion from the full national file; methods are recorded per metric."],
        provenance: [provCms(store)],
      }),
  );

  // 9 ─────────────────────────────────────────────────────────────────────────
  server.registerTool(
    "data_coverage",
    {
      title: "Data sources, vintages and known gaps",
      description:
        "What this server knows, from where, as of when — and what it cannot know. Call this when asked about data freshness, reliability, methodology, or why an answer is qualified. Mirrored as MCP resource coverage://data-sources.",
      inputSchema: {},
      outputSchema: envelopeOutputShape,
      annotations,
    },
    async () => respond(coverageEnvelope(store)),
  );
}

// Shared between the data_coverage tool and the coverage:// resource.
export function coverageEnvelope(store: Store): Envelope<Record<string, unknown>> {
  return {
    status: "complete",
    data: {
      sources: [
        {
          name: "Omega Healthcare Investors 10-K filings (SEC EDGAR)",
          vintages: [
            {
              filing: "FY2025 (filed 2026-02-09)",
              provides:
                "Portfolio totals and mix, geographic concentration, named operator concentrations (Maplewood ≥10% of investments, CommuniCare 7.2%; revenue shares for both).",
            },
            {
              filing: "FY2020 (filed 2021-02-22)",
              provides:
                "The LAST full per-operator investment table Omega ever filed (top 10 named + aggregate; beds, facilities, $ by lease/mortgage). Later filings dropped it — this is why full operator rankings carry a staleness caveat.",
            },
          ],
          ingestion:
            "Hand-transcribed into data/curated/omega-10k.json with per-fact citations; validated by checksum tests (every summable column must reproduce the filing's disclosed subtotals and totals).",
        },
        {
          name: "CMS Nursing Home Provider Information (Provider Data Catalog)",
          currentFile: store.cms.source.sourceFile,
          processingDate: store.cms.source.processingDate,
          facilities: store.cms.facilities.length,
          historySnapshots: store.history.snapshots,
          ingestion: "scripts/ingest.ts — automated download, projection and validation; artifacts committed for offline runs.",
        },
      ],
      operatorMappings: store.operatorMap.map((e) => ({
        operator: e.canonicalName,
        method: e.cmsMatch?.method ?? "none",
        confidence: e.cmsMatch?.confidence ?? null,
        cmsFacilities: e.cmsMatch ? store.facilitiesForOperator(e).length : 0,
        ...(e.unmappableReason ? { unmappableReason: e.unmappableReason } : {}),
      })),
      knownGaps: [
        "Omega's facility-level portfolio is not public: no 10-K lists its facilities, so 'our facilities' questions are answered via operator chains (a superset) and labeled as proxies.",
        "No full CURRENT operator ranking exists — last complete table is FY2020.",
        "UK facilities (17.7% of real estate) and senior-living communities (Maplewood, ≥10% of investments) have no CMS nursing-home coverage.",
        "CMS chain membership is current-only; trends attribute a facility's past metrics to its current chain.",
        "CMS suppresses some facility metrics (footnoted); suppressed values are excluded and counted in 'missing' fields.",
      ],
    },
    caveats: [],
    provenance: [
      provOmega(store, "fy2025", "Filing metadata"),
      provOmega(store, "fy2020", "Filing metadata"),
      provCms(store),
    ],
  };
}
