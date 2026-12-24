// Exploring is a skill that improves itself after every run and continues where it stopped. A small fake app (no real app is named):
//   Weather  works by pressing its button          (A: covered in run 1)
//   Traffic  its button changes nothing; the app's own command works but run 1 has no command client   (B: failed by click)
//   Alerts   its button works, but the time is up in run 1                                              (C: not reached)
// Run 1 covers A, fails B by click, does not reach C; the review patches the explore skill. Run 2 starts with C, tries B by another way (the
// command), and never presses A or B-by-click again; the closing line counts it. A changed app version re-opens B-by-click; a rollback restores
// the previous method; "from scratch" clears the journal.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { FeatureList, type ExploreView } from "./explore.ts";
import {
  ExplorePlan,
  appBuild,
  applyTests,
  continuedFrom,
  continuedLine,
  defaultMethod,
  emptyJournal,
  exploreSkillId,
  failedTimes,
  foldAttempt,
  itemKey,
  journalKey,
  learnTimeout,
  loadExplore,
  methodPromptText,
  parseMethod,
  recordRun,
  reviewMethod,
  rollbackExplore,
  saveRun,
  startFresh,
  type Attempt,
  type ExploreSkillPort,
  type ItemTrail,
  type LoadedExplore,
  type SavedRun,
} from "./explore_skill.ts";
import { exploreObjectives, type ObjectiveSurface } from "./objective.ts";
import type { SeedItem, SeedList } from "./seed.ts";
import type { ToolWay } from "./types.ts";

const ORIGIN = "http://fleet.test";
const APP = { name: "Fleet Map", origin: ORIGIN };
const T0 = Date.parse("2026-12-06T10:00:00Z");

const item = (name: string, o: Partial<SeedItem> = {}): SeedItem => ({ name, kind: "read", evidence: [{ source: "route", text: `/${name.toLowerCase()}` }], ...o });
const SEED: SeedList = { app: "Fleet Map", origin: ORIGIN, taken_at: "2026-12-06T09:00:00Z", notes: [], looked: { scripts: 0, tool_lists: 0 }, items: [item("Weather"), item("Traffic"), item("Alerts")] };

/** The skills folder as a plain map (the real one is the skills store behind wire_learn.ts). */
class MemSkills implements ExploreSkillPort {
  files = new Map<string, string>();
  patches = 0;
  async read(id: string, file = "SKILL.md"): Promise<string | undefined> {
    return this.files.get(`${id}/${file}`);
  }
  async create(id: string, text: string): Promise<void> {
    if (this.files.has(`${id}/SKILL.md`)) throw new Error("exists");
    this.files.set(`${id}/SKILL.md`, text);
  }
  async patch(id: string, oldText: string, newText: string): Promise<void> {
    const cur = this.files.get(`${id}/SKILL.md`)!;
    assert.equal(cur.split(oldText).length - 1, 1, "the patch text must be in the skill exactly once");
    this.patches++;
    this.files.set(`${id}/SKILL.md`, cur.replace(oldText, () => newText).replace(/^version: (\d+)\.(\d+)\.(\d+)/m, (_m, a, b, c) => `version: ${a}.${b}.${Number(c) + 1}`));
  }
  async writeFile(id: string, rel: string, content: string): Promise<void> {
    this.files.set(`${id}/${rel}`, content);
  }
}

