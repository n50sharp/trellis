// D102 (Kheira v1.0.4, docs/spec: owner words in CHANGELOG): the skill check-up the agent runs when the owner asks ("check my skills",
// "tidy my skills"). Old skills (saved before D94-D97) were never test-run, several were duplicates and some were filed under a bare
// address ("127.0.0.1:42003") instead of the app's name. In this order, for one app or all:
//   1. refile: a skill whose app name is a bare address is filed under the app's name, when a skill of that address (or an open pane)
//      knows the name;
//   2. test: every safe skill gets one test run (service.verify, the D96 rules: a skill that could save, send, delete, buy, upload or
//      types a password is never run); a skill that worked in the last day is not run again; an app that is not open is named, so
//      the agent can ask the owner to open it;
//   3. merge: duplicates (same app, the same objective in other words, or near-same steps: near_copy.ts nearCopy) become one: the
//      working one stays and the other's name is kept as an alias; the copy moves to the archive (nothing is deleted).
// Then ONE plain summary. Nothing here names an app; the pane and the store come through the LearnService.
// C14 (docs/78-v110-design.md 5.4 point 2): a held skill (it failed the same way twice, health_guard.ts) is still test-run,
// because that is how a hold clears, but at most once a day with the same skill text (a changed skill is no longer held).

import { looksLikeAddress } from "./app_name.ts";
import { originOf, type LearnService } from "./service.ts";
import { unsafeReason } from "./skilltest.ts";
import { nearCopyGroups, type Sk } from "./near_copy.ts";
import type { LearnPanePort } from "./types.ts";

// R140: the near-copy rules and the ranking live in near_copy.ts (the learn service's automatic merge uses the same ones)
export { nameKey, stepsSimilar } from "./near_copy.ts";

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
  /** C14: held skills that were already test-run today (not run again until tomorrow or until they change) */
  onHold?: string[];
  summary: string;
}

const norm = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();
const DAY_MS = 24 * 60 * 60 * 1000;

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
  const onHold: string[] = [];
  for (const s of inScope) {
    if (o.signal?.aborted) break;
    const why = unsafeReason(s.data);
    if (why) {
      if (s.data.test?.status !== "untested" || !s.data.test.reason?.startsWith("may change data")) await svc.verify(s.info.id, "", { ...(o.port ? { port: o.port } : {}) }).catch(() => undefined);
      continue;
    }
    const at = s.data.test?.at ? Date.parse(s.data.test.at) : NaN;
    if (s.data.test?.status === "working" && Number.isFinite(at) && started - at < recent && started - at >= 0) continue;
    // C14: a held skill gets one test run a day (its last test is on the file; the same text, or it would not be held)
    if (svc.heldFor(s.info.id) && Number.isFinite(at) && started - at < DAY_MS && started - at >= 0) {
      onHold.push(s.info.title);
      continue;
    }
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
    for (const members of nearCopyGroups(await scoped(), { refiled })) {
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
    ...(onHold.length ? { onHold: onHold.filter((t) => left.has(t)) } : {}),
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
  if (r.onHold?.length) out.push(`Held, already tested today (${r.onHold.length}; each failed the same way twice): ${list(r.onHold)}. I test them again tomorrow, or as soon as they change.`);
  if (r.timeUp.length) out.push(`Not tested, I ran out of time (${r.timeUp.length}): ${list(r.timeUp)}. Ask me again to carry on.`);
  out.push("Nothing was deleted. I never delete a skill without your yes: tell me which one.");
  return out.join("\n");
}
