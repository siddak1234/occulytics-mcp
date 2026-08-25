/**
 * Deterministic portfolio/operator computations. Pure functions over the loaded
 * artifacts — no I/O, no MCP, fully unit-testable. Anything numeric an assistant
 * might otherwise "eyeball" across dozens of rows is computed here instead.
 */
import { SERIES } from "./types.js";
import type { CmsHistoryFile, Facility, OmegaFile } from "./types.js";

// --- FY2020 operator ranking -------------------------------------------------

export interface RankedOperator {
  operator: string;
  leaseInvestment: number;
  leaseFacilities: number;
  leaseBeds: number;
  mortgageInvestment: number;
  mortgageFacilities: number;
  mortgageBeds: number;
  totalInvestment: number;
  totalFacilities: number;
  totalBeds: number;
  /** Share of Omega's total FY2020 portfolio ($9.71B), computed — not transcribed. */
  pctOfTotalPortfolio: number;
}

const REMAINING = "Remaining Operators";

/**
 * One row per named operator, operating-lease and mortgage exposure merged
 * (Ciena appears in both sections of the filing), ranked by TOTAL investment —
 * consistent with how Omega's own concentration notes express "% of total
 * investments". Unattributed aggregates are returned separately, never ranked.
 */
export function fy2020Ranking(omega: OmegaFile) {
  const inv = omega.operatorInvestments;
  const byName = new Map<string, RankedOperator>();
  const upsert = (name: string) => {
    let r = byName.get(name);
    if (!r) {
      r = {
        operator: name,
        leaseInvestment: 0, leaseFacilities: 0, leaseBeds: 0,
        mortgageInvestment: 0, mortgageFacilities: 0, mortgageBeds: 0,
        totalInvestment: 0, totalFacilities: 0, totalBeds: 0,
        pctOfTotalPortfolio: 0,
      };
      byName.set(name, r);
    }
    return r;
  };
  for (const row of inv.operatingLeaseFacilities) {
    if (row.operator === REMAINING) continue;
    const r = upsert(row.operator);
    r.leaseInvestment += row.investment;
    r.leaseFacilities += row.facilities;
    r.leaseBeds += row.beds;
  }
  for (const row of inv.mortgages) {
    if (row.operator === REMAINING) continue;
    const r = upsert(row.operator);
    r.mortgageInvestment += row.investment;
    r.mortgageFacilities += row.facilities;
    r.mortgageBeds += row.beds;
  }
  const total = inv.total.investment;
  const ranked = [...byName.values()].map((r) => ({
    ...r,
    totalInvestment: r.leaseInvestment + r.mortgageInvestment,
    totalFacilities: r.leaseFacilities + r.mortgageFacilities,
    totalBeds: r.leaseBeds + r.mortgageBeds,
  }));
  for (const r of ranked) r.pctOfTotalPortfolio = round2((r.totalInvestment / total) * 100);
  ranked.sort((a, b) => b.totalInvestment - a.totalInvestment);

  const remainingLease = inv.operatingLeaseFacilities.find((r) => r.operator === REMAINING);
  const remainingMortgage = inv.mortgages.find((r) => r.operator === REMAINING);
  return {
    asOf: inv.asOf,
    ranked,
    unattributedAggregates: {
      remainingOperators: {
        investment: (remainingLease?.investment ?? 0) + (remainingMortgage?.investment ?? 0),
        facilities: (remainingLease?.facilities ?? 0) + (remainingMortgage?.facilities ?? 0),
        pctOfTotalPortfolio: round2(
          (((remainingLease?.investment ?? 0) + (remainingMortgage?.investment ?? 0)) / total) * 100,
        ),
      },
      assetsHeldForSale: inv.assetsHeldForSale,
      directFinancingLeases: inv.directFinancingLeases,
    },
    totalPortfolio: inv.total,
  };
}

// --- CMS facility aggregation -------------------------------------------------

