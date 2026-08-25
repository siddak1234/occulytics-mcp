/**
 * Ingestion pipeline: CMS Nursing Home Provider Information → data/processed/*.json
 *
 * Downloads (with a local cache in data/raw/):
 *   1. The current Provider Information CSV, resolved live from the CMS Provider Data
 *      Catalog metastore API (the file URL changes every monthly refresh).
 *   2. Two archived monthly snapshots (Jul 2024, Jul 2025) used for the two-year
 *      star-rating trend.
 *
 * Produces:
 *   data/processed/cms-facilities.json  — per-facility slice of the current file
 *   data/processed/cms-history.json     — CCN → overall rating per snapshot
 *   data/processed/benchmarks.json      — national averages + methodology
 *
 * All outputs are committed to the repo so the MCP server runs fully offline.
 * Every step validates before writing; a failed validation aborts with no partial output.
 *
 * The Omega 10-K facts are NOT produced here — they are hand-transcribed with citations
 * in data/curated/omega-10k.json (see README "Key decisions" for the trade-off) and
 * checksummed by tests/curated.test.ts.
 */
import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RAW = join(ROOT, "data", "raw");
const OUT = join(ROOT, "data", "processed");
const CURATED = join(ROOT, "data", "curated");

const DATASET_ID = "4pq5-n9py"; // CMS PDC "Provider Information" (nursing homes)
const METASTORE_URL = `https://data.cms.gov/provider-data/api/1/metastore/schemas/dataset/items/${DATASET_ID}?show-reference-ids=false`;

/** Archived monthly snapshots (theme zips). Verified live 2026-08-24. */
const SNAPSHOTS = [
  {
    id: "2024-07",
    url: "https://data.cms.gov/provider-data/sites/default/files/dataset-archives/theme/nursing-homes/nursing-homes_2024-07-31.zip",
    cacheFile: "nursing-homes_2024-07-31.zip",
  },
  {
    id: "2025-07",
    url: "https://data.cms.gov/provider-data/sites/default/files/dataset-archives/theme/nursing-homes/nursing-homes_2025-07-30.zip",
    cacheFile: "nursing-homes_2025-07-30.zip",
  },
] as const;

const CURRENT_SNAPSHOT_ID = "2026-07";
const CURRENT_CACHE_FILE = "NH_ProviderInfo_Jul2026.csv";
/** Stable landing page recorded as provenance for the current file. The resolved
 * distribution URL is versioned and changes every monthly refresh, so recording it
 * would make artifacts differ between cached and fresh ingest runs. */
const DATASET_PAGE_URL = `https://data.cms.gov/provider-data/dataset/${DATASET_ID}`;

// ---------------------------------------------------------------------------
// Small RFC-4180 CSV parser (handles quoted fields, embedded commas/newlines).
// 15k rows × 99 columns — a dependency is not warranted.
// ---------------------------------------------------------------------------
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  // Strip BOM
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else {
      field += c;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    if (row.length > 1 || row[0] !== "") rows.push(row);
  }
  return rows;
}

/**
 * Column accessor with aliasing: CMS renamed "Affiliated Entity *" → "Chain *"
 * between the Jul 2024 and Jul 2025 files (verified against both archives).
 */
const COLUMN_ALIASES: Record<string, string[]> = {
  ccn: ["CMS Certification Number (CCN)", "Federal Provider Number"],
  name: ["Provider Name"],
  legalName: ["Legal Business Name"],
  state: ["State"],
  city: ["City/Town", "Provider City"],
  ownershipType: ["Ownership Type"],
  chainName: ["Chain Name", "Affiliated Entity Name"],
  certifiedBeds: ["Number of Certified Beds"],
  avgResidentsPerDay: ["Average Number of Residents per Day"],
  avgResidentsFootnote: ["Average Number of Residents per Day Footnote"],
  overallRating: ["Overall Rating"],
  overallRatingFootnote: ["Overall Rating Footnote"],
  totalNurseHprd: ["Reported Total Nurse Staffing Hours per Resident per Day"],
  processingDate: ["Processing Date"],
};

