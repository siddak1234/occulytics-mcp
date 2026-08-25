/**
 * Operator name resolution: free text → curated operator entry.
 *
 * Deliberately conservative: exact/alias/word-containment matching against the
 * curated list only. No fuzzy scoring — a wrong silent match is worse than a miss,
 * and the curated universe is 11 names. On a miss we return candidates so the
 * assistant can disambiguate with the user instead of guessing.
 */
import type { OperatorMapEntry } from "./types.js";

export interface Resolution {
  entry: OperatorMapEntry;
  matchedVia: "id" | "canonical-name" | "alias" | "name-containment";
}

function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/[.,'’]/g, "")
    .replace(/\b(inc|llc|lp|ltd|corp|corporation|company|co)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function resolveOperator(
  query: string,
  operators: OperatorMapEntry[],
): { resolution: Resolution | null; candidates: OperatorMapEntry[] } {
  const q = norm(query);
  if (!q) return { resolution: null, candidates: [] };

  for (const entry of operators) {
    if (entry.id === q) return { resolution: { entry, matchedVia: "id" }, candidates: [] };
  }
  for (const entry of operators) {
    if (norm(entry.canonicalName) === q) {
      return { resolution: { entry, matchedVia: "canonical-name" }, candidates: [] };
    }
  }
  for (const entry of operators) {
    if (entry.aliases.some((a) => norm(a) === q)) {
      return { resolution: { entry, matchedVia: "alias" }, candidates: [] };
    }
  }
  // Containment either way ("maplewood real estate" ⊂ canonical, or query ⊃ alias).
  const contains = operators.filter((entry) =>
    [entry.canonicalName, ...entry.aliases].some((name) => {
      const n = norm(name);
      return n.includes(q) || q.includes(n);
    }),
  );
  if (contains.length === 1) {
    return { resolution: { entry: contains[0]!, matchedVia: "name-containment" }, candidates: [] };
  }
  return { resolution: null, candidates: contains };
}
