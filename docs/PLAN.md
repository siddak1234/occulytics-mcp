# Build Plan — Occulytics MCP Server

Status: **executed** (plan → independent audit → §7 amendments → build; all tests green).
Every claim about source data below was verified against the live sources on 2026-08-24
(see "Source-data reality"). Nothing in this plan is assumed.

---

## 1. What the brief requires (distilled)

- An MCP server an AI assistant can drive to answer five portfolio questions for a
  healthcare REIT (Omega Healthcare Investors) asset-management team, plus the ingestion
  behind it. Local only, no client build required.
- The server must be able to say an answer is **complete, uncertain, or unsupported — and
  why** — instead of emitting confident unsupported numbers.
- README must explain key decisions and trade-offs. ~4 hours of scope: narrow and working
  beats broad and half-working. Live 30-min demo with the server connected.

## 2. Source-data reality (verified 2026-08-24)

These findings drive the whole design.

### Omega 10-K (SEC EDGAR, CIK 0000888491)

| Fact | Verified detail |
| --- | --- |
| Latest 10-K | FY2025, filed 2026-02-09, `ohi-20251231x10k.htm` |
| Full operator table | **Discontinued after FY2020.** FY2020 10-K (filed 2021-02-22) Item 2 lists top-10 operators + "Remaining Operators" with beds / facility counts / gross investment $, split by operating leases vs mortgages. FY2019 and earlier list *every* operator. FY2021–FY2025 have **no** per-operator table. |
| FY2025 operator disclosure | Concentration note only: Maplewood ≈/> 10% of total investments (6.6%/5.2%/5.4% of revenue 2025/24/23); CommuniCare ≈ 7.2% of total investments. Nothing else operator-level. |
| FY2025 portfolio totals | 1,111 facilities including mortgages/JVs; total investments $11.94B; 561 SNF / 339 ALF / 19 ILF / 17 specialty (owned, held-for-investment: 936 facilities, $9.63B gross); geo concentration UK 17.7% / TX 8.5% / IN 6.0% |
| Facility-level portfolio list | **Does not exist in any 10-K.** Schedule III aggregates by state; Schedule IV groups mortgages by state. Omega's own facilities cannot be enumerated from the 10-K. |

Consequence: "top five operators by % of investment" is only fully answerable **as of
12/31/2020**, and the server must say so. The FY2025 10-K supports only "Maplewood is
largest (~10%), CommuniCare second among disclosed (7.2%)". Both vintages get ingested;
answers carry their vintage.

FY2020 top-10 (operating leases, gross investment $K): Consulate 939,082 / Maplewood
833,633 / Saber 563,229 / Agemo 519,749 / CommuniCare 417,701 / Genesis 351,196 / Nexion
326,388 / Ciena 321,231 / Healthcare Homes 310,607 / Health and Hospital Corp 304,698;
total portfolio $9,713,622K. Ciena also holds $670,015K of mortgage investment (46
facilities) — combined, Ciena is actually the largest FY2020 exposure ($991.2M). The
ranking logic must support "leases only" vs "leases + mortgages" and disclose which it used.

### CMS Nursing Home Provider Information (data.cms.gov PDC, dataset `4pq5-n9py`)

| Fact | Verified detail |
| --- | --- |
| Current file | `NH_ProviderInfo_Jul2026.csv`, 14,693 facilities, 99 columns. Refreshed monthly; download URL resolved at runtime from the metastore API (`/provider-data/api/1/metastore/schemas/dataset/items/4pq5-n9py`). |
| Operator join key | `Chain Name` / `Chain ID` / `Number of Facilities in Chain` columns. 634 distinct chains. |
| Metrics needed | `Overall Rating` (+footnote), `Reported Total Nurse Staffing Hours per Resident per Day`, `Number of Certified Beds`, `Average Number of Residents per Day` (+footnote), `Ownership Type`, `Legal Business Name`, `Provider Name`, `State`, `Processing Date`. |
| Historical snapshots | Monthly zips via `/provider-data/api/1/archive/aggregate/theme/nursing-homes/relative` → e.g. `nursing-homes_2024-07-31.zip` (38MB), `nursing-homes_2025-07-30.zip` (36MB). Contains the ProviderInfo CSV of that month. Needed for the 2-year star-rating trend. |

### The operator → CMS join (verified against the Jul 2026 file)

