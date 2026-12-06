// R140: near-copies of one learned skill (the same objective in other words, saved twice by exploring or by two machines) are found
// here, for the learn service's automatic merge (LearnService.mergeNearCopies) and for the owner's skill check-up (checkup.ts).
// God's Eye View had "Search and fly to a place" next to "Search for a place and fly to it", "Draw shapes and pins on the globe" next
// to "... on the map", "Change visual presets and map source" next to "Adjust visual presets and map source (VISUAL)"; the planner
// only uses skills known to work, so every copy that was never test-run was dead weight.
//
// Rules, for two skills of the SAME app (origin), never two that end in opposite states or carry opposite verbs (on/off, show/hide):
//   1. the same objective (objective.ts sameObjective: same words or the same done-check), or
//   2. the same meaning words, order-free (nameKey, as the check-up always did), or
//   3. the same meaning words after plain synonyms (adjust = change, turn on = enable, globe = map, browse = open) and plurals, or
//   4. one name's meaning words all inside the other's (at least 3 of them), or
//   5. 3 or more shared meaning words making 3/4 of the shorter name, AND the same last step (the step that reaches the goal), or
//   6. near-same steps (checkup's stepsSimilar).
// Rules 4-6 are the loose ones: they never join two skills whose done-checks differ, or that call different app commands.
// Which one stays (rank/better): the working one, then untested, then not working yet; then the one with an end state, more repairs,
// and one that needed no refiling. Ported in spirit from Hermes Agent's curator (agent/curator.py): a merged skill is archived, never
// deleted, and it records what absorbed it (absorbed_into there, merged_into in the share record here).

import { sameObjective } from "./objective.ts";
import type { LearnedSkillData, LearnedSkillInfo, LearnStep } from "./types.ts";

export type Sk = { info: LearnedSkillInfo; data: LearnedSkillData };

const norm = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();
const originOf = (u: string): string => {
  try {
    return new URL(u).origin;
  } catch {
    return u;
  }
};
const STOP = new Set(["a", "an", "the", "to", "for", "and", "of", "it", "in", "on", "at", "is", "my", "me", "this", "that", "with", "by", "or", "like", "its", "from", "into", "some", "any", "your", "their", "them", "as", "via", "using", "use"]);

/** The words of a skill's spoken name that carry its meaning, in order-free form ("Search and fly to a place" = "Search for a place and fly to it"). */
export function nameKey(name: string): string {
  const words = norm(name).replace(/[^\p{L}\p{N}]+/gu, " ").split(" ").filter((w) => w && !STOP.has(w));
  return [...new Set(words)].sort().join(" ");
}

/** Two-word verbs read as one before the words are split ("turn on" = enable). */
const PHRASES: Array<[RegExp, string]> = [
  [/\b(turn|switch) on\b/g, "enable"],
  [/\b(turn|switch) off\b/g, "disable"],
  [/\blook up\b/g, "search"],
  [/\blook for\b/g, "search"],
  [/\bzoom in\b/g, "zoomin"],
  [/\bzoom out\b/g, "zoomout"],
];
/** Plain synonyms of one app's vocabulary: the words a skill name uses for the same act or thing. */
const SAME: Record<string, string> = {
  adjust: "change", modify: "change", set: "change", tweak: "change", alter: "change",
  activate: "enable",
  deactivate: "disable",
  browse: "open", explore: "open",
  display: "show", view: "show", see: "show", reveal: "show",
  find: "search", locate: "search",
  globe: "map", earth: "map",
  placemark: "pin", marker: "pin",
};
/** Words that undo each other: two skills, one with each, are two skills. */
const OPPOSITE: Array<[string, string]> = [["enable", "disable"], ["show", "hide"], ["open", "close"], ["add", "remove"], ["start", "stop"], ["zoomin", "zoomout"], ["play", "pause"], ["lock", "unlock"], ["expand", "collapse"]];

