# Codebase walkthrough (presenter guide)

Structured tour for the live presentation: categories → files → sections, with one-line
"how it works" details. Every number here is verifiable in the repo (43 tests, 9 tools,
~1,900 lines of source TS). Suggested timings sum to ~20 min, leaving ~10 for demo + Q&A
inside the 30-minute slot. Pair with [DEMO.md](DEMO.md) (live prompts) — this file is the
*code* tour.

---

## A. Opening frame (2 min) — no files yet

1. **Problem**: healthcare-REIT asset managers want to ask portfolio questions through an
   AI tool; this repo is "the layer underneath" — an MCP server + ingestion over two
   public sources (Omega 10-K, CMS Provider Information).
2. **The one design goal everything serves**: the server must say an answer is
   *complete, uncertain, or unsupported — and why* — never a confident unsupported number.
3. **The claim to prove in the next 20 min**: honesty here is *computed structure*
   (statuses, caveats, provenance stamped by code paths), not disclaimer prose.

## B. The data-reality story (3 min) — why the design looks like this

Two verified source facts drive every decision (show `data_coverage` output or README):

| Fact | Consequence |
| --- | --- |
| Omega's last full per-operator table is the **FY2020** 10-K; FY2021–25 name only Maplewood (≥10% of investments) and CommuniCare (7.2%) | "Top five operators" has no complete current answer → two dated blocks, never blended, status `partial` |
| **Maplewood** (largest by investment) runs senior-living communities — not CMS-certified; **Healthcare Homes** is UK | CMS metrics for them are structurally impossible → `unsupported` with recorded reasons |

Also name the ambiguity found: largest by *investment* = Maplewood, largest by *revenue*
= CommuniCare (10.3%) — the tools expose both.

## C. Repo map (1 min)

```
data/curated → data/processed → src/domain → src/server     (one dependency direction)
scripts/ (ingestion + ops)   tests/ (4 suites)   docs/ (PLAN, DEMO, this file)
```

Say: three decoupled layers; only `store.ts` touches disk; only `tools.ts` knows MCP;
`metrics.ts` is pure functions. No database, no runtime network — 15k rows in memory.

## D. Data artifacts (3 min) — `data/`

### `data/curated/omega-10k.json` (hand-transcribed, per-fact citations)
- `filings` — both 10-Ks with accession numbers + EDGAR URLs (clickable provenance).
- `portfolioSummary` — FY2025 Item 1 table: $11.94B total investments, 1,111 facilities,
  facility mix (561 SNF / 339 ALF …), geo top-3 (UK 17.7%, TX 8.5%, IN 6.0%).
- `operatorConcentrationCurrent` — FY2025 Note 13: Maplewood + CommuniCare percentages,
  revenue trends, `largestByInvestment` / `largestByRevenue`.
- `operatorInvestments` — FY2020 Item 2 table: top-10 lease rows + mortgage rows
  (Ciena appears in both) + "Remaining Operators" + subtotals + total ($9,713,622K).
- **Say**: transcription, not parsing — and the checksum tests make a mistyped digit a
  build failure (category H).

### `data/curated/operator-map.json` (the honesty backbone)
- One entry per 10-K operator: `aliases`, `cmsMatch {method, confidence, chainName |
  legalNamePattern+stateFilter}`, `caveats`, or `cmsMatch: null` + `unmappableReason`.
- Methods in use: chain-exact (6), legal-name-pattern (HHC → 72 Indiana facilities),
  curated-alias (Agemo→Signature, LOW confidence), none (Maplewood, Healthcare Homes,
  Guardian — each with the reason).
- **Say**: the riskiest inference in the system is *data with confidence labels*, not
  code — low-confidence maps are excluded from pooled aggregates by default.

### `data/processed/` (generated, committed — offline demo)
- `cms-facilities.json` — 14,693 facilities × 13 fields (Jul 2026 file).
- `cms-history.json` — per CCN per snapshot (2024-07 / 2025-07 / 2026-07) a compact
  tuple `[rating, staffing HPRD, beds, avg residents]` → powers all trends.
- `benchmarks.json` — national means with method strings and n/missing counts
  (staffing 3.86 HPRD, rating 2.99, occupancy 80.5%).

## E. Ingestion (2 min) — `scripts/ingest.ts` (430 lines)

Walk top to bottom; each section prints a numbered stage at runtime:

