/**
 * Checksum tests for the hand-transcribed Omega 10-K data.
 *
 * The curated JSON is transcription, so the guard is arithmetic: every summable
 * column (investment $, facilities, beds) must reproduce the subtotals and totals
 * disclosed in the filings themselves. A transposed or mistyped digit breaks a sum.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { OmegaFile, OperatorMapFile } from "../src/domain/types.js";

const root = join(__dirname, "..");
const omega = JSON.parse(
  readFileSync(join(root, "data", "curated", "omega-10k.json"), "utf-8"),
) as OmegaFile;
const map = JSON.parse(
  readFileSync(join(root, "data", "curated", "operator-map.json"), "utf-8"),
) as OperatorMapFile;

type Key = "beds" | "facilities" | "investment";
const KEYS: Key[] = ["beds", "facilities", "investment"];
const sum = (rows: { [k in Key]: number }[], key: Key) => rows.reduce((a, r) => a + r[key], 0);

describe("FY2020 operator investment table (Item 2)", () => {
  const inv = omega.operatorInvestments;

  it("operating-lease rows reproduce the disclosed subtotal in every column", () => {
    for (const key of KEYS) {
      expect(sum(inv.operatingLeaseFacilities, key), key).toBe(inv.operatingLeaseSubtotal[key]);
    }
  });

  it("mortgage rows reproduce the disclosed subtotal in every column", () => {
    for (const key of KEYS) {
      expect(sum(inv.mortgages, key), key).toBe(inv.mortgageSubtotal[key]);
    }
  });

  it("sections reproduce the disclosed portfolio total in every column", () => {
    for (const key of KEYS) {
      const total =
        inv.operatingLeaseSubtotal[key] +
        inv.assetsHeldForSale[key] +
        inv.directFinancingLeases[key] +
        inv.mortgageSubtotal[key];
      expect(total, key).toBe(inv.total[key]);
    }
  });
});

describe("FY2025 portfolio summary table (Item 1)", () => {
  const t = omega.portfolioSummary.investmentByType;

  it("rows reproduce disclosed totals for investment, revenues and facilities", () => {
    expect(t.rows.reduce((a, r) => a + r.grossInvestment, 0)).toBe(t.totalGrossInvestment);
    expect(t.rows.reduce((a, r) => a + r.revenues, 0)).toBe(t.totalRevenues);
    expect(t.rows.reduce((a, r) => a + (r.facilities ?? 0), 0)).toBe(t.totalFacilities);
  });

  it("facility mix matches the disclosed operating-facility count", () => {
    const owned = Object.values(omega.portfolioSummary.facilityMix.ownedOrLeased).reduce((a, b) => a + b, 0);
    const mortgaged = Object.values(omega.portfolioSummary.facilityMix.mortgaged).reduce((a, b) => a + b, 0);
    // 936 owned/leased + 91 mortgaged = 1,027 operating facilities (Note 13)
    expect(owned + mortgaged).toBe(omega.portfolioSummary.operatingFacilities);
  });
});

describe("curated operator map integrity", () => {
  it("ids are unique and every entry is either mapped or carries an unmappable reason", () => {
    const ids = map.operators.map((o) => o.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const op of map.operators) {
      if (op.cmsMatch) {
        expect(
          Boolean(op.cmsMatch.chainName) !== Boolean(op.cmsMatch.legalNamePattern),
          `${op.id}: exactly one of chainName / legalNamePattern`,
        ).toBe(true);
        expect(["high", "medium", "low"]).toContain(op.cmsMatch.confidence);
      } else {
        expect(op.unmappableReason, `${op.id} needs unmappableReason`).toBeTruthy();
      }
    }
  });

  it("every named FY2020 operator (and both FY2025 operators) has a map entry", () => {
    const names = new Set(map.operators.map((o) => o.canonicalName));
    const namedRows = [
      ...omega.operatorInvestments.operatingLeaseFacilities,
      ...omega.operatorInvestments.mortgages,
    ].filter((r) => r.operator !== "Remaining Operators");
    for (const row of namedRows) expect(names, row.operator).toContain(row.operator);
    for (const op of omega.operatorConcentrationCurrent.operators) {
      expect(names, op.operator).toContain(op.operator);
    }
  });
});
