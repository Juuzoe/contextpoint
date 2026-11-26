// Near-duplicate detection for context items. Agents (and humans) re-record
// the same constraint or failed attempt phrased three different ways; every
// duplicate is then re-billed in every future prompt and every CLAUDE.md load.
// Pure module — no vscode, no fs — so both the extension and the MCP server
// share it and it tests like changed.ts.

function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenSet(s: string): Set<string> {
  return new Set(normalize(s).split(" ").filter(Boolean));
}

// Jaccard similarity over word sets.
function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

export type DuplicateHit = {
  index: number;
  existing: string;
  // "same" = near-identical; "contains" = the new text strictly extends the
  // existing entry, so the caller should REPLACE rather than skip.
  relation: "same" | "contains";
};

export function findNearDuplicate(list: string[], candidate: string): DuplicateHit | null {
  const candSet = tokenSet(candidate);
  const candNorm = normalize(candidate);
  for (let i = 0; i < list.length; i++) {
    const existNorm = normalize(list[i]);
    if (!existNorm) continue;
    if (existNorm === candNorm) return { index: i, existing: list[i], relation: "same" };
    // New strictly extends old → replace old with new.
    if (candNorm.includes(existNorm) && candNorm.length > existNorm.length) {
      return { index: i, existing: list[i], relation: "contains" };
    }
    // Old already covers new → skip new.
    if (existNorm.includes(candNorm)) return { index: i, existing: list[i], relation: "same" };
    if (jaccard(candSet, tokenSet(list[i])) >= 0.8) {
      return { index: i, existing: list[i], relation: "same" };
    }
  }
  return null;
}