| Section | How it works |
| --- | --- |
| `parseCsv` | Hand-rolled RFC-4180 parser (quoted fields, embedded commas) — 40 lines beats a dependency for one file shape |
| `COLUMN_ALIASES` + `Table` | Header aliasing: CMS renamed "Affiliated Entity *"→"Chain *" between Jul 2024 and Jul 2025 (verified against both archives); unknown columns **fail loudly** before anything is written |
| `download` / `resolveCurrentCsvUrl` | Current CSV URL resolved live from the PDC metastore API (it changes monthly); raw files cached in `data/raw/` (gitignored); <1MB downloads rejected as error pages |
| `extractProviderInfoCsv` | Pulls exactly one `NH_ProviderInfo*.csv` from each 38MB archive zip via fflate (pure JS) |
| Stage [2/4] | Builds the per-CCN metric tuples for the three snapshots |
| Stage [3/4] | Computes national benchmarks; aborts if >20% of staffing values missing |
| Stage [4/4] | Validates every curated mapping against the live file (chain must exist) |

**Say**: deterministic — fresh-cache and warm-cache runs produce byte-identical
artifacts (found and fixed in self-audit); validation failures never write partial output.

## F. Domain layer (4 min) — `src/domain/` (pure, no I/O, no MCP)

### `types.ts` (162)
- `Envelope<T> = {status, data, caveats, provenance, cost}` — the contract every tool
  returns; `status` maps to the brief's complete/uncertain/unsupported.
- `SERIES` constants index the history tuples; curated file shapes are fully typed.

### `store.ts` (134)
- `findDataDir()` walks up from the module → works from `src/` (tsx), `dist/`, any cwd
  (MCP clients launch servers from arbitrary directories).
- Loads the 5 JSONs once; builds indexes: `byChain`, `byCcn`, `operatorByChain`.
- `facilitiesForOperator(entry)` — applies the mapping's recorded method.
- `operatorForFacility(f)` — reverse lookup (chain, then legal-name patterns).
- `searchFacilities(q)` — exact CCN (with zero-pad for numeric input: `15009`→`015009`),
  else name substring.

### `resolve.ts` (56)
- `norm()` strips punctuation/suffixes (Inc, LLC…); match order: id → canonical name →
  alias → containment. Deliberately conservative: ambiguous input returns *candidates*,
  never a guess. **Say**: a wrong silent match is worse than a miss.