class Table {
  private idx = new Map<string, number>();
  constructor(
    private header: string[],
    public rows: string[][],
  ) {
    header.forEach((h, i) => this.idx.set(h.trim(), i));
  }
  col(key: keyof typeof COLUMN_ALIASES): number {
    for (const alias of COLUMN_ALIASES[key]!) {
      const i = this.idx.get(alias);
      if (i !== undefined) return i;
    }
    throw new Error(
      `Column not found for '${key}' (tried: ${COLUMN_ALIASES[key]!.join(", ")})`,
    );
  }
  get(row: string[], key: keyof typeof COLUMN_ALIASES): string {
    return (row[this.col(key)] ?? "").trim();
  }
}

function num(s: string): number | null {
  if (s === "" || s === ".") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

async function download(url: string, dest: string, label: string): Promise<void> {
  if (existsSync(dest) && !process.argv.includes("--force")) {
    console.log(`  cached: ${label}`);
    return;
  }
  console.log(`  downloading: ${label} ...`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed (${res.status}): ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 1_000_000) {
    throw new Error(
      `Downloaded file suspiciously small (${buf.length} bytes) — likely an error page: ${url}`,
    );
  }
  writeFileSync(dest, buf);
  console.log(`  saved ${(buf.length / 1e6).toFixed(1)} MB → ${dest}`);
}

/** Resolve the current Provider Information CSV URL from the PDC metastore. */
async function resolveCurrentCsvUrl(): Promise<{ url: string; released: string }> {
  const res = await fetch(METASTORE_URL);
  if (!res.ok) throw new Error(`Metastore query failed (${res.status})`);
  const meta = (await res.json()) as {
    released?: string;
    modified?: string;
    distribution?: { data?: { downloadURL?: string } }[];
  };
  const url = meta.distribution?.[0]?.data?.downloadURL;
  if (!url) throw new Error("Metastore response had no distribution downloadURL");
  return { url, released: meta.released ?? meta.modified ?? "unknown" };
}

function extractProviderInfoCsv(zipPath: string): { name: string; text: string } {
  const files = unzipSync(new Uint8Array(readFileSync(zipPath)), {
    filter: (f) => /NH_ProviderInfo.*\.csv$/i.test(f.name),
  });
  const names = Object.keys(files);
  if (names.length !== 1) {
    throw new Error(
      `Expected exactly one NH_ProviderInfo CSV in ${zipPath}, found: ${names.join(", ") || "none"}`,
    );
  }
  const name = names[0]!;
  return { name, text: Buffer.from(files[name]!).toString("utf-8") };
}

function loadTable(csvText: string, label: string): Table {
  const rows = parseCsv(csvText);
  if (rows.length < 14_000) {
    throw new Error(`${label}: only ${rows.length} rows — expected > 14,000. Aborting.`);
  }
  const table = new Table(rows[0]!, rows.slice(1));
  // Force-resolve all columns now so a schema change fails loudly here.
  for (const key of Object.keys(COLUMN_ALIASES) as (keyof typeof COLUMN_ALIASES)[]) {
    table.col(key);
  }
  return table;
}

// ---------------------------------------------------------------------------

interface FacilityOut {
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

function projectFacilities(t: Table): { facilities: FacilityOut[]; processingDate: string } {
  const facilities: FacilityOut[] = [];
  let processingDate = "";
  for (const row of t.rows) {
    const rating = num(t.get(row, "overallRating"));
    if (rating !== null && (rating < 1 || rating > 5 || !Number.isInteger(rating))) {
      throw new Error(`Invalid overall rating '${rating}' for CCN ${t.get(row, "ccn")}`);
    }
    processingDate = t.get(row, "processingDate") || processingDate;
    facilities.push({
      ccn: t.get(row, "ccn"),
      name: t.get(row, "name"),
      legalName: t.get(row, "legalName"),
      state: t.get(row, "state"),
      city: t.get(row, "city"),
      ownershipType: t.get(row, "ownershipType"),
      chainName: t.get(row, "chainName") || null,
      certifiedBeds: num(t.get(row, "certifiedBeds")),
      avgResidentsPerDay: num(t.get(row, "avgResidentsPerDay")),
      avgResidentsFootnote: t.get(row, "avgResidentsFootnote") || null,
      overallRating: rating,
      overallRatingFootnote: t.get(row, "overallRatingFootnote") || null,
      totalNurseHprd: num(t.get(row, "totalNurseHprd")),
    });
  }
  return { facilities, processingDate };
}

function mean(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

async function main() {
  mkdirSync(RAW, { recursive: true });
  mkdirSync(OUT, { recursive: true });

  console.log("[1/4] Current Provider Information file");
  const currentPath = join(RAW, CURRENT_CACHE_FILE);
  if (!existsSync(currentPath) || process.argv.includes("--force")) {
    const { url } = await resolveCurrentCsvUrl();
    await download(url, currentPath, "NH Provider Information (current)");
  } else {
    console.log("  cached: NH Provider Information (current)");
  }
  const current = loadTable(readFileSync(currentPath, "utf-8"), "current file");
  const { facilities, processingDate } = projectFacilities(current);
  console.log(`  ${facilities.length} facilities, processing date ${processingDate}`);

  console.log("[2/4] Archived snapshots for rating/staffing/occupancy trends");
  // Per CCN and snapshot: [overallRating, totalNurseHprd, certifiedBeds, avgResidentsPerDay]
  // — the compact tuple consumed via the SERIES constants in src/domain/types.ts.
  type Tuple = [number | null, number | null, number | null, number | null];
  const historySnapshots: { id: string; sourceFile: string; url: string }[] = [];
  const series = new Map<string, Record<string, Tuple>>();
  const record = (ccn: string, snapId: string, tuple: Tuple): boolean => {
    if (tuple.every((v) => v === null)) return false;
    let rec = series.get(ccn);
    if (!rec) series.set(ccn, (rec = {}));
    rec[snapId] = tuple;
    return true;
  };
  for (const snap of SNAPSHOTS) {
    const zipPath = join(RAW, snap.cacheFile);
    await download(snap.url, zipPath, snap.cacheFile);
    const { name, text } = extractProviderInfoCsv(zipPath);
    const t = loadTable(text, name);
    let n = 0;
    for (const row of t.rows) {
      const kept = record(t.get(row, "ccn"), snap.id, [
        num(t.get(row, "overallRating")),
        num(t.get(row, "totalNurseHprd")),
        num(t.get(row, "certifiedBeds")),
        num(t.get(row, "avgResidentsPerDay")),
      ]);
      if (kept) n++;
    }
    historySnapshots.push({ id: snap.id, sourceFile: name, url: snap.url });
    console.log(`  ${snap.id}: ${n} facilities with metrics (${name})`);
  }
  // Fold the current file in as the newest snapshot.
  let nCurrent = 0;
  for (const f of facilities) {
    const kept = record(f.ccn, CURRENT_SNAPSHOT_ID, [
      f.overallRating,
      f.totalNurseHprd,
      f.certifiedBeds,
      f.avgResidentsPerDay,
    ]);
    if (kept) nCurrent++;
  }
  historySnapshots.push({
    id: CURRENT_SNAPSHOT_ID,
    sourceFile: CURRENT_CACHE_FILE,
    url: DATASET_PAGE_URL,
  });
  console.log(`  ${CURRENT_SNAPSHOT_ID}: ${nCurrent} facilities with metrics (current file)`);

  console.log("[3/4] National benchmarks");
  const staffed = facilities.filter((f) => f.totalNurseHprd !== null);
  const rated = facilities.filter((f) => f.overallRating !== null);
  const occ = facilities.filter(
    (f) => f.certifiedBeds !== null && f.certifiedBeds > 0 && f.avgResidentsPerDay !== null,
  );
  if (staffed.length / facilities.length < 0.8) {
    throw new Error("More than 20% of facilities missing staffing HPRD — data looks wrong.");
  }
  const distribution: Record<string, number> = {};
  for (const f of rated) distribution[String(f.overallRating)] = (distribution[String(f.overallRating)] ?? 0) + 1;
  const benchmarks = {
    source: {
      dataset: "CMS Nursing Home Provider Information",
      datasetId: DATASET_ID,
      processingDate,
      url: DATASET_PAGE_URL,
    },
    staffing: {
      metric: "Reported Total Nurse Staffing Hours per Resident per Day",
      method:
        "Unweighted mean across all facilities reporting the metric (facility-level, as CMS Care Compare presents it). Case-mix-adjusted HPRD exists but the reported figure answers the question as asked, without acuity adjustment.",
      nationalMean: Number(mean(staffed.map((f) => f.totalNurseHprd!)).toFixed(4)),
      n: staffed.length,
      missing: facilities.length - staffed.length,
    },
    overallRating: {
      method: "Mean of the CMS Overall (five-star) Rating across rated facilities.",
      nationalMean: Number(mean(rated.map((f) => f.overallRating!)).toFixed(4)),
      distribution,
      n: rated.length,
      missing: facilities.length - rated.length,
    },
    occupancy: {
      method:
        "Bed-weighted: sum(Average Number of Residents per Day) / sum(Number of Certified Beds) across facilities reporting both. Certified beds may exceed beds actually in service, so this can understate operational occupancy.",
      bedWeightedRate: Number(
        (
          occ.reduce((a, f) => a + f.avgResidentsPerDay!, 0) /
          occ.reduce((a, f) => a + f.certifiedBeds!, 0)
        ).toFixed(4),
      ),
      n: occ.length,
      missing: facilities.length - occ.length,
    },
  };
  console.log(
    `  staffing mean ${benchmarks.staffing.nationalMean} (n=${benchmarks.staffing.n}), ` +
      `rating mean ${benchmarks.overallRating.nationalMean}, ` +
      `occupancy ${(benchmarks.occupancy.bedWeightedRate * 100).toFixed(1)}%`,
  );

  console.log("[4/4] Validating curated operator map against current chains");
  const map = JSON.parse(readFileSync(join(CURATED, "operator-map.json"), "utf-8")) as {
    operators: {
      id: string;
      cmsMatch: { method: string; chainName?: string; legalNamePattern?: string; stateFilter?: string } | null;
    }[];
  };
  const chainCounts = new Map<string, number>();
  for (const f of facilities) {
    if (f.chainName) chainCounts.set(f.chainName, (chainCounts.get(f.chainName) ?? 0) + 1);
  }
  for (const op of map.operators) {
    if (!op.cmsMatch) continue;
    if (op.cmsMatch.chainName) {
      const count = chainCounts.get(op.cmsMatch.chainName);
      if (!count) throw new Error(`Operator '${op.id}': chain '${op.cmsMatch.chainName}' not found in current CMS file`);
      console.log(`  ${op.id} → chain '${op.cmsMatch.chainName}' (${count} facilities)`);
    } else if (op.cmsMatch.legalNamePattern) {
      const count = facilities.filter(
        (f) =>
          f.legalName.toUpperCase().includes(op.cmsMatch!.legalNamePattern!) &&
          (!op.cmsMatch!.stateFilter || f.state === op.cmsMatch!.stateFilter),
      ).length;
      if (!count) throw new Error(`Operator '${op.id}': legal-name pattern matched nothing`);
      console.log(`  ${op.id} → legal-name pattern (${count} facilities in ${op.cmsMatch.stateFilter ?? "all states"})`);
    }
  }

  writeFileSync(
    join(OUT, "cms-facilities.json"),
    JSON.stringify({
      source: {
        dataset: "CMS Nursing Home Provider Information",
        datasetId: DATASET_ID,
        sourceFile: CURRENT_CACHE_FILE,
        processingDate,
        url: DATASET_PAGE_URL,
      },
      facilities,
    }),
  );
  writeFileSync(
    join(OUT, "cms-history.json"),
    JSON.stringify({ snapshots: historySnapshots, series: Object.fromEntries(series) }),
  );
  writeFileSync(join(OUT, "benchmarks.json"), JSON.stringify(benchmarks, null, 2));
  console.log(`Done. Wrote 3 artifacts to ${OUT}`);
}

main().catch((err) => {
  console.error("\nINGESTION FAILED — no partial artifacts were written where validation failed.");
  console.error(err);
  process.exit(1);
});