export interface FacilityAggregate {
  facilityCount: number;
  states: string[];
  starRating: {
    mean: number | null;
    ratedCount: number;
    missingCount: number;
    /** Facility counts per star (1–5) — so "how many are 1-star?" is never left to eyeballing rows. */
    distribution: Record<"1" | "2" | "3" | "4" | "5", number>;
  };
  staffingHprd: { mean: number | null; reportedCount: number; missingCount: number };
  occupancy: OccupancyResult;
}

export interface OccupancyResult {
  /** sum(avg residents/day) / sum(certified beds), bed-weighted. */
  bedWeightedRate: number | null;
  facilitiesCounted: number;
  missingCount: number;
  totalCertifiedBeds: number;
  totalAvgResidentsPerDay: number;
}

export function occupancyOf(facilities: Facility[]): OccupancyResult {
  const usable = facilities.filter(
    (f) => f.certifiedBeds !== null && f.certifiedBeds > 0 && f.avgResidentsPerDay !== null,
  );
  const beds = usable.reduce((a, f) => a + f.certifiedBeds!, 0);
  const residents = usable.reduce((a, f) => a + f.avgResidentsPerDay!, 0);
  return {
    bedWeightedRate: beds > 0 ? round4(residents / beds) : null,
    facilitiesCounted: usable.length,
    missingCount: facilities.length - usable.length,
    totalCertifiedBeds: beds,
    totalAvgResidentsPerDay: Math.round(residents),
  };
}

export function aggregateFacilities(facilities: Facility[]): FacilityAggregate {
  const rated = facilities.filter((f) => f.overallRating !== null);
  const staffed = facilities.filter((f) => f.totalNurseHprd !== null);
  const distribution = { "1": 0, "2": 0, "3": 0, "4": 0, "5": 0 } as FacilityAggregate["starRating"]["distribution"];
  for (const f of rated) distribution[String(f.overallRating) as keyof typeof distribution]++;
  return {
    facilityCount: facilities.length,
    states: [...new Set(facilities.map((f) => f.state))].sort(),
    starRating: {
      mean: rated.length ? round2(mean(rated.map((f) => f.overallRating!))) : null,
      ratedCount: rated.length,
      missingCount: facilities.length - rated.length,
      distribution,
    },
    staffingHprd: {
      mean: staffed.length ? round2(mean(staffed.map((f) => f.totalNurseHprd!))) : null,
      reportedCount: staffed.length,
      missingCount: facilities.length - staffed.length,
    },
    occupancy: occupancyOf(facilities),
  };
}

// --- Staffing vs national benchmark -------------------------------------------

export interface StaffingComparison {
  nationalMeanHprd: number;
  reportedCount: number;
  belowNationalCount: number;
  shareBelowNational: number | null;
  missingCount: number;
}

export function staffingBelowBenchmark(
  facilities: Facility[],
  nationalMeanHprd: number,
): StaffingComparison {
  const reported = facilities.filter((f) => f.totalNurseHprd !== null);
  const below = reported.filter((f) => f.totalNurseHprd! < nationalMeanHprd);
  return {
    nationalMeanHprd,
    reportedCount: reported.length,
    belowNationalCount: below.length,
    shareBelowNational: reported.length ? round4(below.length / reported.length) : null,
    missingCount: facilities.length - reported.length,
  };
}

// --- Trends over archived snapshots --------------------------------------------

export interface MetricTrend {
  metric: string;
  fromSnapshot: string;
  toSnapshot: string;
  method: string;
  panelSize: number;
  excludedCount: number;
  from: number | null;
  mid: number | null;
  to: number | null;
  delta: number | null;
  direction: "improved" | "declined" | "flat" | null;
}

// Kept to one short sentence: this string repeats on every trend block in a
// response (up to 18× for a multi-operator call), so verbosity here is a real
// token cost. The full membership-bias explanation travels once per response
// in the envelope caveats.
const PANEL_METHOD =
  "Constant panel: facilities reporting the metric in both endpoint snapshots; chain membership as of the current file.";