/** The fake app. `slow` = the controls that need a long press to answer (each press moves the clock). */
function fakeApp(o: { tool?: boolean; clockStep?: number } = {}) {
  const on = new Set<string>();
  const presses: string[] = [];
  const calls: string[] = [];
  let clock = T0;
  const view = (): ExploreView => ({
    url: `${ORIGIN}/map${on.has("Weather") ? "?weather=on" : ""}`,
    title: "Fleet map",
    viewport: { w: 1280, h: 720 },
    refs: [
      { ref: "e1", role: "button", name: "Weather" },
      { ref: "e2", role: "button", name: "Traffic" },
      { ref: "e3", role: "button", name: "Alerts" },
      ...(on.has("Alerts") ? [{ ref: "e4", role: "heading", name: "3 alerts" }] : []),
    ],
  });
  let recorded: string[] = [];
  const saved: string[] = [];
  const surface: ObjectiveSurface = {
    look: async () => view(),
    act: async (req) => {
      clock += o.clockStep ?? 1000;
      if (req["kind"] === "navigate") {
        on.clear();
        return { ok: true };
      }
      const name = String(req["text"] ?? "");
      if (!view().refs.some((r) => r.name === name)) return { ok: false, summary: "I cannot find that on the page as it is now" };
      presses.push(name);
      recorded.push(name);
      if (name === "Weather" || name === "Alerts") on.add(name);
      return { ok: true };
    },
    save: async (name, goal) => {
      if (recorded.length === 0 && !goal?.tool) throw new Error("nothing new was recorded since the last saved skill");
      recorded = [];
      saved.push(name);
      return name;
    },
    drop: async () => {
      recorded = [];
    },
  };
  if (o.tool) {
    surface.tool = async (it) => {
      calls.push(it.name);
      if (it.name !== "Traffic") return { why: "it has no command here" };
      const way: ToolWay = { via: "mcp", endpoint: "/mcp", steps: [{ tool: "traffic_now", args: {}, kind: "read" }] };
      return { way, data: { vessels: 4 } };
    };
  }
  return { surface, presses, calls, saved, now: () => clock };
}

const seedWithTool = (): SeedList => ({
  ...SEED,
  items: SEED.items.map((i) => (i.name === "Traffic" ? { ...i, tool: { via: "mcp" as const, endpoint: "/mcp", name: "traffic_now", params: [] } } : i)),
});

async function oneRun(skills: MemSkills, app: ReturnType<typeof fakeApp>, o: { seed: SeedList; limitMs: number; when: number; tests?: Array<{ title: string; status: "working" | "not_working" | "untested"; words: string }>; fresh?: boolean }) {
  const nowIso = new Date(o.when).toISOString();
  if (o.fresh) await startFresh(skills, APP, nowIso);
  const loaded = await loadExplore(skills, APP, nowIso);
  const build = appBuild(o.seed);
  const plan = new ExplorePlan(loaded.journal, loaded.method, { ...(build ? { build } : {}), now: o.when });
  const features = new FeatureList(ORIGIN);
  features.add(await app.surface.look());
  const res = await exploreObjectives({ seed: o.seed, features, surface: app.surface, limitMs: o.limitMs, now: app.now, readyGapMs: 0, plan });
  const saved = await saveRun(skills, APP, loaded, { trail: res.trail, build, nowIso, ...(o.tests ? { tests: o.tests } : {}) });
  return { res, saved, loaded, plan, line: continuedLine(continuedFrom(plan, res.trail, saved), APP.name) };
}