| Omega operator (10-K) | CMS chain | Facilities | Note |
| --- | --- | --- | --- |
| CommuniCare | `COMMUNICARE HEALTH` | 120 | clean match |
| Saber | `SABER HEALTHCARE GROUP` | 127 | clean match |
| Genesis | `GENESIS HEALTHCARE` | 185 | clean match |
| Nexion | `NEXION HEALTH` | 53 | clean match |
| Ciena | `CIENA HEALTHCARE/LAUREL HEALTH CARE` | 82 | clean match |
| Consulate | `CONSULATE HEALTH CARE/…/RAYDIANT…` | 11 | post-2021 restructuring (LaVie bankruptcy); FY2020 count was 80 |
| Maplewood | **none** | — | senior-living/ALF operator; ALFs are not CMS-certified nursing homes. CMS metrics **do not apply** to Omega's largest current operator. |
| Healthcare Homes | **none** | — | UK operator; CMS is US-only |
| Health and Hospital Corp | none (legal-name match: 77 rows contain "HEALTH AND HOSPITAL") | ~77 | county-owned Indiana network, no chain id — curated match, medium confidence |
| Agemo | none directly; `SIGNATURE HEALTHCARE` = 68 | 68? | Agemo is the post-restructuring holding of Signature — **low confidence**, flagged |

This table becomes a **curated, versioned mapping file** — the single most important
honesty artifact in the system. Every mapping entry carries `method`
(chain-exact / curated / legal-name-pattern / none), `confidence`, and `caveat`.

### What this means for the five questions

1. **Top 5 by % of investment + facilities each runs** → FY2020 ranking (complete, stale,
   flagged) + FY2025 named concentrations (current, partial); "actually runs" = CMS chain
   facility count today vs 10-K facility count at vintage. Both shown.
2. **Share of top operators' facilities below national staffing average** → deterministic:
   CMS staffing HPRD per facility vs national mean, aggregated per mapped operator.
   Unmappable operators explicitly excluded and named.
3. **Largest operator star average + 2-yr direction** → largest per FY2025 = Maplewood →
   **unsupported** (no CMS coverage), with reason; server offers largest *CMS-covered*
   operator (CommuniCare, 7.2%) computed from Jul 2024 vs Jul 2026 snapshots
   (constant-panel method).
4. **Portfolio occupancy** → 10-K has no occupancy and no facility list → cannot compute
   true portfolio occupancy. Server returns proxy: bed-weighted occupancy across mapped
   operator chains' US SNFs, with coverage stats (% of Omega investment represented) and
   the caveat that chain facilities ≠ Omega-owned facilities. National benchmark alongside.
5. **Exposure paragraph on largest operator** → the *model* writes the paragraph; the
   server supplies deterministic facts: Maplewood % investment + revenue %, facility count
   (10-K), CMS coverage gap, plus FY2025 notes (e.g., revenue trend). No prose generated
   server-side.

## 3. Architecture

Three decoupled layers, one direction of dependency (server → domain → data). Pure
TypeScript, no database, no native deps — the dataset is 15k rows; in-memory beats
operational complexity here.

```
occulytics-mcp/
├── data/
│   ├── curated/                 # hand-verified, source-cited facts (committed)
│   │   ├── omega-10k.json       # FY2020 operator table + FY2025 concentration facts, each with citation
│   │   └── operator-map.json    # operator → CMS chain mapping w/ method+confidence+caveats
│   ├── processed/               # generated by ingestion (committed, small)
│   │   ├── cms-facilities.json  # Jul 2026 per-facility slice (10 fields × 14.7k)
│   │   ├── cms-history.json     # CCN → overall rating per snapshot (2024-07, 2025-07, 2026-07)
│   │   └── benchmarks.json      # national averages + method + n
│   └── raw/                     # downloads cache (gitignored)
├── scripts/
│   └── ingest.ts                # CLI: download CMS current + archives → processed/*.json (idempotent, validating)
├── src/
│   ├── domain/                  # pure, deterministic, unit-tested; no I/O, no MCP
│   │   ├── types.ts             # Answer envelope, Operator, Facility, Provenance
│   │   ├── store.ts             # loads data/*.json once, typed accessors
│   │   ├── resolve.ts           # operator name resolution + mapping lookup
│   │   └── metrics.ts           # concentration ranking, occupancy, staffing share, star trend
│   └── server/
│       ├── index.ts             # entry: stdio transport, registers tools/resources
│       └── tools.ts             # MCP tool defs (zod schemas) → domain calls → envelope
├── tests/
│   ├── metrics.test.ts          # unit: fixtures → exact expected numbers
│   ├── resolve.test.ts          # unit: matching behavior incl. misses
│   └── e2e.test.ts              # in-memory MCP client ↔ server over real data; asserts the 5 questions' tool paths
├── docs/ (PLAN.md, DEMO.md)
└── README.md                    # decisions & trade-offs (the deliverable the brief names)
```

