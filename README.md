# Occulytics MCP Server

An MCP server that lets an AI assistant answer portfolio questions for a healthcare REIT
asset-management team, grounded in two public data sources.

## Problem

An asset management team at a healthcare REIT owns skilled nursing facilities / senior
living communities and leases them to operators. They want to ask questions about their
portfolio through an AI tool. This repo is the layer underneath.

## Data sources

| Source | What it provides |
| --- | --- |
| [Omega Healthcare Investors 10-K](https://www.omegahealthcare.com/investors/sec-filings/all-sec-filings) | The REIT's operators and concentration by percentage of investment |
| [CMS Nursing Home Provider Information](https://data.cms.gov/provider-data/topics/nursing-homes) | Star ratings, nurse staffing HPRD, certified beds, average residents/day, legal business name, address, ownership type |

## Target questions

- Who are our top five operators by percentage of investment, and how many facilities does each actually run?
- Across our top operators, what share of their facilities sit below the national average on nurse staffing hours per resident day?
- For our largest operator, what is the average CMS star rating across their facilities, and which direction has it moved over the last two years?
- What is the occupancy rate across the portfolio?
- Give me one paragraph on our exposure to our largest operator — what should I know walking into a call?

## Design principles

The server must be able to say it **cannot answer reliably, and why**, rather than
producing a confident number that nothing supports. Every answer carries provenance
and a completeness signal.

## Layout

```
docs/    # brief and design notes (brief itself is gitignored)
src/     # MCP server + ingestion
data/    # local data cache (gitignored)
```

## Status

Scaffold. Key decisions and trade-offs will be documented here as the build progresses.