test("D110a: a second exploring run continues from the journal: new skills, new ways for failed items, nothing re-done", async () => {
  const skills = new MemSkills();
  // ---- run 1: no command client; the clock lets two items through
  const a1 = fakeApp();
  const r1 = await oneRun(skills, a1, { seed: seedWithTool(), limitMs: 3500, when: T0 });
  const t1 = (n: string): ItemTrail => r1.res.trail.find((t) => t.name === n)!;
  assert.equal(t1("Weather").outcome, "covered");
  assert.equal(t1("Traffic").outcome, "failed");
  assert.equal(t1("Traffic").way, "click");
  assert.equal(t1("Alerts").outcome, "not_reached");
  assert.match(r1.line, /first time/);
  const id = exploreSkillId(APP);
  assert.equal(id, "explore-fleet-map");
  assert.ok(skills.files.has(`${id}/SKILL.md`) && skills.files.has(`${id}/references/journal.json`));
  const j1 = JSON.parse(skills.files.get(`${id}/references/journal.json`)!);
  assert.equal(j1.runs, 1);
  assert.equal(j1.items[journalKey("ability", "Traffic")].last, "failed");
  assert.deepEqual(j1.items[journalKey("ability", "Traffic")].ways.map((w: { way: string }) => w.way), ["click"]);
  // the review patched the skill: the way that saved a skill is raised and its counts are in the skill's words
  const m1 = parseMethod(skills.files.get(`${id}/SKILL.md`));
  assert.equal(m1.runs, 1);
  assert.equal(m1.ways.find((w) => w.way === "click")!.helped, 1);
  assert.ok(m1.ways.find((w) => w.way === "click")!.wasted >= 1);
  assert.match(skills.files.get(`${id}/SKILL.md`)!, /helped 1/);

  // ---- run 2 (the next day), the app's command is reachable now
  const a2 = fakeApp({ tool: true });
  const r2 = await oneRun(skills, a2, { seed: seedWithTool(), limitMs: 60_000, when: T0 + 86_400_000 });
  // starts with C (not reached), then B by another way; A is never touched
  const order = r2.res.trail.filter((t) => !t.skipped).map((t) => t.name);
  assert.deepEqual(order, ["Alerts", "Traffic"]);
  assert.ok(!a2.presses.includes("Weather"), "A was covered in run 1: no press");
  assert.ok(!a2.presses.includes("Traffic"), "B by click failed in run 1: not pressed again");
  assert.deepEqual(a2.calls, ["Traffic"]);
  const t2 = (n: string): ItemTrail => r2.res.trail.find((t) => t.name === n)!;
  assert.equal(t2("Alerts").outcome, "covered");
  assert.equal(t2("Traffic").outcome, "covered");
  assert.equal(t2("Traffic").way, "tool");
  assert.equal(t2("Weather").skipped, "covered");
  assert.equal(t2("Weather").presses, 0);
  // the closing line counts it
  assert.equal(r2.line.replace(/\(.*\)/, "()"), "Continued from last time: 2 new skills, 1 tried a new way, 1 skipped as already known, 0 still left; the exploring method was updated ().");
  assert.equal(r2.saved.journal.items[journalKey("ability", "Traffic")].ways.length, 2);
  assert.equal(r2.saved.method.runs, 2);

  // ---- run 3: nothing left: everything is skipped, no press, no call
  const a3 = fakeApp({ tool: true });
  const r3 = await oneRun(skills, a3, { seed: seedWithTool(), limitMs: 60_000, when: T0 + 2 * 86_400_000 });
  assert.equal(a3.presses.length, 0);
  assert.equal(a3.calls.length, 0);
  assert.match(r3.line, /^Continued from last time: 0 new skills, 0 tried a new way, 3 skipped as already known, 0 still left/);
});

test("D110a: a failed item is not tried the same way again unless the app changed or 7 days passed; every way twice = gave up", async () => {
  const skills = new MemSkills();
  const seed: SeedList = { ...SEED, items: [item("Traffic")] };
  await oneRun(skills, fakeApp(), { seed, limitMs: 60_000, when: T0 });
  const loaded = await loadExplore(skills, APP, new Date(T0).toISOString());
  const ask = { name: "Traffic", kind: "ability" as const, ways: ["click" as const] };
  const same = new ExplorePlan(loaded.journal, loaded.method, { build: appBuild(seed), now: T0 + 3600_000 }).decide(ask);
  assert.equal(same.action, "skip");
  assert.equal(same.skip, "same_way");
  // the app changed (a new build id): B by click is open again
  const changed = new ExplorePlan(loaded.journal, loaded.method, { build: "other-build", now: T0 + 3600_000 }).decide(ask);
  assert.equal(changed.action, "try");
  assert.deepEqual(changed.ways, ["click"]);
  assert.match(changed.reopened ?? "", /changed/);
  // 7 days later it is open again too
  const later = new ExplorePlan(loaded.journal, loaded.method, { build: appBuild(seed), now: T0 + 7 * 86_400_000 }).decide(ask);
  assert.equal(later.action, "try");
  // the item's own text changed: open again
  const text = new ExplorePlan(loaded.journal, loaded.method, { build: appBuild(seed), now: T0 + 3600_000 }).decide({ ...ask, text: "a new label" });
  assert.equal(text.action, "try");
  // failing the same way again after it re-opened: twice on every way = gave up, and it stays given up until the app changes
  await oneRun(skills, fakeApp(), { seed, limitMs: 60_000, when: T0 + 8 * 86_400_000 });
  const l2 = await loadExplore(skills, APP, new Date(T0 + 9 * 86_400_000).toISOString());
  assert.equal(l2.journal.items[journalKey("ability", "Traffic")].gave_up, true);
  const p = new ExplorePlan(l2.journal, l2.method, { build: appBuild(seed), now: T0 + 9 * 86_400_000 }).decide(ask);
  assert.equal(p.skip, "gave_up");
  assert.equal(new ExplorePlan(l2.journal, l2.method, { build: "x", now: T0 + 9 * 86_400_000 }).decide(ask).action, "try");
});

