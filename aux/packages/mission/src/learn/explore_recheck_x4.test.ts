// v1.1.2 X4 (docs/e2e-effibit01/2026-12-11/explore-causes.md fix 3; Cheng 11 Dec: "The check should not be about new skills as there are already
// existing but how many skills were tried and it can repeated"): a covered item whose saved skill works is RE-CHECKED (its own saved test, run by
// the wiring after the pass) instead of skipped; each re-check is a try in the journal (way "recheck"); the closing line counts the tries.
// A small fake app (no real app is named), the real exploring pass, the real plan and journal.
import assert from "node:assert/strict";
import { test } from "node:test";
import { FeatureList, type ExploreView } from "./explore.ts";
import {
  ExplorePlan,
  appBuild,
  continuedFrom,
  defaultMethod,
  itemKey,
  journalKey,
  loadExplore,
  mergeRechecks,
  parseJournal,
  recordRun,
  saveRun,
  triesLine,
  triesOf,
  type ExploreSkillPort,
  type Journal,
  type RecheckRun,
} from "./explore_skill.ts";
import { exploreObjectives, type KnownSkill, type ObjectiveSurface } from "./objective.ts";
import type { SeedItem, SeedList } from "./seed.ts";

const ORIGIN = "http://quake.test";
const APP = { name: "Quake Map", origin: ORIGIN };
const T0 = Date.parse("2026-12-11T10:00:00Z");
const DAY = 86_400_000;
const NAMES = ["Earthquakes", "Launches", "Cyclones", "Floods", "Aircraft"];

const item = (name: string): SeedItem => ({ name, kind: "read", evidence: [{ source: "route", text: `/${name.toLowerCase()}` }] });
const SEED: SeedList = { app: APP.name, origin: ORIGIN, taken_at: "2026-12-11T09:00:00Z", notes: [], looked: { scripts: 0, tool_lists: 0 }, items: NAMES.map(item) };

class MemSkills implements ExploreSkillPort {
  files = new Map<string, string>();
  async read(id: string, file = "SKILL.md"): Promise<string | undefined> {
    return this.files.get(`${id}/${file}`);
  }
  async create(id: string, text: string): Promise<void> {
    this.files.set(`${id}/SKILL.md`, text);
  }
  async patch(id: string, oldText: string, newText: string): Promise<void> {
    this.files.set(`${id}/SKILL.md`, this.files.get(`${id}/SKILL.md`)!.replace(oldText, () => newText));
  }
  async writeFile(id: string, rel: string, content: string): Promise<void> {
    this.files.set(`${id}/${rel}`, content);
  }
}

/** The fake app: five buttons that each show something; every press is counted. */
function fakeApp() {
  const on = new Set<string>();
  const presses: string[] = [];
  let recorded: string[] = [];
  let clock = T0;
  const view = (): ExploreView => ({
    url: `${ORIGIN}/map`,
    title: "Quake map",
    viewport: { w: 1280, h: 720 },
    refs: [...NAMES.map((n, i) => ({ ref: `e${i + 1}`, role: "button", name: n })), ...[...on].map((n, i) => ({ ref: `e${20 + i}`, role: "heading", name: `${n} shown` }))],
  });
  const surface: ObjectiveSurface = {
    look: async () => view(),
    act: async (req) => {
      clock += 1000;
      if (req["kind"] === "navigate") {
        on.clear();
        return { ok: true };
      }
      const name = String(req["text"] ?? "");
      if (!view().refs.some((r) => r.name === name)) return { ok: false, summary: "I cannot find that on the page as it is now" };
      presses.push(name);
      recorded.push(name);
      on.add(name);
      return { ok: true };
    },
    save: async (name) => {
      if (recorded.length === 0) throw new Error("nothing new was recorded since the last saved skill");
      recorded = [];
      return name;
    },
    drop: async () => {
      recorded = [];
    },
  };
  return { surface, presses, now: () => clock };
}

