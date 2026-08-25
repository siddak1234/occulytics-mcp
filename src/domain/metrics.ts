/**
 * Deterministic portfolio/operator computations. Pure functions over the loaded
 * artifacts — no I/O, no MCP, fully unit-testable. Anything numeric an assistant
 * might otherwise "eyeball" across dozens of rows is computed here instead.
 */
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
  starRating: { mean: number | null; ratedCount: number; missingCount: number };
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
  return {
    facilityCount: facilities.length,
    states: [...new Set(facilities.map((f) => f.state))].sort(),
    starRating: {
      mean: rated.length ? round2(mean(rated.map((f) => f.overallRating!))) : null,
      ratedCount: rated.length,
      missingCount: facilities.length - rated.length,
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

// --- Star-rating trend ---------------------------------------------------------

export interface StarTrend {
  fromSnapshot: string;
  toSnapshot: string;
  method: string;
  panelSize: number;
  excludedCount: number;
  meanFrom: number | null;
  meanMid: number | null;
  meanTo: number | null;
  delta: number | null;
  direction: "improved" | "declined" | "flat" | null;
}

/**
 * Constant-panel trend: facilities currently attributed to the operator that have a
 * rating in BOTH endpoint snapshots. Membership is as-of today (CMS does not publish
 * historical chain membership), so ratings from before a facility joined/left the
 * chain are attributed to it — recorded in `method` for the caller to disclose.
 */
export function starTrend(
  facilities: Facility[],
  history: CmsHistoryFile,
  fromId = "2024-07",
  midId = "2025-07",
  toId = "2026-07",
): StarTrend {
  const panel = facilities.filter((f) => {
    const rec = history.ratings[f.ccn];
    return rec !== undefined && rec[fromId] !== undefined && rec[toId] !== undefined;
  });
  const vals = (id: string) =>
    panel.map((f) => history.ratings[f.ccn]![id]).filter((v): v is number => v !== undefined);
  const meanFrom = panel.length ? round2(mean(vals(fromId))) : null;
  const meanTo = panel.length ? round2(mean(vals(toId))) : null;
  const midVals = vals(midId);
  const delta = meanFrom !== null && meanTo !== null ? round2(meanTo - meanFrom) : null;
  return {
    fromSnapshot: fromId,
    toSnapshot: toId,
    method: `Constant panel: facilities in the operator's CMS chain today that have an overall rating in both ${fromId} and ${toId} snapshots. Chain membership is as-of the current file; historical membership is not published by CMS.`,
    panelSize: panel.length,
    excludedCount: facilities.length - panel.length,
    meanFrom,
    meanMid: midVals.length ? round2(mean(midVals)) : null,
    meanTo,
    delta,
    direction: delta === null ? null : delta > 0.05 ? "improved" : delta < -0.05 ? "declined" : "flat",
  };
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
