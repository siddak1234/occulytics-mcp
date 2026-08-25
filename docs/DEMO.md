# Demo script (30-minute live presentation)

## Pre-demo checklist (do this before joining the call)

```bash
npm install && npm run build && npm test   # all 43 green
npm run smoke                              # compiled server over real stdio: "SMOKE OK"
npm run inspect                            # pre-launch the Inspector (npx may touch the network once)
```

- Connect the client you'll demo with (Claude Code picks up `.mcp.json` in this repo
  automatically after `npm run build`; Claude Desktop config is in the README).
- Do one dry run of all five questions.
- Numbers below were captured against the committed artifacts (CMS processing date
  2026-07-01). If you re-ingest, headline values will drift slightly — the *shape* of
  every answer will not.

## Suggested prompts and expected behavior

Phrase prompts to pin the model to the server ("using the occulytics tools…") — the
model knows Omega from pretraining and may otherwise freelance stale facts.

### Q1 — "Using the occulytics tools: who are our top five operators by percentage of investment, and how many facilities does each actually run?"

Expected calls: `operator_concentration` (topN 5), then `operator_facilities` or
`operator_metrics` for live counts.

Expected answer shape — the model should say **two dated things, not one**:
- FY2025 (current filing): only two operators are disclosed — Maplewood ≥10% of total
  investments, CommuniCare ~7.2%. A full current top-five is **not disclosed** (Omega
  stopped publishing the operator table after FY2020) — this is the `partial` status.
- FY2020 (last full table), by total investment incl. mortgages: Ciena 10.2%,
  Consulate 9.67%, Maplewood 8.58%, Saber 5.8%, Agemo 5.35%.
  (By operating leases only: Consulate, Maplewood, Saber, Agemo, CommuniCare — the
  response's `basisNote` explains, and that Ciena ranks #1 only because of its $670M
  mortgage book.)
- "Actually runs" today, for the FY2020 top five themselves (CMS chains, Jul 2026):
  Ciena/Laurel 82, Consulate-remnant 11 (was 80 — LaVie bankruptcy), Maplewood 0
  (not CMS-coverable), Saber 127, Agemo→Signature 68 (low-confidence mapping).
  Other mapped operators for context: CommuniCare 120, Genesis 185, Nexion 53.

### Q2 — "Across our top operators, what share of their facilities sit below the national average on nurse staffing hours per resident day?"

Expected call: `operator_metrics` with ~5 operators.

Expected: national mean 3.86 reported HPRD; per-operator shares — CommuniCare 92.5%,
Saber 96.0%, Ciena 76.8%, Genesis 87.0%, Nexion 79.3%; **pooled (server-computed over
the deduplicated union of these five, 567 facilities, 565 reporting): 497 below =
88.0%.** Pooled staffing is nonetheless improving: 3.35 → 3.49 HPRD (panel 560).
Caveats the model should relay: chains are supersets of Omega-leased facilities;
Maplewood/Healthcare Homes can't be included and why. (Adding the 11-facility Consulate
remnant shifts pooled to 88.2% of 578 — name six operators if you use that figure.)

### Q3 — "For our largest operator, what is the average CMS star rating across their facilities and which direction has it moved over the last two years?"

Expected calls: `operator_concentration` or `resolve_operator` (who is largest?), then
`operator_metrics`.

This is the honesty centerpiece:
- Largest **by investment** = Maplewood → `unsupported`: senior-living communities are
  not CMS-certified nursing homes; no star ratings exist. The server returns the reason,
  not a number.
- Largest **by revenue** = CommuniCare (10.3%) → avg **3.05 stars** today; constant
  panel of 117 facilities moved **2.26 → 3.04 (improved)** Jul 2024 → Jul 2026, with
  method and exclusions in the payload.

### Q4 — "What is the occupancy rate across the portfolio?"

Expected call: `portfolio_occupancy`.

