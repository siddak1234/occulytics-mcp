/**
 * Shared domain types. The Envelope is the contract every MCP tool returns:
 * deterministic data + an explicit completeness status + machine-recorded caveats
 * and provenance. Status vocabulary maps to the brief's "complete / uncertain /
 * unsupported" — "partial" is our "uncertain" (an answer exists but with material
 * gaps the caller must relay).
 */

export type Status = "complete" | "partial" | "unsupported";

export interface Provenance {
  source: string;
  asOf: string;
  detail?: string;
  url?: string;
}

export interface Envelope<T> {
  status: Status;
  data: T;
  caveats: string[];
  provenance: Provenance[];
  /** Self-reported payload cost, stamped by the server layer at response time.
   * An ESTIMATE (compact-JSON chars ÷ 4): the server never sees the client's
   * real tokenizer, so this is sizing guidance, not billing truth. */
  cost?: { chars: number; estTokens: number; basis: string };
}

// --- CMS processed artifacts ------------------------------------------------

export interface Facility {
  ccn: string;
  name: string;
  legalName: string;
  state: string;
  city: string;
  ownershipType: string;
  chainName: string | null;
  certifiedBeds: number | null;
  avgResidentsPerDay: number | null;
  avgResidentsFootnote: string | null;
  overallRating: number | null;
  overallRatingFootnote: string | null;
  totalNurseHprd: number | null;
}

export interface CmsFacilitiesFile {
  source: { dataset: string; datasetId: string; sourceFile: string; processingDate: string; url: string };
  facilities: Facility[];
}

/**
 * Per-snapshot metric tuple, kept as a compact array to bound artifact size:
 * [overallRating, totalNurseHprd, certifiedBeds, avgResidentsPerDay].
 * Index via the SERIES constants.
 */
export type SnapshotMetrics = [number | null, number | null, number | null, number | null];

export const SERIES = { RATING: 0, HPRD: 1, BEDS: 2, ADR: 3 } as const;

export interface CmsHistoryFile {
  snapshots: { id: string; sourceFile: string; url: string }[];
  /** CCN → snapshot id → metric tuple. */
  series: Record<string, Record<string, SnapshotMetrics>>;
}

export interface BenchmarksFile {
  source: { dataset: string; datasetId: string; processingDate: string; url: string };
  staffing: { metric: string; method: string; nationalMean: number; n: number; missing: number };
  overallRating: { method: string; nationalMean: number; distribution: Record<string, number>; n: number; missing: number };
  occupancy: { method: string; bedWeightedRate: number; n: number; missing: number };
}

// --- Curated Omega 10-K artifact ---------------------------------------------

export interface InvestmentRow {
  operator: string;
  beds: number;
  facilities: number;
  investment: number;
}

export interface OmegaFile {
  filings: Record<string, { form: string; fiscalYearEnd: string; filed: string; accession: string; url: string }>;
  portfolioSummary: {
    asOf: string;
    citation: string;
    operatingFacilities: number;
    thirdPartyOperators: number;
    locations: string;
    netInvestmentApprox: string;
    investmentByType: {
      unit: string;
      rows: {
        category: string;
        facilities: number | null;
        grossInvestment: number;
        pctOfInvestment: number;
        revenues: number;
        pctOfRevenues: number;
      }[];
      totalFacilities: number;
      totalGrossInvestment: number;
      totalRevenues: number;
    };
    facilityMix: { ownedOrLeased: Record<string, number>; mortgaged: Record<string, number> };
    geographicConcentration: { citation: string; top3: { location: string; pctOfRealEstate: number }[] };
  };
  operatorConcentrationCurrent: {
    asOf: string;
    citation: string;
    disclosureNote: string;
    operators: {
      operator: string;
      operatorShort: string;
      pctOfTotalInvestments: { value: number; qualifier: string };
      pctOfTotalRevenues: Record<string, number>;
      notes?: string;
    }[];
    largestByInvestment: string;
    largestByRevenue: string;
  };
  operatorInvestments: {
    asOf: string;
    citation: string;
    disclosureNote: string;
    unit: string;
    operatingLeaseFacilities: InvestmentRow[];
    operatingLeaseSubtotal: { beds: number; facilities: number; investment: number };
    assetsHeldForSale: { beds: number; facilities: number; investment: number };
    directFinancingLeases: { beds: number; facilities: number; investment: number };
    mortgages: InvestmentRow[];
    mortgageSubtotal: { beds: number; facilities: number; investment: number };
    total: { beds: number; facilities: number; investment: number };
  };
}

// --- Curated operator map -----------------------------------------------------

export type MatchMethod = "chain-exact" | "curated-alias" | "legal-name-pattern";
export type Confidence = "high" | "medium" | "low";

export interface CmsMatch {
  method: MatchMethod;
  confidence: Confidence;
  chainName?: string;
  legalNamePattern?: string;
  stateFilter?: string;
}

export interface OperatorMapEntry {
  id: string;
  canonicalName: string;
  aliases: string[];
  cmsMatch: CmsMatch | null;
  unmappableReason?: string;
  caveats: string[];
}

export interface OperatorMapFile {
  operators: OperatorMapEntry[];
}