test("D110a: a covered item is left alone unless its skill's test now fails; a failed test run re-opens it (same way allowed once more)", async () => {
  const skills = new MemSkills();
  const seed: SeedList = { ...SEED, items: [item("Weather")] };
  const r1 = await oneRun(skills, fakeApp(), { seed, limitMs: 60_000, when: T0, tests: [{ title: "Fleet Map: Show weather", status: "not_working", words: "not working yet: the layer did not show" }] });
  const j = r1.saved.journal.items[journalKey("ability", "Weather")]!;
  assert.equal(j.last, "failed");
  assert.equal(j.ways[0]!.test_failed, true);
  const loaded = await loadExplore(skills, APP, new Date(T0).toISOString());
  const plan = new ExplorePlan(loaded.journal, loaded.method, { now: T0 + 1000 });
  const d = plan.decide({ name: "Weather", kind: "ability", ways: ["click"] });
  assert.equal(d.action, "try");
  assert.deepEqual(d.ways, ["click"]);
  // a covered item whose skill's test run fails now is re-opened
  const covered = recordRun(loaded.journal, [{ name: "Alerts", kind: "ability", way: "click", outcome: "covered", skill: "Show alerts", presses: 1, available: ["click"] }], { nowIso: new Date(T0).toISOString() });
  const known = new Map([[itemKey("Show alerts"), "not_working" as const]]);
  assert.equal(new ExplorePlan(covered, loaded.method, { now: T0, known }).decide({ name: "Alerts", kind: "ability", ways: ["click"] }).reopened, "its skill's test run failed");
  assert.equal(new ExplorePlan(covered, loaded.method, { now: T0 }).decide({ name: "Alerts", kind: "ability", ways: ["click"] }).skip, "covered");
});

