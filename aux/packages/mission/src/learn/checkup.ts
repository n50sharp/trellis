// D102 (Kheira v1.0.4, docs/spec: owner words in CHANGELOG): the skill check-up the agent runs when the owner asks ("check my skills",
// "tidy my skills"). Old skills (saved before D94-D97) were never test-run, several were duplicates and some were filed under a bare
// address ("127.0.0.1:42003") instead of the app's name. In this order, for one app or all:
//   1. refile: a skill whose app name is a bare address is filed under the app's name, when a skill of that address (or an open pane)
//      knows the name;
//   2. test: every safe skill gets one test run (service.verify, the D96 rules: a skill that could save, send, delete, buy, upload or
//      types a password is never run); a skill that worked in the last day is not run again; an app that is not open is named, so
//      the agent can ask the owner to open it;
//   3. merge: duplicates (same app, same words in the name, or near-same steps) become one: the working one stays and the other's
//      name is kept as an alias; the copy moves to the archive (nothing is deleted).
// Then ONE plain summary. Nothing here names an app; the pane and the store come through the LearnService.

import { looksLikeAddress } from "./app_name.ts";
import { originOf, type LearnService } from "./service.ts";
import { unsafeReason } from "./skilltest.ts";
import type { LearnedSkillData, LearnedSkillInfo, LearnPanePort, LearnStep } from "./types.ts";

/** A pane the agent has open: where a skill of that app can be test-run. */
export interface CheckupPane {
  pane_id: string;
  origin: string;
  /** the app's name as the pane shows it (used to name a bare address) */
  name?: string;
}

export interface CheckupOptions {
  /** one app (part of its name, or its address); absent = every app */
  app?: string;
  panes: CheckupPane[];
  /** false = do not merge duplicates, only report the rest (default true) */
  merge?: boolean;
  /** how long one test run may take (ms, default 60 s) */
  limitMs?: number;
  /** how long the whole test pass may take (ms, default 10 minutes) */
  totalMs?: number;
  /** a skill that worked this recently is not run again (ms, default 24 hours) */
  recentMs?: number;
  port?: LearnPanePort;
  signal?: AbortSignal;
  now?: () => number;
}

export interface CheckupResult {
  /** the app named, or "all your apps" */
  scope: string;
  looked: number;
  kept: number;
  refiled: Array<{ from: string; to: string }>;
  notRefiled: string[];
  merged: Array<{ kept: string; dropped: string; alias: string }>;
  working: Array<{ title: string }>;
  notWorking: Array<{ title: string; reason: string }>;
  /** not run because they could change something */
  unsafe: Array<{ title: string; reason: string }>;
  /** apps with a skill to test that are not open in a pane */
  needOpen: string[];
  /** skills the time ran out before */
  timeUp: string[];
  /** D97: "not working yet" skills whose goal the agent can finish by hand now on that pane: the steps are updated when it does */
  handOver: Array<{ title: string; pane_id: string; app: string }>;
  summary: string;
}

type Sk = { info: LearnedSkillInfo; data: LearnedSkillData };

const norm = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();
const DAY_MS = 24 * 60 * 60 * 1000;
const STOP = new Set(["a", "an", "the", "to", "for", "and", "of", "it", "in", "on", "at", "is", "my", "me", "this", "that", "with", "by"]);

