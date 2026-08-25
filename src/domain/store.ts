/**
 * Data store: loads the curated + processed JSON artifacts once and exposes typed
 * accessors and indexes. This is the only module that touches the filesystem;
 * everything in metrics.ts / resolve.ts is pure.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  BenchmarksFile,
  CmsFacilitiesFile,
  CmsHistoryFile,
  Facility,
  OmegaFile,
  OperatorMapEntry,
  OperatorMapFile,
} from "./types.js";

/**
 * Locate the repo's data/ directory by walking up from this module. Works from
 * both src/ (tsx) and dist/src/ (compiled) layouts, regardless of process cwd —
 * MCP clients launch servers from arbitrary working directories.
 */
function findDataDir(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    const candidate = join(dir, "data", "curated", "omega-10k.json");
    if (existsSync(candidate)) return join(dir, "data");
    dir = dirname(dir);
  }
  throw new Error("Could not locate the data/ directory. Run `npm run ingest` first and launch from within the repo.");
}

function loadJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf-8")) as T;
}

export class Store {
  readonly omega: OmegaFile;
  readonly operatorMap: OperatorMapEntry[];
  readonly cms: CmsFacilitiesFile;
  readonly history: CmsHistoryFile;
  readonly benchmarks: BenchmarksFile;

  private byChain = new Map<string, Facility[]>();
  private byCcn = new Map<string, Facility>();
  private operatorByChain = new Map<string, OperatorMapEntry>();

  constructor(dataDir: string = findDataDir()) {
    this.omega = loadJson<OmegaFile>(join(dataDir, "curated", "omega-10k.json"));
    this.operatorMap = loadJson<OperatorMapFile>(join(dataDir, "curated", "operator-map.json")).operators;
    const processed = join(dataDir, "processed");
    for (const f of ["cms-facilities.json", "cms-history.json", "benchmarks.json"]) {
      if (!existsSync(join(processed, f))) {
        throw new Error(`Missing ${f} — run \`npm run ingest\` to generate data/processed/.`);
      }
    }
    this.cms = loadJson<CmsFacilitiesFile>(join(processed, "cms-facilities.json"));
    this.history = loadJson<CmsHistoryFile>(join(processed, "cms-history.json"));
    this.benchmarks = loadJson<BenchmarksFile>(join(processed, "benchmarks.json"));

    for (const f of this.cms.facilities) {
      this.byCcn.set(f.ccn, f);
      if (!f.chainName) continue;
      let list = this.byChain.get(f.chainName);
      if (!list) this.byChain.set(f.chainName, (list = []));
      list.push(f);
    }
    for (const entry of this.operatorMap) {
      if (entry.cmsMatch?.chainName) this.operatorByChain.set(entry.cmsMatch.chainName, entry);
    }
  }

  /** CMS facilities for a mapped operator, per its recorded match method. Empty if unmappable. */
  facilitiesForOperator(entry: OperatorMapEntry): Facility[] {
    const match = entry.cmsMatch;
    if (!match) return [];
    if (match.chainName) return this.byChain.get(match.chainName) ?? [];
    if (match.legalNamePattern) {
      const pattern = match.legalNamePattern.toUpperCase();
      return this.cms.facilities.filter(
        (f) =>
          f.legalName.toUpperCase().includes(pattern) &&
          (!match.stateFilter || f.state === match.stateFilter),
      );
    }
    return [];
  }

  /**
   * Reverse lookup: which Omega operator (if any) does this facility belong to?
   * Chain-mapped operators match on chain name; pattern-mapped operators (HHC)
   * re-apply their recorded predicate. Affiliation, not proof of Omega ownership —
   * callers must carry that caveat.
   */
  operatorForFacility(f: Facility): OperatorMapEntry | null {
    if (f.chainName) {
      const byChain = this.operatorByChain.get(f.chainName);
      if (byChain) return byChain;
    }
    for (const entry of this.operatorMap) {
      const m = entry.cmsMatch;
      if (!m?.legalNamePattern) continue;
      if (
        f.legalName.toUpperCase().includes(m.legalNamePattern.toUpperCase()) &&
        (!m.stateFilter || f.state === m.stateFilter)
      ) {
        return entry;
      }
    }
    return null;
  }

  /** Facility lookup: exact CCN, else case-insensitive substring on provider name. */
  searchFacilities(query: string, state?: string): Facility[] {
    const q = query.trim();
    if (!q) return [];
    // CCNs are 6 chars and may lead with zeros; numeric client input strips them.
    const byCcn =
      this.byCcn.get(q) ?? (/^\d{1,5}$/.test(q) ? this.byCcn.get(q.padStart(6, "0")) : undefined);
    if (byCcn) return state && byCcn.state !== state ? [] : [byCcn];
    const needle = q.toUpperCase();
    return this.cms.facilities
      .filter((f) => f.name.toUpperCase().includes(needle) && (!state || f.state === state))
      .sort((a, b) => a.state.localeCompare(b.state) || a.name.localeCompare(b.name));
  }
}

let singleton: Store | null = null;

export function getStore(): Store {
  if (!singleton) singleton = new Store();
  return singleton;
}