test("D110a: the review raises ways that helped, lowers ones that wasted presses, adds skip rules, learns command timeouts; a rollback restores the previous method", async () => {
  const skills = new MemSkills();
  const nowIso = new Date(T0).toISOString();
  // run 1: a first skill
  const first = await loadExplore(skills, APP, nowIso);
  const t1: ItemTrail[] = [
    { name: "Weather", kind: "ability", way: "read", outcome: "covered", skill: "Show weather", presses: 0, available: ["read", "click"] },
    { name: "Traffic", kind: "ability", way: "tool", outcome: "covered", skill: "Show traffic", presses: 0, available: ["tool", "click"] },
  ];
  await saveRun(skills, APP, first, { trail: t1, nowIso });
  const v1 = skills.files.get(`${exploreSkillId(APP)}/SKILL.md`)!;
  assert.match(v1, /^version: 1\.0\.0$/m);
  // run 2: pressing wasted presses; a feature the app refuses; a slow command
  const cur = await loadExplore(skills, APP, nowIso);
  const t2: ItemTrail[] = [
    { name: "Settings", kind: "feature", way: "click", outcome: "left_alone", why: "it opens a key box", presses: 2, available: ["click"] },
    { name: "Radar", kind: "feature", way: "click", outcome: "failed", why: "changed nothing", presses: 5, available: ["click"] },
    { name: "Weather", kind: "ability", way: "read", outcome: "covered", skill: "Show weather", presses: 0, available: ["read", "click"] },
  ];
  const saved2 = await saveRun(skills, APP, cur, { trail: t2, nowIso: new Date(T0 + 1000).toISOString(), observed: { "Aircraft in area": 5200 } });
  assert.ok(saved2.changes.some((c) => /skip "Settings"/.test(c)), saved2.changes.join(" | "));
  assert.ok(saved2.changes.some((c) => /Aircraft in area.*10 s/.test(c)), saved2.changes.join(" | "));
  assert.equal(saved2.method.timeouts["Aircraft in area"], 10_000);
  const read = saved2.method.ways.find((w) => w.way === "read")!;
  assert.equal(read.helped, 2);
  assert.equal(saved2.method.ways.map((w) => w.way)[0], "read", "the way that helped twice is first");
  assert.equal(saved2.method.ways.find((w) => w.way === "click")!.wasted, 7);
  assert.ok(saved2.method.skips.some((s) => s.match === "^Settings$"));
  const v2 = skills.files.get(`${exploreSkillId(APP)}/SKILL.md`)!;
  assert.match(v2, /Settings: it opens a key box/);
  assert.match(v2, /Aircraft in area: up to 10 s/);
  assert.match(v2, /^version: 1\.0\.1$/m, "the skill's version went up with the patch");
  // the plan reads the new method: Settings is left alone, with its reason
  const loaded = await loadExplore(skills, APP, nowIso);
  const d = new ExplorePlan(loaded.journal, loaded.method, { now: T0 }).decide({ name: "Settings", kind: "feature", ways: ["click"] });
  assert.equal(d.skip, "left_alone");
  assert.equal(d.skipWhy, "it opens a key box");
  // one step back
  const back = await rollbackExplore(skills, APP, nowIso);
  assert.equal(back.ok, true);
  const after = await loadExplore(skills, APP, nowIso);
  assert.deepEqual(after.method.skips, []);
  assert.deepEqual(after.method.timeouts, {});
  assert.equal(after.method.ways.find((w) => w.way === "read")!.helped, 1, "the method of the run before");
  assert.equal(after.ledger.at(-1)!.op, "safety", "the method that was undone is kept in the ledger first");
  assert.ok(after.ledger.some((e) => e.rolled_back));
  assert.ok(Object.keys(after.journal.items).includes(journalKey("feature", "Radar")), "the journal is not rolled back");
  // nothing more to undo
  assert.equal((await rollbackExplore(skills, APP, nowIso)).ok, false);
});

test("D110a: 'from scratch' clears the journal (and the skip rules it made); the ways that proved themselves stay", async () => {
  const skills = new MemSkills();
  const seed: SeedList = { ...SEED, items: [item("Weather"), item("Traffic")] };
  await oneRun(skills, fakeApp(), { seed, limitMs: 60_000, when: T0 });
  const before = await loadExplore(skills, APP, new Date(T0).toISOString());
  assert.ok(Object.keys(before.journal.items).length >= 2);
  const r = await oneRun(skills, fakeApp(), { seed, limitMs: 60_000, when: T0 + 1000, fresh: true });
  assert.equal(r.loaded.journal.runs, 0, "the run starts with an empty journal");
  assert.ok(r.res.trail.every((t) => !t.skipped), "nothing is skipped as already known");
  assert.ok(r.loaded.method.ways.find((w) => w.way === "click")!.helped >= 1, "the method is kept");
});

test("D110a: tool timeout = twice the time it took while exploring, at least 6 s, at most 30 s", () => {
  assert.equal(learnTimeout(1000), 6000);
  assert.equal(learnTimeout(5200), 10_000);
  assert.equal(learnTimeout(40_000), 30_000);
});