/** One exploring run the way aux-node/wire_learn.ts wires it; `rechecks` = what the wiring's re-check gave (merged into the trail before saving). */
async function oneRun(skills: MemSkills, when: number, known: readonly KnownSkill[], rechecks?: (due: Array<{ name: string; skill: string }>) => RecheckRun[]) {
  const nowIso = new Date(when).toISOString();
  const app = fakeApp();
  const loaded = await loadExplore(skills, APP, nowIso);
  const build = appBuild(SEED);
  const plan = new ExplorePlan(loaded.journal, loaded.method, { ...(build ? { build } : {}), now: when, known: new Map(known.map((k) => [itemKey(k.name), k.status])) });
  const features = new FeatureList(ORIGIN);
  features.add(await app.surface.look());
  const res = await exploreObjectives({ seed: SEED, features, surface: app.surface, limitMs: 600_000, now: app.now, readyGapMs: 0, known, plan });
  const ran = rechecks ? rechecks(res.rechecks) : [];
  const trail = ran.length ? mergeRechecks(res.trail, ran) : res.trail;
  const saved = await saveRun(skills, APP, loaded, { trail, build, nowIso });
  return { app, res, plan, trail, saved, continued: continuedFrom(plan, trail, saved) };
}

const journalOf = (skills: MemSkills): Journal => JSON.parse(skills.files.get("explore-quake-map/references/journal.json")!) as Journal;

/** Run 1: every item is new, pressed and saved: 5 covered items, each naming its skill. */
async function firstRun(skills: MemSkills): Promise<KnownSkill[]> {
  const r1 = await oneRun(skills, T0, []);
  assert.deepEqual([...r1.app.presses].sort(), [...NAMES].sort());
  const j1 = journalOf(skills);
  const entries = NAMES.map((n) => j1.items[journalKey("ability", n)]!);
  assert.ok(entries.every((e) => e.last === "covered" && e.skill), "run 1 covered all five and named the skill");
  return entries.map((e) => ({ name: e.skill!, status: "working" as const }));
}

test("X4: a covered item whose saved skill works is re-checked (action recheck), not skipped; without the saved skills known it stays skipped", () => {
  const j = recordRun(parseJournal(undefined, APP.name, new Date(T0).toISOString()), [{ name: "Earthquakes", kind: "ability", way: "click", outcome: "covered", skill: "Get earthquakes", presses: 1, available: ["click"] }], { nowIso: new Date(T0).toISOString() });
  const ask = { name: "Earthquakes", kind: "ability" as const, ways: ["click" as const] };
  const d = new ExplorePlan(j, defaultMethod(), { now: T0 + DAY, known: new Map([[itemKey("Get earthquakes"), "working" as const]]) }).decide(ask);
  assert.equal(d.action, "recheck");
  assert.equal(d.recheck, "Get earthquakes");
  assert.equal(d.skip, undefined);
  assert.equal(d.priority, 2, "after the not-yet-tried items");
  const plan = new ExplorePlan(j, defaultMethod(), { now: T0 + DAY });
  assert.equal(plan.decide(ask).action, "skip", "no saved skills known: cannot confirm it works, so it is left alone as before");
  assert.equal(plan.decide(ask).skip, "covered");
});