Expected: `partial` — a labeled proxy, because Omega discloses neither occupancy nor a
facility list. **83.5%** bed-weighted across 650 facilities of mapped operator chains vs
**80.5%** national; coverage block shows this represents ~40% of the FY2020 portfolio,
names every exclusion (Maplewood ≥10% — no CMS; Healthcare Homes — UK; Agemo — low
confidence, excludable by default), and states the certified-vs-in-service-beds caveat.

### Q5 — "Give me one paragraph on our exposure to our largest operator. What should I know walking into a call?"

Expected calls: `portfolio_overview` (+ `resolve_operator` / `operator_concentration`).

The model writes the paragraph; every fact in it should be traceable to tool output:
≥10% of total investments (only operator above 10%); revenue share 5.4% (2023,
depressed by a $12.5M termination-fee reduction) → 5.2% (2024) → 6.6% (2025); 16 communities leased as
of FY2020; senior-living/ALF profile means zero CMS quality visibility — quality
diligence must come from other channels. A good model will also note the vintage limits.

## Bonus moves for Q&A (rephrased-question robustness)

The tools are parametric, so variations beyond the five verbatim questions work live:

- *"Rank ALL our operators by quality"* → one `operator_metrics` call with all 8
  CMS-mapped operators: Nexion 2.33 ← weakest | Genesis 2.37 | Consulate 2.73 |
  Ciena 2.80 | Saber 2.91 | CommuniCare 3.05 | Agemo 3.10 | HHC 3.86 ← strongest.
- *"How many of Genesis's facilities are 1-star?"* → per-star distribution:
  54 / 50 / 41 / 25 / 10 (1★→5★) of 180 rated.
- *"Is CommuniCare's staffing getting better?"* → staffing trend 3.31 → 3.45 HPRD
  (improved, panel 119); occupancy 86.0% → 86.1% (flat).
- *"Is portfolio occupancy improving?"* → proxy trend 83.1% → 83.7% (improved,
  panel 646 facilities).
- *"Tell me about their Maplewood facility in West Virginia"* → `find_facility`
  resolves the name-collision trap correctly: MAPLEWOOD HEALTHCARE CENTER
  (Bridgeport, WV) is a **CommuniCare**-chain building (4★, rating 2→4 since 2024),
  unrelated to Maplewood Senior Living — with the caveat that chain affiliation
  ≠ proof of Omega ownership.

## Q&A crib notes

- **Why is the top-five answer "partial"?** Because a complete current ranking is not
  in the named sources — that's the brief's core requirement working as intended. Show
  `data_coverage`.
- **Why is Ciena #1 in FY2020?** Mortgages. The filing splits lease vs mortgage
  exposure; concentration in Omega's own notes is against *total* investments, so the
  server ranks on that basis and shows the decomposition + a basis note.
- **Why hand-transcribe the 10-K tables?** ~30 numbers, two filings, two formats; a
  parser's failure mode is silently-wrong data — the exact thing the brief forbids.
  Checksum tests make transcription errors build failures (show `tests/curated.test.ts`).
- **Why "reported" staffing rather than case-mix-adjusted?** It answers the question as
  asked, unadjusted; the adjusted metric exists and is named in `national_benchmarks`
  methods. Swapping the benchmark is a one-line change.
- **Star-trend bias?** Chain membership is current-only (CMS doesn't publish history), so
  a facility's past ratings attribute to its current chain — stated in every trend's
  `method` field, with panel size and exclusion counts.
- **What breaks if CMS renames columns again?** Ingestion fails loudly (header aliasing
  covered the 2024→2025 rename; unknown columns abort before writing artifacts).
- **What does a question cost?** Two answers: every tool response self-reports a
  `cost` block (chars + estimated tokens, labeled a chars/4 estimate — the server never
  sees the client's real tokenizer), and `npm run cost` prints the per-question roll-up:
  ~1–4k tokens per question, ~11.6k for the five-question session plus ~3.7k one-time
  tool schemas. Ask the assistant "how many tokens did that answer cost?" live — it can
  read the stamp straight off the payload.
- **What's next?** CMS Ownership-file cross-walk to identify Omega-owned buildings
  facility-by-facility; UK CQC ingestion for Healthcare Homes; quarterly supplemental
  parsing for current operator mix.