test("D110a: the skill file has no absolute address in its body (origin-relative: only the frontmatter names the origin) and parses back", async () => {
  const skills = new MemSkills();
  await oneRun(skills, fakeApp(), { seed: SEED, limitMs: 60_000, when: T0 });
  const text = skills.files.get(`${exploreSkillId(APP)}/SKILL.md`)!;
  const body = text.split(/^---$/m)[2]!;
  assert.ok(!body.includes(ORIGIN), "no origin in the body");
  assert.match(text, /^explore_method: true$/m);
  assert.ok(!/^learned: true$/m.test(text), "it is not a Learned skill: the learned list never shows it");
  assert.deepEqual(parseMethod(text).ways.map((w) => w.way).sort(), defaultMethod().ways.map((w) => w.way).sort());
  const journal = skills.files.get(`${exploreSkillId(APP)}/references/journal.json`)!;
  assert.ok(!journal.includes(ORIGIN));
});

test("D110a: applyTests marks untested skills and leaves working ones", () => {
  const j = recordRun(
    { v: 1, app: "x", runs: 0, updated_at: "", items: {} },
    [
      { name: "A", kind: "ability", way: "click", outcome: "covered", skill: "Show a", presses: 1, available: ["click"] },
      { name: "B", kind: "ability", way: "click", outcome: "covered", skill: "Show b", presses: 1, available: ["click"] },
    ],
    { nowIso: "2026-12-06T10:00:00Z" },
  );
  const out = applyTests(j, [
    { title: "X: Show a", status: "working", words: "working" },
    { title: "X: Show b", status: "untested", words: "untested: the time was up" },
  ]);
  assert.equal(out.items[journalKey("ability", "A")]!.untested, false);
  assert.equal(out.items[journalKey("ability", "B")]!.untested, true);
  assert.equal(out.items[journalKey("ability", "B")]!.last, "covered");
});

test("D110a: methodPromptText gives the agent the plain steps and what was left (no JSON, no address)", async () => {
  const skills = new MemSkills();
  assert.equal(methodPromptText(await loadExplore(skills, APP, new Date(T0).toISOString())), undefined, "nothing on a first run");
  await oneRun(skills, fakeApp(), { seed: seedWithTool(), limitMs: 3500, when: T0 });
  const text = methodPromptText(await loadExplore(skills, APP, new Date(T0).toISOString()))!;
  assert.match(text, /Ways to reach a feature, in this order/);
  assert.match(text, /Not reached last time: Alerts/);
  assert.match(text, /Failed last time \(try another way\): Traffic/);
  assert.ok(!text.includes("trellis-explore-method") && !text.includes(ORIGIN));
});

// keeps the unused-import linter honest: LoadedExplore is the type loadExplore answers with
const _typeOnly = (l: LoadedExplore): number => l.ledger.length;
void _typeOnly;
void fs;
void os;
void path;
void reviewMethod;

// ---- identical failed attempts fold into one with a count ----

test("C15: three identical explore failures (why differs only by a number) fold into one attempt with n = 3 and the item is given up", () => {
  let j = { v: 1 as const, app: "x", runs: 0, updated_at: "", items: {} } as Parameters<typeof recordRun>[0];
  const whys = ["no reaction after 3 presses", "no reaction after 5 presses", "no reaction after 7 presses"];
  whys.forEach((why, i) => {
    j = recordRun(j, [{ name: "Zoom", kind: "feature", way: "click", outcome: "failed", why, presses: 3, available: ["click"] }], { nowIso: `2026-12-0${i + 1}T10:00:00Z` });
  });
  const it = j.items[journalKey("feature", "Zoom")]!;
  assert.equal(it.ways.length, 1, "one attempt, not three");
  assert.equal(it.ways[0]!.n, 3);
  assert.equal(it.ways[0]!.at, "2026-12-03T10:00:00Z", "the newest time");
  assert.equal(it.ways[0]!.run, 3, "the newest run");
  assert.equal(it.ways[0]!.why, "no reaction after 7 presses");
  assert.equal(failedTimes(it.ways, "click"), 3);
  assert.equal(it.gave_up, true, "GAVE_UP_AFTER counts n");
});