test("X4: a journal with 5 covered items and working skills gives 5 re-check tries (4 pass, 1 fails -> not working); the line names the count", async () => {
  const skills = new MemSkills();
  const working = await firstRun(skills);

  // run 2: nothing is pressed; all five are due a re-check; the wiring's re-check: four still work, one fails
  const failing = working[2]!.name;
  let due: Array<{ name: string; skill: string }> = [];
  const r2 = await oneRun(skills, T0 + DAY, working, (d) => {
    due = d;
    return d.map((x): RecheckRun => ({ name: x.name, kind: "ability", skill: x.skill, result: x.skill === failing ? "failed" : "works", ...(x.skill === failing ? { why: "I could not see the result on the page" } : {}) }));
  });
  assert.deepEqual(r2.app.presses, [], "a re-check presses nothing in the pass");
  assert.deepEqual(due.map((d) => d.name).sort(), [...NAMES].sort());
  assert.deepEqual(due.map((d) => d.skill).sort(), working.map((w) => w.name).sort(), "each re-check names the saved skill");
  assert.ok(r2.res.rechecks.every((r) => r.kind === "ability"));

  // the journal: one re-check try per item (way recheck); four still covered, one failed with the test's reason
  const j2 = journalOf(skills);
  for (const n of NAMES) {
    const e = j2.items[journalKey("ability", n)]!;
    const re = e.ways.filter((a) => a.way === "recheck");
    assert.equal(re.length, 1, `${n}: one re-check try`);
    if (e.skill === failing) {
      assert.equal(e.last, "failed");
      assert.equal(re[0]!.outcome, "failed");
      assert.equal(re[0]!.test_failed, true);
      assert.match(e.why ?? "", /could not see/);
      assert.ok(e.ways.filter((a) => a.way === "click").every((a) => a.test_failed), "the way that covered it may be tried again");
    } else {
      assert.equal(e.last, "covered");
      assert.equal(re[0]!.outcome, "covered");
    }
  }

  // the counts and the closing line
  assert.deepEqual(r2.continued.tries, { tries: 5, newItems: 0, rechecks: 5, stillWork: 4, failed: 1, notReached: 0, unsafe: 0 });
  assert.equal(triesLine(r2.continued.tries!), "I made 5 tries: 0 new items, 5 re-checks of saved skills (4 still work), 1 failed; 0 not reached.");
  assert.equal(r2.continued.newSkills, 0, "a re-check that still works is not a new skill");

  // run 3: the failed one is tried again (its skill is not working now); the four are re-checked again and the journal does not grow
  const known3 = working.map((w) => (w.name === failing ? { ...w, status: "not_working" as const } : w));
  const r3 = await oneRun(skills, T0 + 2 * DAY, known3, (d) => d.map((x): RecheckRun => ({ name: x.name, kind: "ability", skill: x.skill, result: "works" })));
  assert.equal(r3.app.presses.length, 1, "only the failed item is pressed again");
  assert.equal(r3.res.rechecks.length, 4);
  assert.deepEqual(r3.continued.tries, { tries: 5, newItems: 1, rechecks: 4, stillWork: 4, failed: 0, notReached: 0, unsafe: 0 });
  const j3 = journalOf(skills);
  for (const n of NAMES) {
    const e = j3.items[journalKey("ability", n)]!;
    assert.equal(e.last, "covered", n);
    if (e.skill !== failing) assert.equal(e.ways.filter((a) => a.way === "recheck").length, 1, `${n}: only the newest passed re-check is kept`);
  }
});

test("X4: a re-check not reached in time, or whose test would change data, is not run: the item stays covered and the line says so", async () => {
  const skills = new MemSkills();
  const working = await firstRun(skills);
  const before = journalOf(skills);
  const unsafeSkill = working[0]!.name;
  const r2 = await oneRun(skills, T0 + DAY, working, (d) =>
    d.map((x): RecheckRun => (x.skill === unsafeSkill ? { name: x.name, kind: "ability", skill: x.skill, result: "unsafe", why: "its test would change the app's data" } : { name: x.name, kind: "ability", skill: x.skill, result: "not_reached", why: "the time was up" })),
  );
  const j2 = journalOf(skills);
  for (const n of NAMES) {
    const k = journalKey("ability", n);
    assert.equal(j2.items[k]!.last, "covered", n);
    assert.deepEqual(j2.items[k]!.ways, before.items[k]!.ways, `${n}: no try was written`);
  }
  assert.deepEqual(r2.continued.tries, { tries: 0, newItems: 0, rechecks: 0, stillWork: 0, failed: 0, notReached: 4, unsafe: 1 });
  assert.equal(r2.continued.alreadyKnown, 1, "the unsafe one is left alone; the ones the time did not reach are counted as not reached");
  assert.equal(triesLine(r2.continued.tries!, [unsafeSkill]), `I made 0 tries: 0 new items, 0 re-checks of saved skills (0 still work), 0 failed; 4 not reached. I did not re-run 1 saved skill (${unsafeSkill}): its test would change the app's data.`);
});

