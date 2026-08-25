import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  fy2020Ranking,
  occupancyOf,
  staffingBelowBenchmark,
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

describe("starTrend", () => {
  const history: CmsHistoryFile = {
    snapshots: [],
    ratings: {
      a: { "2024-07": 2, "2025-07": 3, "2026-07": 4 },
      b: { "2024-07": 3, "2026-07": 3 },
      c: { "2026-07": 5 }, // no 2024 rating → excluded from panel
    },
  };
  const facilities = [fac({ ccn: "a" }), fac({ ccn: "b" }), fac({ ccn: "c" })];

  it("uses a constant panel of facilities rated at both endpoints", () => {
    const t = starTrend(facilities, history);
    expect(t.panelSize).toBe(2);
    expect(t.excludedCount).toBe(1);
    expect(t.meanFrom).toBeCloseTo(2.5, 4);
    expect(t.meanTo).toBeCloseTo(3.5, 4);
    expect(t.delta).toBeCloseTo(1.0, 4);
    expect(t.direction).toBe("improved");
  });

  it("reports null direction for an empty panel instead of fabricating one", () => {
    const t = starTrend([fac({ ccn: "zzz" })], history);
    expect(t.panelSize).toBe(0);
    expect(t.direction).toBeNull();
    expect(t.delta).toBeNull();
  });
});

describe("uniqueByCcn", () => {
  it("deduplicates overlapping operator facility groups", () => {
    const a = fac({ ccn: "1" });
    const b = fac({ ccn: "2" });
    expect(uniqueByCcn([[a, b], [a]])).toHaveLength(2);
  });
});
