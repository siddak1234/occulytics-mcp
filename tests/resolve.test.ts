import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveOperator } from "../src/domain/resolve.js";
import type { OperatorMapFile } from "../src/domain/types.js";

const operators = (
  JSON.parse(
    readFileSync(join(__dirname, "..", "data", "curated", "operator-map.json"), "utf-8"),
  ) as OperatorMapFile
).operators;

describe("resolveOperator", () => {
  it("resolves short names via alias", () => {
    const { resolution } = resolveOperator("CommuniCare", operators);
    expect(resolution?.entry.id).toBe("communicare");
  });

  it("resolves full legal names ignoring punctuation and suffixes", () => {
    const { resolution } = resolveOperator("communicare health services, inc.", operators);
    expect(resolution?.entry.id).toBe("communicare");
  });

  it("resolves Maplewood (the unmappable operator must still resolve)", () => {
    const { resolution } = resolveOperator("Maplewood Senior Living", operators);
    expect(resolution?.entry.id).toBe("maplewood");
    expect(resolution?.entry.cmsMatch).toBeNull();
  });

  it("resolves Signature to Agemo via alias containment", () => {
    const { resolution } = resolveOperator("Signature", operators);
    expect(resolution?.entry.id).toBe("agemo");
  });

  it("returns no match (not a wrong match) for unknown operators", () => {
    const { resolution, candidates } = resolveOperator("Brookdale", operators);
    expect(resolution).toBeNull();
    expect(candidates).toHaveLength(0);
  });

  it("returns candidates instead of guessing on ambiguous input", () => {
    const { resolution, candidates } = resolveOperator("health", operators);
    expect(resolution).toBeNull();
    expect(candidates.length).toBeGreaterThan(1);
  });
});
