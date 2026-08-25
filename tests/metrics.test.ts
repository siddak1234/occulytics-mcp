import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  aggregateFacilities,
  fy2020Ranking,
  occupancyOf,
  occupancyTrend,
  staffingBelowBenchmark,
  staffingTrend,
  starTrend,
  uniqueByCcn,
} from "../src/domain/metrics.js";
import type { CmsHistoryFile, Facility, OmegaFile } from "../src/domain/types.js";

const omega = JSON.parse(
  readFileSync(join(__dirname, "..", "data", "curated", "omega-10k.json"), "utf-8"),
) as OmegaFile;

function fac(partial: Partial<Facility>): Facility {
  return {
    ccn: "000000",
    name: "Test",
    legalName: "Test LLC",
    state: "OH",
    city: "Testville",
    ownershipType: "For profit",
    chainName: null,
    certifiedBeds: null,
    avgResidentsPerDay: null,
    avgResidentsFootnote: null,
    overallRating: null,
    overallRatingFootnote: null,
    totalNurseHprd: null,
    ...partial,
  };
}

describe("fy2020Ranking", () => {
  const ranking = fy2020Ranking(omega);

  it("merges lease and mortgage exposure per operator (Ciena appears in both sections)", () => {
    const ciena = ranking.ranked.find((r) => r.operator === "Ciena Healthcare")!;
    expect(ciena.leaseInvestment).toBe(321231);
    expect(ciena.mortgageInvestment).toBe(670015);
    expect(ciena.totalInvestment).toBe(991246);
    expect(ciena.totalFacilities).toBe(23 + 46);
  });

  it("ranks by total investment — Ciena first, Consulate second, CommuniCare sixth", () => {
    expect(ranking.ranked.map((r) => r.operator).slice(0, 6)).toEqual([
      "Ciena Healthcare",
      "Consulate Health Care",
      "Maplewood Real Estate Holdings, LLC",
      "Saber Health Group",
      "Agemo Holdings LLC",
      "CommuniCare Health Services, Inc.",
    ]);
  });

  it("computes percentages against the disclosed portfolio total", () => {
    const ciena = ranking.ranked[0]!;
    expect(ciena.pctOfTotalPortfolio).toBeCloseTo((991246 / 9713622) * 100, 2);
    // Named + unattributed shares must cover the whole portfolio.
    const namedPct = ranking.ranked.reduce((a, r) => a + (r.totalInvestment / 9713622) * 100, 0);
    const remainingPct = (ranking.unattributedAggregates.remainingOperators.investment / 9713622) * 100;
    const otherPct =
      ((ranking.unattributedAggregates.assetsHeldForSale.investment +
        ranking.unattributedAggregates.directFinancingLeases.investment) /
        9713622) *
      100;
    expect(namedPct + remainingPct + otherPct).toBeCloseTo(100, 6);
  });
});

describe("occupancyOf", () => {
  it("is bed-weighted and skips facilities missing beds or census", () => {
    const result = occupancyOf([
      fac({ ccn: "1", certifiedBeds: 100, avgResidentsPerDay: 90 }),
      fac({ ccn: "2", certifiedBeds: 50, avgResidentsPerDay: 25 }),
      fac({ ccn: "3", certifiedBeds: null, avgResidentsPerDay: 40 }),
      fac({ ccn: "4", certifiedBeds: 80, avgResidentsPerDay: null }),
    ]);
    expect(result.bedWeightedRate).toBeCloseTo(115 / 150, 4);
    expect(result.facilitiesCounted).toBe(2);
    expect(result.missingCount).toBe(2);
  });

  it("returns null on empty input rather than NaN", () => {
    expect(occupancyOf([]).bedWeightedRate).toBeNull();
  });
});

describe("staffingBelowBenchmark", () => {
  it("counts strictly-below among reporting facilities only", () => {
    const result = staffingBelowBenchmark(
      [
        fac({ ccn: "1", totalNurseHprd: 3.0 }),
        fac({ ccn: "2", totalNurseHprd: 4.5 }),
        fac({ ccn: "3", totalNurseHprd: 3.86 }),
        fac({ ccn: "4", totalNurseHprd: null }),
      ],
      3.86,
    );
    expect(result.belowNationalCount).toBe(1); // 3.0 only; 3.86 is not below
    expect(result.reportedCount).toBe(3);
    expect(result.shareBelowNational).toBeCloseTo(1 / 3, 4);
    expect(result.missingCount).toBe(1);
  });
});

describe("trends (constant panel over snapshot series)", () => {
  // Tuple layout: [overallRating, totalNurseHprd, certifiedBeds, avgResidentsPerDay]
  const history: CmsHistoryFile = {
    snapshots: [],
    series: {
      a: {
        "2024-07": [2, 3.0, 100, 80],
        "2025-07": [3, 3.2, 100, 85],
        "2026-07": [4, 3.4, 100, 90],
      },
      b: {
        "2024-07": [3, null, 50, 40],
        "2026-07": [3, 4.0, 50, 45],
      },
      c: { "2026-07": [5, 4.5, 60, 55] }, // absent in 2024 → excluded from every panel
    },
  };
  const facilities = [fac({ ccn: "a" }), fac({ ccn: "b" }), fac({ ccn: "c" })];

  it("starTrend: panel = rated at both endpoints", () => {
    const t = starTrend(facilities, history);
    expect(t.panelSize).toBe(2);
    expect(t.excludedCount).toBe(1);
    expect(t.from).toBeCloseTo(2.5, 4);
    expect(t.to).toBeCloseTo(3.5, 4);
    expect(t.delta).toBeCloseTo(1.0, 4);
    expect(t.direction).toBe("improved");
  });

  it("staffingTrend: facility 'b' (no 2024 HPRD) drops out of the staffing panel", () => {
    const t = staffingTrend(facilities, history);
    expect(t.panelSize).toBe(1); // only 'a' has HPRD at both endpoints
    expect(t.from).toBeCloseTo(3.0, 4);
    expect(t.to).toBeCloseTo(3.4, 4);
    expect(t.direction).toBe("improved");
  });

  it("occupancyTrend: bed-weighted across the panel", () => {
    const t = occupancyTrend(facilities, history);
    expect(t.panelSize).toBe(2); // a + b report census at both endpoints
    expect(t.from).toBeCloseTo(120 / 150, 4);
    expect(t.to).toBeCloseTo(135 / 150, 4);
    expect(t.direction).toBe("improved");
  });

  it("reports null direction for an empty panel instead of fabricating one", () => {
    const t = starTrend([fac({ ccn: "zzz" })], history);
    expect(t.panelSize).toBe(0);
    expect(t.direction).toBeNull();
    expect(t.delta).toBeNull();
  });
});

describe("aggregateFacilities star distribution", () => {
  it("counts facilities per star so distribution questions are deterministic", () => {
    const agg = aggregateFacilities([
      fac({ ccn: "1", overallRating: 1 }),
      fac({ ccn: "2", overallRating: 1 }),
      fac({ ccn: "3", overallRating: 5 }),
      fac({ ccn: "4", overallRating: null }),
    ]);
    expect(agg.starRating.distribution).toEqual({ "1": 2, "2": 0, "3": 0, "4": 0, "5": 1 });
    expect(agg.starRating.ratedCount).toBe(3);
  });
});

describe("uniqueByCcn", () => {
  it("deduplicates overlapping operator facility groups", () => {
    const a = fac({ ccn: "1" });
    const b = fac({ ccn: "2" });
    expect(uniqueByCcn([[a, b], [a]])).toHaveLength(2);
  });
});
