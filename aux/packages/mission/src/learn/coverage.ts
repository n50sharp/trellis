// R121 (Kheira v1.0.6): coverage report for exploring (docs/68-skill-building-method-improvements.md, item 9).
// Lists each seed ability as: covered by a working skill, tried and failed (with the reason), or not reached
// (time ran out / refused by the guard / needs a selection / needs a key), in plain words, one line each, most useful first.

import type { Way } from "./explore_skill.ts";
import type { SeedItem, SeedKind, SeedSource } from "./seed.ts";
import type { SkillTestRun } from "../assist/explore_chat.ts";

export type CoverageStatus = "covered" | "failed" | "not_reached";

export interface SeedCoverageItem {
  /** The seed ability's plain name (from SeedItem.name). */
  name: string;
  /** The skill name saved for this seed ability, when covered or attempted. */
  skillName?: string;
  /** Whether the seed ability only reads or changes something. */
  kind: SeedKind;
  status: CoverageStatus;
  /** Plain-words reason when status is "failed" or "not_reached". */
  why?: string;
  /** Plain-words category when status is "not_reached": time ran out / refused by the guard / needs a selection / needs a key. */
  notReached?: string;
  /** Saved as a skill but its test run never happened (time ran out, unsafe to run): not confirmed working yet. */
  untested?: boolean;
  /** How it was covered (tool, read op, or screen control). */
  via?: "tool" | "read" | "screen";
  /** D110a: what this run did for the item (kept for the exploring journal): the way last tried, presses spent, ways that failed before it, and why it was left alone. */
  way?: Way;
  presses?: number;
  earlier?: Array<{ way: Way; why: string }>;
  available?: Way[];
  text?: string;
  /** The on-screen control this item was pressed through. */
  control?: string;
  skipped?: "covered" | "gave_up" | "left_alone" | "same_way";
}

/** Maps a raw skip/error reason to one of the standard not-reached reasons, or undefined if it is a normal failure. */
export function classifyNotReached(why: string): string | undefined {
  const s = why.trim();
  if (!s) return undefined;
  if (/\b(time was up|time ran out|timed out)\b/i.test(s)) return "time ran out";
  if (/\b(needs? a? key|api[ _-]?key|missing key|unauthorized|401|403|sign in|log ?in|password)\b/i.test(s)) return "needs a key";
  if (/\b(needs? a? selection|select(ed)? (an? )?item|item card|pick an item)\b/i.test(s)) return "needs a selection";
  if (/\b(refused|guard|would change|needs? your approval|not allowed|does not press|save, send|download|leaves the app)\b/i.test(s)) return "refused by the guard";
  return undefined;
}

/** Heuristic for seed items that only make sense after selecting an item (e.g. /orders/:id, item details, follow). */
export function looksSelectionDependent(item: SeedItem): boolean {
  if (/\b(details|follow|selected|selection|card|inspect)\b/i.test(item.name)) return true;
  return item.evidence.some((e) => /\/:[A-Za-z_]+|\{\{[^}]+\}\}|selected|card/i.test(e.text));
}

const SOURCE_RANK: Record<SeedSource, number> = {
  tool: 4,
  api: 4,
  global: 3,
  script: 3,
  route: 2,
  address: 1,
  storage: 0,
};

function usefulnessScore(c: SeedCoverageItem, seedByName: Map<string, SeedItem>): number {
  const kindScore = c.kind === "read" ? 100 : 0;
  const seed = seedByName.get(c.name);
  const srcScore = seed ? Math.max(0, ...seed.evidence.map((e) => SOURCE_RANK[e.source] ?? 0)) : c.via === "tool" || c.via === "read" ? 4 : 1;
  return kindScore + srcScore;
}

const STATUS_RANK: Record<CoverageStatus, number> = {
  covered: 0,
  failed: 1,
  not_reached: 2,
};

/** Orders coverage items most useful first (reads before changes, direct tools/APIs before screen/address), grouped covered -> failed -> not_reached. */
export function sortCoverageMostUsefulFirst(coverage: readonly SeedCoverageItem[], seedItems: readonly SeedItem[] = []): SeedCoverageItem[] {
  const seedByName = new Map(seedItems.map((s) => [s.name, s]));
  return coverage
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const sr = STATUS_RANK[a.item.status] - STATUS_RANK[b.item.status];
      if (sr !== 0) return sr;
      const ua = usefulnessScore(a.item, seedByName);
      const ub = usefulnessScore(b.item, seedByName);
      if (ub !== ua) return ub - ua;
      return a.idx - b.idx;
    })
    .map((x) => x.item);
}

/** Updates coverage with D96 test-run results: a saved skill whose test run failed becomes "failed" with its reason. */
export function applyTestRunsToCoverage(
  coverage: readonly SeedCoverageItem[],
  tests: readonly SkillTestRun[],
  saved: readonly { title: string; name?: string }[] = [],
): SeedCoverageItem[] {
  if (tests.length === 0) return [...coverage];
  const titleByName = new Map<string, string>();
  for (const s of saved) {
    if (s.name) titleByName.set(s.name, s.title);
  }
  const findTest = (c: SeedCoverageItem): SkillTestRun | undefined => {
    const candidates = [c.skillName, c.name, c.skillName ? titleByName.get(c.skillName) : undefined, titleByName.get(c.name)].filter((x): x is string => Boolean(x));
    for (const cand of candidates) {
      const exact = tests.find((t) => t.title === cand);
      if (exact) return exact;
      const suffixed = tests.find((t) => t.title.endsWith(`: ${cand}`));
      if (suffixed) return suffixed;
    }
    return undefined;
  };
  return coverage.map((c) => {
    if (c.status !== "covered") return c;
    const t = findTest(c);
    if (!t) return c;
    // R121 review: "covered" means a working skill; a skill whose test run never happened says so
    if (t.status === "untested") return { ...c, untested: true, why: t.words.replace(/^untested:?\s*/i, "").trim() || "it has not had its test run yet" };
    if (t.status !== "not_working") return c;
    const reason = t.words.replace(/^not working yet:?\s*/i, "").trim() || "its test run did not reach its goal";
    return {
      ...c,
      status: "failed",
      why: reason,
    };
  });
}

/** Plain-words coverage report: one line per seed ability, most useful first. */
export function formatCoverageReport(coverage: readonly SeedCoverageItem[], seedItems: readonly SeedItem[] = []): string {
  if (coverage.length === 0) return "";
  const ordered = sortCoverageMostUsefulFirst(coverage, seedItems);
  const lines = ordered.map((c) => {
    if (c.status === "covered") {
      const by = c.skillName && c.skillName !== c.name ? ` (skill "${c.skillName}")` : "";
      if (c.untested) return `- ${c.name} — saved${by}, not tested yet: ${c.why?.trim() || "it has not had its test run yet"}`;
      return `- ${c.name} — covered${by}`;
    }
    if (c.status === "failed") {
      return `- ${c.name} — failed: ${c.why?.trim() || "could not be reached"}`;
    }
    const reason = c.notReached?.trim() || c.why?.trim() || "not reached";
    return `- ${c.name} — not reached: ${reason}`;
  });
  return `Coverage:\n${lines.join("\n")}`;
}