/** The words of a skill's spoken name that carry its meaning, in order-free form ("Search and fly to a place" = "Search for a place and fly to it"). */
export function nameKey(name: string): string {
  const words = norm(name).replace(/[^\p{L}\p{N}]+/gu, " ").split(" ").filter((w) => w && !STOP.has(w));
  return [...new Set(words)].sort().join(" ");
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

const sameOrigin = (a: Sk, b: Sk): boolean => originOf(a.data.app.origin) === originOf(b.data.app.origin);

/** Two skills that end in opposite states (the same switch on / off) are two skills, however alike their steps. */
function oppositeEnds(a: LearnedSkillData, b: LearnedSkillData): boolean {
  const x = a.goal?.end;
  const y = b.goal?.end;
  return !!x && !!y && (norm(x.label) !== norm(y.label) || x.state !== y.state);
}

function isDuplicate(a: Sk, b: Sk): boolean {
  if (!sameOrigin(a, b) || oppositeEnds(a.data, b.data)) return false;
  const ka = nameKey(a.data.name);
  if (ka !== "" && ka === nameKey(b.data.name)) return true;
  return stepsSimilar(a.data.steps, b.data.steps);
}

/** Which of several duplicates stays: the working one, then the one with an end state and more repairs, then the one that needed no refiling. */
function rank(s: Sk, refiled: Set<string>): number[] {
  const t = s.data.test?.status;
  return [t === "working" ? 3 : t === "not_working" ? 1 : 2, s.data.goal?.end ? 1 : 0, s.data.steps_version ?? 1, refiled.has(s.info.id) ? 0 : 1];
}

function better(a: Sk, b: Sk, refiled: Set<string>): number {
  const ra = rank(a, refiled);
  const rb = rank(b, refiled);
  for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return rb[i]! - ra[i]!;
  return a.info.title.localeCompare(b.info.title);
}

const quote = (s: string): string => `"${s}"`;
const list = (xs: string[]): string => xs.map(quote).join(", ");

export async function checkupSkills(svc: LearnService, o: CheckupOptions): Promise<CheckupResult> {
  const now = o.now ?? Date.now;
  const filter = o.app ? norm(o.app) : "";
  const nameMatches = (app: { name: string; origin: string }): boolean => {
    if (!filter) return true;
    if (norm(app.name).includes(filter)) return true;
    try {
      return looksLikeAddress(o.app) && new URL(app.origin).host.toLowerCase() === filter.replace(/^[a-z]+:\/\//, "").replace(/\/.*$/, "");
    } catch {
      return false;
    }
  };

  // 1. refile: the name a bare address belongs to, from the app's other skills and from the panes that are open
  const refiled = new Set<string>();
  const refileLog: CheckupResult["refiled"] = [];
  const notRefiled: string[] = [];
  let skills = await svc.listWithData();
  const known = new Map<string, Map<string, number>>();
  const know = (origin: string, name: string | undefined, w = 1): void => {
    if (!name || looksLikeAddress(name)) return;
    const k = originOf(origin);
    const m = known.get(k) ?? new Map<string, number>();
    m.set(name, (m.get(name) ?? 0) + w);
    known.set(k, m);
  };
  for (const s of skills) know(s.data.app.origin, s.data.app.name);
  for (const p of o.panes) know(p.origin, p.name, 0.5);
  const nameOf = (origin: string): string | undefined => [...(known.get(originOf(origin)) ?? [])].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];
  for (const s of skills) {
    if (!looksLikeAddress(s.data.app.name)) continue;
    const to = nameOf(s.data.app.origin);
    if (!to) {
      if (!filter || nameMatches(s.data.app)) notRefiled.push(s.info.title);
      continue;
    }
    if (filter && !nameMatches({ name: to, origin: s.data.app.origin }) && !nameMatches(s.data.app)) continue;
    try {
      const done = await svc.refile(s.info.id, to);
      refiled.add(s.info.id);
      refileLog.push({ from: s.info.title, to: done.title });
    } catch {
      notRefiled.push(s.info.title);
    }
  }
  skills = await svc.listWithData();
  const scoped = (): Promise<Sk[]> => svc.listWithData().then((xs) => xs.filter((s) => nameMatches(s.data.app)));
  const inScope = skills.filter((s) => nameMatches(s.data.app));

  // 2. test: one run each for the safe skills (the app must be open); the unsafe ones are only marked
  const needOpen = new Set<string>();
  const timeUp: string[] = [];
  const started = now();
  const deadline = started + (o.totalMs ?? 10 * 60_000);
  const recent = o.recentMs ?? DAY_MS;
  for (const s of inScope) {
    if (o.signal?.aborted) break;
    const why = unsafeReason(s.data);
    if (why) {
      if (s.data.test?.status !== "untested" || !s.data.test.reason?.startsWith("may change data")) await svc.verify(s.info.id, "", { ...(o.port ? { port: o.port } : {}) }).catch(() => undefined);
      continue;
    }
    const at = s.data.test?.at ? Date.parse(s.data.test.at) : NaN;
    if (s.data.test?.status === "working" && Number.isFinite(at) && started - at < recent && started - at >= 0) continue;
    const pane = o.panes.find((p) => originOf(p.origin) === originOf(s.data.app.origin));
    if (!pane) {
      needOpen.add(s.data.app.name);
      continue;
    }
    if (now() >= deadline) {
      timeUp.push(s.info.title);
      continue;
    }
    await svc.verify(s.info.id, pane.pane_id, { limitMs: o.limitMs ?? 60_000, handOver: true, ...(o.port ? { port: o.port } : {}), ...(o.signal ? { signal: o.signal } : {}) }).catch(() => undefined);
  }

  // 3. merge duplicates: the working one stays, the other's name is kept as an alias
  const merged: CheckupResult["merged"] = [];
  if (o.merge !== false) {
    const cur = await scoped();
    const group = new Map<string, string>(); // skill id -> group leader id
    const find = (id: string): string => {
      let r = id;
      while (group.get(r) && group.get(r) !== r) r = group.get(r)!;
      return r;
    };
    for (const s of cur) group.set(s.info.id, s.info.id);
    for (let i = 0; i < cur.length; i++) {
      for (let j = i + 1; j < cur.length; j++) {
        if (isDuplicate(cur[i]!, cur[j]!)) group.set(find(cur[j]!.info.id), find(cur[i]!.info.id));
      }
    }
    const byRoot = new Map<string, Sk[]>();
    for (const s of cur) byRoot.set(find(s.info.id), [...(byRoot.get(find(s.info.id)) ?? []), s]);
    for (const members of byRoot.values()) {
      if (members.length < 2) continue;
      members.sort((a, b) => better(a, b, refiled));
      const keep = members[0]!;
      for (const drop of members.slice(1)) {
        try {
          const r = await svc.merge(keep.info.id, drop.info.id);
          merged.push({ kept: keep.info.title, dropped: drop.info.title, alias: r.alias });
        } catch {
          // a copy that could not be folded in stays as it is
        }
      }
    }
  }

  // the answer, from what the files say now
  const final = await scoped();
  const working = final.filter((s) => s.data.test?.status === "working").map((s) => ({ title: s.info.title }));
  const notWorking = final.filter((s) => s.data.test?.status === "not_working").map((s) => ({ title: s.info.title, reason: s.data.test?.reason ?? "no reason kept" }));
  const unsafe = final.filter((s) => unsafeReason(s.data)).map((s) => ({ title: s.info.title, reason: unsafeReason(s.data)! }));
  const left = new Set(final.map((s) => s.info.title));
  // D97: the run that stopped last on a pane is still handed to the agent; one that was merged away (or is gone) is not
  const handOver: CheckupResult["handOver"] = [];
  for (const p of o.panes) {
    const h = svc.repairing(p.pane_id);
    const sk = h && final.find((s) => s.info.id === h.skill);
    if (h && sk && sk.data.test?.status === "not_working") handOver.push({ title: h.title, pane_id: p.pane_id, app: sk.data.app.name });
    else if (h) svc.stopRepair(p.pane_id);
  }
  const matchApp = final.find((s) => filter && nameMatches(s.data.app));
  const result: CheckupResult = {
    scope: o.app ? (matchApp?.data.app.name ?? o.app) : "all your apps",
    looked: inScope.length,
    kept: final.length,
    refiled: refileLog,
    notRefiled,
    merged,
    working,
    notWorking,
    unsafe,
    needOpen: [...needOpen].sort(),
    timeUp: timeUp.filter((t) => left.has(t)),
    handOver,
    summary: "",
  };
  result.summary = checkupSummary(result, o.merge !== false);
  return result;
}

/** The one plain summary the owner reads: what was kept, merged, refiled, working, not working yet (and why), and not tested (and why). */
export function checkupSummary(r: CheckupResult, mergeOn = true): string {
  if (r.looked === 0 && r.refiled.length === 0 && r.notRefiled.length === 0) return `Skill check-up for ${r.scope}: there are no learned skills to check.`;
  const n = (x: number, w: string): string => `${x} ${w}${x === 1 ? "" : "s"}`;
  const out: string[] = [`Skill check-up for ${r.scope}: I looked at ${n(r.looked, "skill")} and ${r.kept === 1 ? "1 is" : `${r.kept} are`} left.`];
  if (r.refiled.length) out.push(`Refiled ${r.refiled.length} (they were filed under a web address instead of the app's name): ${r.refiled.map((x) => `${quote(x.from)} is now ${quote(x.to)}`).join("; ")}.`);
  if (r.notRefiled.length) out.push(`These could not be filed under an app name, because I do not know which app that address is: ${list(r.notRefiled)}. Open the app and ask me again.`);
  if (r.merged.length) out.push(`Merged ${r.merged.length} (the same skill twice; the one that works stays and answers to the other's name too): ${r.merged.map((m) => `${quote(m.kept)} also answers to ${quote(m.alias)}`).join("; ")}. The copies are kept in the archive.`);
  else if (!mergeOn) out.push("I did not merge anything this time.");
  if (r.working.length) out.push(`Working (${r.working.length}): ${list(r.working.map((x) => x.title))}.`);
  if (r.notWorking.length) out.push(`Not working yet (${r.notWorking.length}): ${r.notWorking.map((x) => `${quote(x.title)}: ${x.reason}`).join("; ")}.`);
  for (const h of r.handOver) out.push(`I can mend ${quote(h.title)} now: do what it is meant to do yourself in ${h.app} (pane ${h.pane_id}) with pane_act. When the page shows the end state, I update its steps and mark it working. Nothing that saves, sends or deletes is ever learned this way.`);
  if (r.unsafe.length) out.push(`Not tested because it could change something (${r.unsafe.length}): ${r.unsafe.map((x) => `${quote(x.title)} (${x.reason.replace(/^may change data \((.*)\)$/, "$1")})`).join("; ")}.`);
  for (const app of r.needOpen) out.push(`Not tested, the app is not open: Open ${app} and ask me again.`);
  if (r.timeUp.length) out.push(`Not tested, I ran out of time (${r.timeUp.length}): ${list(r.timeUp)}. Ask me again to carry on.`);
  out.push("Nothing was deleted. I never delete a skill without your yes: tell me which one.");
  return out.join("\n");
}