### `metrics.ts` (315) — all arithmetic lives here
- `fy2020Ranking` — merges lease+mortgage per operator (this is where Ciena's $321M +
  $670M = $991M → rank #1 emerges), computes % vs the $9.71B total; "Remaining
  Operators" kept as unattributed aggregate, never ranked.
- `aggregateFacilities` — mean stars + **per-star distribution**, staffing mean,
  occupancy; every block carries n + missing counts.
- `occupancyOf` — bed-weighted: Σ(avg residents)/Σ(certified beds).
- `staffingBelowBenchmark` — strictly-below count among reporting facilities.
- `panelTrend` + `starTrend`/`staffingTrend`/`occupancyTrend` — one shared
  constant-panel engine (facilities reporting the metric in both endpoint snapshots);
  a flat-band refuses to narrate noise as movement; the membership bias is recorded in
  the method string.
- **Say**: anything where an LLM would eyeball 100+ rows is computed here instead.

## G. Server layer (4 min) — `src/server/`

### `tools.ts` (749) — thin wiring: zod input → domain call → envelope
Top-of-file plumbing to show first:
- `respond()` — stamps `cost {chars, estTokens, basis}` on every envelope; text mirror
  is **compact** JSON (pretty-print whitespace measured ~26% of token cost).
- `resolveBlock()` + `omegaContextFor()` — every operator-taking tool resolves free text
  internally and embeds 10-K context (FY2020 rank/%, FY2025 disclosed %) so cross-source
  questions resolve in one call. Failed resolution = `unsupported` *answer* with
  candidates, never a protocol error.
- `SUPERSET_CAVEAT` — the one sentence that travels with every chain-derived metric.

Then the 9 tools, in the order registered:

| # | Tool | One-liner |
| --- | --- | --- |
| 1 | `portfolio_overview` | FY2025 totals/mix/geo + named concentrations, as filed |
| 2 | `operator_concentration` | Two dated blocks (FY2020 full ranking / FY2025 disclosed) — never blended; status always `partial` with the reason |
| 3 | `resolve_operator` | Name → mapping + confidence + context; the disambiguation tool |
| 4 | `operator_facilities` | Paged rows (default 25) + always-full-population summary |
| 5 | `operator_metrics` | 1–10 operators: stars+distribution, staffing-vs-national, occupancy, 3 trends; pooled block (deduped union) for multi-operator |
| 6 | `portfolio_occupancy` | Labeled proxy + trend + coverage accounting (who's in/out and why; 40.09% of FY2020 portfolio covered) |
| 7 | `find_facility` | CCN/name drill-down + per-snapshot history + reverse Omega affiliation |
| 8 | `national_benchmarks` | The reference values with methods |
| 9 | `data_coverage` | Sources, vintages, mappings, known gaps (mirrored as resource `coverage://data-sources`) |

### `index.ts` (53)
- `buildServer()` (imported by tests), resource registration, stdio transport,
  stderr-only logging (stdout is the protocol), `invokedDirectly` guard.

## H. Tests (2 min) — `tests/` (43 tests, offline, <1s)

| File | Tests | Proves |
| --- | --- | --- |
| `curated.test.ts` | 7 | Transcription checksums: every summable column reproduces the filings' own subtotals/totals; map↔10-K allocation is bidirectional |
| `metrics.test.ts` | 12 | Exact expected values on fixtures: ranking merge, occupancy weighting, strict-below counting, panel membership, distributions |
| `resolve.test.ts` | 6 | Alias/punctuation matching, ambiguity → candidates, unknown → no guess |
| `e2e.test.ts` | 18 | Real MCP client over in-memory transport against real data: one test per demo question **including the unsupported paths**, rephrased-question cases, cross-source round-trip (10-K names resolve in CMS tools), cost stamps |

**Say**: the e2e suite is the executable version of the demo script.

## I. Ops & infra (1 min)

- `package.json` — the whole toolchain in 8 scripts: `build / start / dev / ingest /
  test / smoke / cost / inspect`; 3 runtime deps (MCP SDK, zod, fflate), zero native.
- `scripts/stdio-smoke.mjs` — compiled server over real stdio from a foreign cwd.
- `scripts/cost-report.mjs` — per-question token estimates (~1–4k/question, ~11.6k
  session + ~3.7k schemas; chars÷4, labeled estimate).
- `.mcp.json` — Claude Code auto-connects in this repo after `npm run build`.
- `.github/workflows/ci.yml` — build + test + smoke on push, fully offline (green).
- `.gitignore` — raw downloads and the brief itself stay local.

## J. Docs (30 sec)

- `README.md` — the brief's named deliverable: key decisions & trade-offs (7, each with
  the trade-off stated), quickstart, tool table, efficiency numbers.
- `docs/PLAN.md` — build plan **with the independent audit trail** (§7: findings adopted
  before build — e.g. "never blend vintages" was an audit catch).
- `docs/DEMO.md` — the five prompts, expected calls, expected numbers, Q&A crib notes.

## K. Close the loop (30 sec)

End the code tour where you started: run one honest failure live —
`operator_metrics(["Maplewood"])` → `unsupported` + reason — and one cross-source hit —
`operator_metrics(["CommuniCare"])` → metrics + `omegaContext {rank 6, 7.2%, largest by
revenue}`. That's the design goal, demonstrated in two calls.

---

## Cheat sheet — numbers you may be asked for

| Fact | Value |
| --- | --- |
| Facilities in CMS file / distinct chains | 14,693 / 634 |
| Snapshots | 2024-07, 2025-07, 2026-07 (Jul 2026 file processing date 2026-07-01) |
| National benchmarks | 3.86 HPRD · 2.99 stars · 80.5% occupancy |
| FY2020 top-5 (total basis) | Ciena 10.2 / Consulate 9.67 / Maplewood 8.58 / Saber 5.8 / Agemo 5.35 (%) |
| FY2025 disclosed | Maplewood ≥10% inv (6.6% rev) · CommuniCare 7.2% inv (10.3% rev) |
| Mapped operator facilities | CommuniCare 120 · Saber 127 · Genesis 185 · Ciena 82 · HHC 72 · Agemo 68 · Nexion 53 · Consulate 11 |
| CommuniCare quality | 3.05★ avg; 2.26→3.04 improved (panel 117); staffing 3.31→3.45 HPRD |
| Pooled top-5 staffing | 88.0% below national mean (497/565 reporting; 567 facilities; incl. Consulate remnant: 88.2%/578) |
| Portfolio proxy occupancy | 83.5% now; 83.1→83.7% improved (panel 646); covers 40.09% of FY2020 portfolio |
| Tests / tools / deps | 43 / 9 (+1 resource) / 3 runtime |
| Token cost | ~1–4k per question; ~11.6k five-question session + ~3.7k schemas (estimates) |