Stack: Node ≥ 20, TypeScript strict, `@modelcontextprotocol/sdk`, `zod`, `fflate` (zip
extraction, pure JS), `vitest`, `tsx`. Nothing else.

### The answer envelope (core design)

Every tool returns `structuredContent` shaped as:

```ts
{
  status: "complete" | "partial" | "unsupported",
  data: …,                     // deterministic numbers/records, never prose
  caveats: string[],           // why partial/unsupported; staleness; method notes
  provenance: [{ source, asOf, detail, url }]
}
```

plus a compact human-readable text rendering. The status/caveats are **computed, not
hardcoded prose**: e.g. resolving an unmapped operator yields `unsupported` with the
mapping entry's recorded reason; FY2020-vintage rankings always attach the staleness
caveat with both dates.

### Tool surface (7 tools — granularity rationale)

Deterministic aggregation lives server-side (occupancy math, benchmark comparisons,
trend deltas — anything where an LLM doing arithmetic over 100+ rows would be a
correctness risk). Narrative synthesis (Q5's paragraph) stays with the model. Tools are
question-shaped but composable, not one-tool-per-demo-question:

| Tool | Purpose | Backing |
| --- | --- | --- |
| `portfolio_overview` | Totals, property mix, geo + named operator concentration | FY2025 10-K |
| `operator_concentration` | Ranked operators by % of investment (`basis`: leases / total; `top_n`) — merges FY2020 table + FY2025 updates, vintages explicit | both 10-Ks |
| `resolve_operator` | Fuzzy name → canonical operator + CMS chain + confidence + caveat | curated map |
| `operator_facilities` | Facility list for an operator (state filter), each with rating/staffing/beds/occupancy | CMS current |
| `operator_metrics` | Aggregates for one operator: avg star (+ 2-yr trend, constant panel), % below national staffing, occupancy, n + exclusions | CMS current + history |
| `portfolio_occupancy` | Proxy occupancy across all mapped operators, bed-weighted, coverage % of investment stated | CMS + map |
| `national_benchmarks` | National staffing mean, star distribution, occupancy | CMS current |

MCP resource `coverage://data-sources` (also mirrored in `data_coverage` text of
`portfolio_overview` caveats): vintages, refresh dates, mapping table, known gaps — so
the assistant can ground "can I trust this" questions.

### Ingestion decisions

- **CMS**: `scripts/ingest.ts` resolves the current CSV URL from the metastore API,
  downloads it + the two archive zips, extracts only the ProviderInfo CSV from each,
  projects the needed columns, validates (row count > 14k, required columns present,
  ratings ∈ 1–5, sane null rates), writes processed JSON. Idempotent; caches raw
  downloads in `data/raw/`. Archive column-name drift (older files may use
  "Affiliated Entity Name" vs "Chain Name") handled by header aliasing — only CCN +
  Overall Rating are needed from history anyway.
- **Omega**: the needed facts are two tables and one note across two filings with
  different HTML formats. A generic 10-K parser is over-engineering at this scope and its
  failure mode (silently wrong extraction) is the exact thing the brief warns about.
  Decision: **hand-transcribed curated JSON with per-fact citations** (filing, accession,
  section), validated by a checksum test (operator rows must sum to the disclosed total
  investment). Trade-off documented in README: repeatable-by-inspection over
  repeatable-by-code for 12 rows of SEC data; the CMS side (15k rows × 3 vintages) is
  fully automated.
- Processed artifacts are **committed** (~2–3MB total) so `npm install && npm run build
  && npm start` works with zero network. `npm run ingest` refreshes them from sources.

### Testing strategy (proves the plan against real code/data)

1. Unit tests on `metrics.ts`/`resolve.ts` with tiny fixtures — exact expected values.
2. Validation built into ingestion (fails loudly, never writes bad artifacts).
3. E2E: `tests/e2e.test.ts` connects an SDK client to the server over
   `InMemoryTransport` against the real committed data and asserts, per demo question:
   right tool path, right status, sane values (e.g. Maplewood → `unsupported` with
   reason; CommuniCare avg rating ∈ [1,5] with panel n > 50; top-5 names match FY2020
   table).
4. Manual: `npm run inspect` (MCP Inspector UI) + `claude mcp add` for the live demo.

### Demo/run story (README "Quickstart")

```bash
npm install && npm run build && npm test   # everything green offline
npm run inspect                            # MCP Inspector UI in browser
claude mcp add occulytics -- node <repo>/dist/server/index.js   # or Claude Desktop config
```

`docs/DEMO.md`: the five questions as prompts + what the assistant should do/say for each.

## 4. Explicit non-goals (scope control, stated in README)

- No facility-level Omega ownership reconstruction (CMS ownership file cross-walk) —
  noted as the natural next step; the honest proxy + coverage stats is the 4-hour answer.
- No HTTP transport/hosting, no auth (brief: local only).
- No LLM calls inside the server — it is fully deterministic.
- No general 10-K parser (see ingestion decision).

## 5. Build order

1. Scaffold: package.json, tsconfig, vitest config, deps. README skeleton update.
2. Curated data: `omega-10k.json`, `operator-map.json` (from the verified research above).
3. `scripts/ingest.ts` → run it → committed processed artifacts. Validate numbers.
4. `src/domain/` + unit tests (green).
5. `src/server/` tools + resource; e2e test (green).
6. Inspector smoke-run; Claude Code connection check.
7. README final (decisions & trade-offs), DEMO.md; final full check from clean state.

Each step ends with the repo in a working state; docs updated alongside.

## 6. Audit checklist for this plan (see §7 after audit)

- Does every one of the 5 questions have a fully-traced answer path with honest failure
  modes? ✔ (§2)
- Is anything assumed but unverified? Archive CSV internal filename pattern + older
  header names — **verified during planning**: `NH_ProviderInfo_Jul2024.csv` uses
  `Affiliated Entity Name`/`Affiliated Entity ID` (and the same CCN column name as today);
  Jul 2025 already uses `Chain Name`. Header aliasing confirmed necessary and sufficient.
- Single-source-of-truth risk: FY2020 numbers transcribed by hand → mitigated by
  checksum test vs disclosed totals.
- Cost/perf: all-local JSON, no rate-limited runtime calls — inspector demo cannot be
  broken by network.

## 7. Audit outcome (independent review, adopted amendments)

An independent audit of this plan produced 2 critical and 8 important findings; all
were adopted. The design deltas:

1. **No cross-vintage merged ranking** (critical). `operator_concentration` returns two
   separately-labeled blocks — `fy2020Ranking` (complete, stale) and `fy2025Disclosed`
   (current, partial: Maplewood + CommuniCare with revenue trends) — never one blended
   list. The FY2020 ranking is one row per operator with the full decomposition
   (lease $ / mortgage $ / total $, facilities, beds, computed % of total portfolio),
   ranked by **total** investment — faithful to how Omega's own concentration note
   frames "% of total investments". Notable consequence, surfaced not hidden: with
   mortgages included, **Ciena** ($991.2M) — not Consulate — was Omega's largest FY2020
   exposure, and CommuniCare ranks 6th, not 5th.
2. **"Largest operator" default fixed** (critical): latest vintage governs — by
   investment = Maplewood (≥10%, FY2025), by revenue = CommuniCare (10.3%, FY2025).
   Both stated in `data`, never only in caveats.
3. **Bounded outputs**: `operator_facilities` gets `limit` (default 25, max 100),
   `offset`, `state` filter, and always returns a summary block + `totalCount`.
4. **Free-text operator input everywhere**: every operator-taking tool resolves names
   internally and embeds the resolution (canonical name, method, confidence) in its
   envelope; `resolve_operator` remains for exploration/disambiguation.
5. **Confidence gating**: pooled aggregates (portfolio occupancy) exclude
   `confidence: low` mappings by default, name the exclusions, and accept
   `includeLowConfidence`. `operator_metrics` accepts 1..10 operators and returns
   per-operator blocks plus a server-computed `pooled` block (no LLM arithmetic).
6. **Methodology made explicit in outputs**: star-trend constant panel defined as
   "facilities in the chain as of Jul 2026 with ratings in both snapshots" with n and
   exclusion counts; staffing benchmark = *Reported* Total Nurse Staffing HPRD,
   facility-mean, nulls excluded and counted (rationale in README); occupancy formula
   `avg residents/day ÷ certified beds` with the certified≠available caveat.
7. **Stronger curated-data validation**: checksum every summable column (investment,
   facilities, beds) per section and in total, for both vintages; all percentages
   derived at runtime, never transcribed.
8. **Scope cut-line** (if time pressure hits, drop in order): standalone
   `national_benchmarks` tool → 2025-07 midpoint snapshot → e2e breadth. Core that
   cannot be cut: envelope, curated data, `operator_concentration`, `operator_metrics`,
   `resolve_operator`.
9. **Client-compat hardening**: per-tool `outputSchema` + `readOnlyHint`; the coverage
   resource is also exposed as a `data_coverage` tool (8 tools total) since some
   clients ignore MCP resources; DEMO.md gets a pre-demo checklist and prompts that
   pin the model to the tools.