const stem = (w: string): string => {
  if (w.length > 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") && !w.endsWith("us")) return w.slice(0, -1);
  return w;
};

/** The meaning words of a name: stop words out, plain synonyms and plurals made one, order-free. */
export function meaningWords(name: string): Set<string> {
  let s = norm(name);
  for (const [re, to] of PHRASES) s = s.replace(re, to);
  const out = new Set<string>();
  for (const raw of s.replace(/[^\p{L}\p{N}]+/gu, " ").split(" ")) {
    if (!raw || STOP.has(raw)) continue;
    const w = stem(raw);
    out.add(SAME[w] ?? SAME[raw] ?? w);
  }
  return out;
}

function oppositeWords(a: Set<string>, b: Set<string>): boolean {
  return OPPOSITE.some(([x, y]) => (a.has(x) && !a.has(y) && b.has(y) && !b.has(x)) || (a.has(y) && !a.has(x) && b.has(x) && !b.has(y)));
}

/** Two skills that end in opposite states (another switch, or the same switch on / off) are two skills, however alike their steps. */
export function oppositeEnds(a: LearnedSkillData, b: LearnedSkillData): boolean {
  const x = a.goal?.end;
  const y = b.goal?.end;
  return !!x && !!y && (norm(x.label) !== norm(y.label) || x.state !== y.state);
}

function stepKey(s: LearnStep): string {
  switch (s.kind) {
    case "click":
    case "select":
      return `${s.kind}:${norm(s.target.name) || `${s.target.point.x},${s.target.point.y}`}`;
    case "type":
      return `type:${norm(s.target?.name ?? "")}:${s.secret ? "" : norm(s.text ?? "")}`;
    case "key":
      return `key:${[...(s.modifiers ?? []), s.key].join("+")}`;
    case "scroll":
      return `scroll:${Math.sign(s.dx)}:${Math.sign(s.dy)}`;
    case "navigate":
      return `go:${s.url}`;
  }
}

/** Do two step lists do the same? Equal for a short list, 80% shared for a longer one (the same steps, counted with repeats). */
export function stepsSimilar(a: LearnStep[], b: LearnStep[]): boolean {
  if (a.length === 0 || b.length === 0) return false;
  const count = (xs: LearnStep[]): Map<string, number> => {
    const m = new Map<string, number>();
    for (const x of xs) m.set(stepKey(x), (m.get(stepKey(x)) ?? 0) + 1);
    return m;
  };
  const ca = count(a);
  const cb = count(b);
  let inter = 0;
  let union = 0;
  for (const k of new Set([...ca.keys(), ...cb.keys()])) {
    const x = ca.get(k) ?? 0;
    const y = cb.get(k) ?? 0;
    inter += Math.min(x, y);
    union += Math.max(x, y);
  }
  return a.length <= 2 || b.length <= 2 ? inter === union : inter / union >= 0.8;
}

const objectiveOf = (d: LearnedSkillData): { objective?: string; check?: NonNullable<LearnedSkillData["goal"]>["check"] } => ({
  objective: d.goal?.objective ?? d.name,
  ...(d.goal?.check ? { check: d.goal.check } : {}),
});
const toolsOf = (d: LearnedSkillData): string => (d.tool?.steps ?? []).map((s) => s.tool).join("\n");

/** R140: is `b` a near-copy of `a` (the same objective of the same app, in other words)? See the rules at the top. */
export function nearCopy(a: Sk, b: Sk): boolean {
  if (a.info.id === b.info.id) return false;
  if (originOf(a.data.app.origin) !== originOf(b.data.app.origin) || oppositeEnds(a.data, b.data)) return false;
  const wa = meaningWords(a.data.name);
  const wb = meaningWords(b.data.name);
  if (oppositeWords(wa, wb)) return false;
  if (sameObjective(objectiveOf(a.data), objectiveOf(b.data))) return true;
  const ka = nameKey(a.data.name);
  if (ka !== "" && ka === nameKey(b.data.name)) return true;
  if (wa.size > 0 && wa.size === wb.size && [...wa].every((w) => wb.has(w))) return true;
  // the loose rules: never across two different done-checks or two different app commands
  const ca = a.data.goal?.check;
  const cb = b.data.goal?.check;
  if (ca && cb && !sameObjective({ check: ca }, { check: cb })) return false;
  if (toolsOf(a.data) !== toolsOf(b.data)) return false;
  const shared = [...wa].filter((w) => wb.has(w)).length;
  const small = Math.min(wa.size, wb.size);
  if (shared >= 3 && shared === small) return true;
  const lastA = a.data.steps.at(-1);
  const lastB = b.data.steps.at(-1);
  if (shared >= 3 && shared / small >= 0.75 && lastA && lastB && stepKey(lastA) === stepKey(lastB)) return true;
  return stepsSimilar(a.data.steps, b.data.steps);
}

/** Which of several near-copies stays: the working one, then the one with an end state and more repairs, then the one that needed no refiling. */
export function rank(s: Sk, refiled: Set<string> = new Set()): number[] {
  const t = s.data.test?.status;
  return [t === "working" ? 3 : t === "not_working" ? 1 : 2, s.data.goal?.end ? 1 : 0, s.data.steps_version ?? 1, refiled.has(s.info.id) ? 0 : 1];
}

/** Sort order: the skill that stays first. */
export function better(a: Sk, b: Sk, refiled: Set<string> = new Set()): number {
  const ra = rank(a, refiled);
  const rb = rank(b, refiled);
  for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return rb[i]! - ra[i]!;
  return a.info.title.localeCompare(b.info.title);
}

/** Groups of near-copies (2 or more each), the skill that stays first in each. `join` decides who is a copy of whom (default nearCopy). */
export function nearCopyGroups(skills: Sk[], o: { refiled?: Set<string>; join?: (a: Sk, b: Sk) => boolean } = {}): Sk[][] {
  const join = o.join ?? nearCopy;
  const parent = new Map<string, string>(skills.map((s) => [s.info.id, s.info.id]));
  const find = (id: string): string => {
    let r = id;
    while (parent.get(r) !== r) r = parent.get(r)!;
    return r;
  };
  for (let i = 0; i < skills.length; i++) {
    for (let j = i + 1; j < skills.length; j++) {
      if (join(skills[i]!, skills[j]!)) parent.set(find(skills[j]!.info.id), find(skills[i]!.info.id));
    }
  }
  const byRoot = new Map<string, Sk[]>();
  for (const s of skills) byRoot.set(find(s.info.id), [...(byRoot.get(find(s.info.id)) ?? []), s]);
  return [...byRoot.values()].filter((g) => g.length > 1).map((g) => g.sort((a, b) => better(a, b, o.refiled)));
}