test("X4: mergeRechecks replaces the pass's skipped entry by the re-check try; triesOf counts trails as the closing line needs", () => {
  const trail = mergeRechecks(
    [
      { name: "Alerts", kind: "feature", outcome: "covered", skipped: "covered", skill: "Show alerts", presses: 0, text: "Alerts" },
      { name: "Traffic", kind: "ability", way: "click", outcome: "covered", skill: "Show traffic", presses: 1 },
      { name: "Ships", kind: "ability", way: "tool", outcome: "failed", why: "no answer", presses: 0 },
      { name: "Rivers", kind: "feature", outcome: "not_reached", why: "the time was up", presses: 0 },
    ],
    [{ name: "Alerts", kind: "feature", skill: "Show alerts", result: "works" }],
  );
  assert.equal(trail.length, 4);
  assert.deepEqual(trail[0], { name: "Alerts", kind: "feature", way: "recheck", outcome: "covered", skill: "Show alerts", presses: 0, text: "Alerts" });
  assert.deepEqual(triesOf(trail), { tries: 3, newItems: 2, rechecks: 1, stillWork: 1, failed: 1, notReached: 1, unsafe: 0 });
  assert.equal(triesLine(triesOf(trail)), "I made 3 tries: 2 new items, 1 re-check of saved skills (1 still work), 1 failed; 1 not reached.");
});

test("X4: old journals load unchanged; a journal with re-check tries still plans as before for a reader that only knows the old ways", () => {
  const old: Journal = {
    v: 1,
    app: APP.name,
    runs: 3,
    updated_at: "2026-12-10T10:00:00.000Z",
    build: "b1",
    items: {
      [journalKey("ability", "Earthquakes")]: { name: "Earthquakes", kind: "ability", last: "covered", skill: "Get earthquakes", runs: 2, first_run: 1, last_run: 3, ways: [{ way: "click", outcome: "covered", at: "2026-12-10T10:00:00.000Z", run: 1, build: "b1", presses: 1 }] },
    },
  };
  const text = JSON.stringify(old);
  assert.deepEqual(parseJournal(text, APP.name, "2026-12-11T10:00:00.000Z"), old);
  // a failed re-check: the item is failed, its covering click is test_failed, so the click is open again (the re-check way is never planned)
  const failed = recordRun(old, [{ name: "Earthquakes", kind: "ability", way: "recheck", outcome: "failed", skill: "Get earthquakes", why: "the page did not show it", presses: 0 }], { nowIso: "2026-12-11T10:00:00.000Z", build: "b1" });
  const e = failed.items[journalKey("ability", "Earthquakes")]!;
  assert.deepEqual(e.ways.map((a) => [a.way, a.outcome, a.test_failed === true]), [["click", "covered", true], ["recheck", "failed", true]]);
  const d = new ExplorePlan(failed, defaultMethod(), { build: "b1", now: Date.parse("2026-12-11T11:00:00Z"), known: new Map([[itemKey("Get earthquakes"), "not_working" as const]]) }).decide({ name: "Earthquakes", kind: "ability", ways: ["click"] });
  assert.equal(d.action, "try");
  assert.deepEqual(d.ways, ["click"]);
  assert.ok(!defaultMethod().ways.some((w) => w.way === "recheck"), "the method never lists the re-check as a way to reach a feature");
});