/**
 * Shared constant-panel machinery. `higherIsBetter` decides which sign of delta
 * counts as "improved"; `flatBand` is the |delta| below which we refuse to call a
 * direction (avoids narrating noise as movement).
 */
function panelTrend(
  metricName: string,
  facilities: Facility[],
  history: CmsHistoryFile,
  seriesIndex: number,
  flatBand: number,
  reduce: (panel: Facility[], id: string) => number | null,
  fromId = "2024-07",
  midId = "2025-07",
  toId = "2026-07",
): MetricTrend {
  const has = (f: Facility, id: string) => {
    const v = history.series[f.ccn]?.[id]?.[seriesIndex];
    return v !== null && v !== undefined;
  };
  const panel = facilities.filter((f) => has(f, fromId) && has(f, toId));
  const from = panel.length ? reduce(panel, fromId) : null;
  const to = panel.length ? reduce(panel, toId) : null;
  const midPanel = panel.filter((f) => has(f, midId));
  const mid = midPanel.length ? reduce(midPanel, midId) : null;
  const delta = from !== null && to !== null ? round4(to - from) : null;
  return {
    metric: metricName,
    fromSnapshot: fromId,
    toSnapshot: toId,
    method: PANEL_METHOD,
    panelSize: panel.length,
    excludedCount: facilities.length - panel.length,
    from,
    mid,
    to,
    delta,
    direction:
      delta === null ? null : delta > flatBand ? "improved" : delta < -flatBand ? "declined" : "flat",
  };
}

const seriesVals = (history: CmsHistoryFile, panel: Facility[], id: string, idx: number) =>
  panel
    .map((f) => history.series[f.ccn]?.[id]?.[idx])
    .filter((v): v is number => v !== null && v !== undefined);

/** Mean overall star rating across the panel (1–5). */
export function starTrend(facilities: Facility[], history: CmsHistoryFile): MetricTrend {
  const t = panelTrend("Overall star rating (mean)", facilities, history, SERIES.RATING, 0.05, (panel, id) => {
    const vals = seriesVals(history, panel, id, SERIES.RATING);
    return vals.length ? round2(mean(vals)) : null;
  });
  return t;
}

/** Mean reported total nurse HPRD across the panel. */
export function staffingTrend(facilities: Facility[], history: CmsHistoryFile): MetricTrend {
  return panelTrend("Reported total nurse staffing HPRD (mean)", facilities, history, SERIES.HPRD, 0.05, (panel, id) => {
    const vals = seriesVals(history, panel, id, SERIES.HPRD);
    return vals.length ? round2(mean(vals)) : null;
  });
}

/** Bed-weighted occupancy across the panel (facilities reporting beds AND census in both endpoints). */
export function occupancyTrend(facilities: Facility[], history: CmsHistoryFile): MetricTrend {
  const rate = (panel: Facility[], id: string): number | null => {
    let beds = 0;
    let adr = 0;
    for (const f of panel) {
      const rec = history.series[f.ccn]?.[id];
      const b = rec?.[SERIES.BEDS];
      const a = rec?.[SERIES.ADR];
      if (b !== null && b !== undefined && b > 0 && a !== null && a !== undefined) {
        beds += b;
        adr += a;
      }
    }
    return beds > 0 ? round4(adr / beds) : null;
  };
  // Panel gate on ADR presence; the reducer additionally requires beds>0 per snapshot.
  const t = panelTrend("Bed-weighted occupancy", facilities, history, SERIES.ADR, 0.005, rate);
  return t;
}

// --- helpers -------------------------------------------------------------------

export function uniqueByCcn(groups: Facility[][]): Facility[] {
  const seen = new Set<string>();
  const out: Facility[] = [];
  for (const group of groups) {
    for (const f of group) {
      if (!seen.has(f.ccn)) {
        seen.add(f.ccn);
        out.push(f);
      }
    }
  }
  return out;
}

function mean(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}
function round2(x: number): number {
  return Math.round(x * 100) / 100;
}
function round4(x: number): number {
  return Math.round(x * 10000) / 10000;
}