test("C15: two failures with different whys stay two attempts", () => {
  let j = { v: 1 as const, app: "x", runs: 0, updated_at: "", items: {} } as Parameters<typeof recordRun>[0];
  for (const why of ["no reaction after 3 presses", "the page showed an error dialog"]) {
    j = recordRun(j, [{ name: "Zoom", kind: "feature", way: "click", outcome: "failed", why, presses: 3, available: ["click"] }], { nowIso: "2026-12-06T10:00:00Z" });
  }
  const it = j.items[journalKey("feature", "Zoom")]!;
  assert.equal(it.ways.length, 2);
  assert.deepEqual(it.ways.map((a) => a.n), [undefined, undefined]);
});

test("C15: foldAttempt folds only identical failed attempts of the same way; covered and test_failed ones are added", () => {
  const base = { at: "t1", run: 1 } as const;
  const ways: Attempt[] = [];
  foldAttempt(ways, { way: "click", outcome: "failed", why: "gone after 3 tries", ...base });
  foldAttempt(ways, { way: "click", outcome: "failed", why: "gone after 9 tries", at: "t2", run: 2 });
  assert.equal(ways.length, 1);
  assert.deepEqual([ways[0]!.n, ways[0]!.at, ways[0]!.run], [2, "t2", 2]);
  foldAttempt(ways, { way: "read", outcome: "failed", why: "gone after 9 tries", at: "t3", run: 3 });
  assert.equal(ways.length, 2, "another way is another attempt");
  foldAttempt(ways, { way: "click", outcome: "failed", why: "gone after 1 tries", at: "t4", run: 4, test_failed: true });
  assert.equal(ways.length, 3, "a test_failed attempt is never folded");
  foldAttempt(ways, { way: "click", outcome: "covered", at: "t5", run: 5 });
  assert.equal(ways.length, 4);
  // the folded one moves to the end and carries the sum of counts
  foldAttempt(ways, { way: "read", outcome: "failed", why: "gone after 2 tries", at: "t6", run: 6, n: 2 });
  assert.equal(ways.length, 4);
  assert.deepEqual([ways[3]!.way, ways[3]!.n], ["read", 3]);
  assert.equal(failedTimes(ways, "click"), 3, "n=2 plus the test_failed one");
});

test("K1: continuedLine mentions kept clean working skills in plain words when present", () => {
  const base = { firstTime: false, newSkills: 1, newWay: 0, alreadyKnown: 2, left: 0, changes: [], version: 2 };
  assert.equal(continuedLine(base, "World map"), "Continued from last time: 1 new skill, 0 tried a new way, 2 skipped as already known, 0 still left; the exploring method stayed the same.");
  assert.match(continuedLine({ ...base, kept: 2 }, "World map"), /2 working skills kept as-is/);
});

test("K1: continuedFrom counts kept items from trail (not as newSkills) so continuedLine reports them", () => {
  const nowIso = "2026-12-06T10:00:00Z";
  const method = defaultMethod();
  const prior = recordRun(
    emptyJournal("World map", nowIso),
    [{ name: "Weather", kind: "ability", way: "click", outcome: "covered", presses: 1 }],
    { nowIso },
  );
  const plan = new ExplorePlan(prior, method, { now: T0 });
  const trail: ItemTrail[] = [
    { name: "Traffic", kind: "ability", way: "click", outcome: "covered", presses: 1 },
    { name: "Cloud layer", kind: "ability", way: "click", outcome: "covered", presses: 1, kept: true },
    { name: "Grid", kind: "feature", way: "click", outcome: "covered", presses: 1, kept: true },
  ];
  const journal = recordRun(prior, trail, { nowIso });
  const saved: SavedRun = { journal, method, changes: [], version: 2, first: false };
  const c = continuedFrom(plan, trail, saved);
  assert.equal(c.kept, 2);
  assert.equal(c.newSkills, 1);
  assert.match(continuedLine(c, "World map"), /2 working skills kept as-is/);
});
