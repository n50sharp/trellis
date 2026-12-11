// R152 (Cheng, Ryzen 7 Dec: stage 1 deleted every learned skill, stage 3 exploring still said "Already covered by a working skill, so I left them
// alone: Get earthquakes (by an earlier run) ... and 12 more"): the exploring skill's journal remembers an item as covered, and the plan trusted it
// without asking whether the skill that covers it still exists and works. A fresh start never learned those features again.
// Now "covered" is checked when it is used against the skills saved NOW (so it holds on a minion whose skills the realm removed with no delete
// call there), and "delete all" also forgets the covered items of the apps whose skills it deleted (the exploring method is kept).
// A small fake app, the real exploring pass, the real plan and journal; real LearnService for the delete-all hook.
import assert from "node:assert/strict";
import { test } from "node:test";
import { FeatureList, type ExploreView } from "./explore.ts";
import * as ex from "./explore_skill.ts";
import { ExplorePlan, appBuild, itemKey, journalKey, loadExplore, recordRun, saveRun, type ExploreSkillPort } from "./explore_skill.ts";
import { exploreObjectives, type KnownSkill, type ObjectiveSurface } from "./objective.ts";
import type { SeedItem, SeedList } from "./seed.ts";
import { buildSkillText, deriveGoal, LearnService, skillId } from "./index.ts";
import { FixturePane, LAYOUT_A, MemStore } from "./fixture.test-util.ts";
import type { LearnedApp, LearnedSkillData, LearnStep, LearnTarget } from "./types.ts";

const ORIGIN = "http://quake.test";
const APP = { name: "Quake Map", origin: ORIGIN };
const T0 = Date.parse("2026-12-07T10:00:00Z");
const NOW = new Date(T0).toISOString();

const item = (name: string): SeedItem => ({ name, kind: "read", evidence: [{ source: "route", text: `/${name.toLowerCase()}` }] });
const SEED: SeedList = { app: APP.name, origin: ORIGIN, taken_at: "2026-12-07T09:00:00Z", notes: [], looked: { scripts: 0, tool_lists: 0 }, items: [item("Earthquakes"), item("Launches")] };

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

/** The fake app: two buttons that each show something; every press is counted. */
function fakeApp() {
  const on = new Set<string>();
  const presses: string[] = [];
  let recorded: string[] = [];
  let clock = T0;
  const view = (): ExploreView => ({
    url: `${ORIGIN}/map`,
    title: "Quake map",
    viewport: { w: 1280, h: 720 },
    refs: [
      { ref: "e1", role: "button", name: "Earthquakes" },
      { ref: "e2", role: "button", name: "Launches" },
      ...[...on].map((n, i) => ({ ref: `e${10 + i}`, role: "heading", name: `${n} shown` })),
    ],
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

/** One exploring run the way aux-node/wire_learn.ts wires it: the plan gets the skills saved now (`known`), and so does the pass. */
async function oneRun(skills: MemSkills, when: number, known: readonly KnownSkill[]) {
  const nowIso = new Date(when).toISOString();
  const app = fakeApp();
  const loaded = await loadExplore(skills, APP, nowIso);
  const build = appBuild(SEED);
  const plan = new ExplorePlan(loaded.journal, loaded.method, { ...(build ? { build } : {}), now: when, known: new Map(known.map((k) => [itemKey(k.name), k.status])) });
  const features = new FeatureList(ORIGIN);
  features.add(await app.surface.look());
  const res = await exploreObjectives({ seed: SEED, features, surface: app.surface, limitMs: 600_000, now: app.now, readyGapMs: 0, known, plan });
  const saved = await saveRun(skills, APP, loaded, { trail: res.trail, build, nowIso });
  return { app, res, saved };
}

const covered = (name: string, skill: string | undefined) =>
  recordRun(ex.parseJournal(undefined, APP.name, NOW), [{ name, kind: "ability", way: "click", outcome: "covered", ...(skill ? { skill } : {}), presses: 1, available: ["click"] }], { nowIso: NOW });
const askOf = (name: string) => ({ name, kind: "ability" as const, ways: ["click" as const] });
const planOf = (j: ex.Journal, known?: ReadonlyMap<string, "working" | "not_working" | "untested">) => new ExplorePlan(j, ex.defaultMethod(), { now: T0, ...(known ? { known } : {}) });

test("R152: a covered item counts only while a saved WORKING skill still covers it (checked now)", () => {
  const j = covered("Earthquakes", "Get earthquakes");
  const key = itemKey("Get earthquakes");
  // the skill is gone (deleted): the item is explored again, not listed as covered
  const gone = planOf(j, new Map()).decide(askOf("Earthquakes"));
  assert.equal(gone.action, "try");
  assert.equal(gone.skip, undefined);
  assert.match(gone.reopened ?? "", /no longer saved/);
  // another skill of the app is saved, not this one: still not covered
  assert.equal(planOf(j, new Map([[itemKey("Show launches"), "working" as const]])).decide(askOf("Earthquakes")).action, "try");
  // the skill is saved and works: nothing is pressed; v1.1.2 X4: its own test is run again after the pass (a re-check), no longer just skipped
  const ok = planOf(j, new Map([[key, "working" as const]])).decide(askOf("Earthquakes"));
  assert.equal(ok.action, "recheck");
  assert.equal(ok.recheck, "Get earthquakes");
  // saved but its test run fails, or it was never test-run: not "covered by a working skill"
  assert.match(planOf(j, new Map([[key, "not_working" as const]])).decide(askOf("Earthquakes")).reopened ?? "", /test run failed/);
  assert.equal(planOf(j, new Map([[key, "untested" as const]])).decide(askOf("Earthquakes")).action, "try");
  // a title with the app's name in front still finds it
  assert.equal(planOf(covered("Earthquakes", "Quake Map: Get earthquakes"), new Map([[key, "working" as const]])).decide(askOf("Earthquakes")).action, "recheck");
});

test("R152: an item whose journal entry names no skill ('by an earlier run') is not trusted once the skills are known", () => {
  const j = covered("Earthquakes", undefined);
  assert.equal(planOf(j, new Map()).decide(askOf("Earthquakes")).action, "try");
  assert.equal(planOf(j, new Map([[itemKey("Get earthquakes"), "working" as const]])).decide(askOf("Earthquakes")).action, "try", "the pass then finds the working skill by its objective");
});

test("R152: after every skill is deleted, a feature the journal said was covered is explored again and not listed as covered", async () => {
  const skills = new MemSkills();
  // run 1 saves a skill for each ability
  const r1 = await oneRun(skills, T0, []);
  assert.deepEqual(r1.app.presses.sort(), ["Earthquakes", "Launches"]);
  const j1 = JSON.parse(skills.files.get("explore-quake-map/references/journal.json")!);
  const saved = (["Earthquakes", "Launches"] as const).map((n) => j1.items[journalKey("ability", n)]);
  assert.ok(saved.every((e) => e.last === "covered" && e.skill), "run 1 covered both and named the skill");
  const working: KnownSkill[] = saved.map((e) => ({ name: e.skill as string, status: "working" as const }));

  // run 2, skills still saved and working: nothing is pressed, both are listed as covered (and, v1.1.2 X4, due a re-check of their skill)
  const r2 = await oneRun(skills, T0 + 86_400_000, working);
  assert.deepEqual(r2.app.presses, []);
  assert.deepEqual(r2.res.rechecks.map((r) => r.skill).sort(), working.map((w) => w.name).sort());
  assert.deepEqual(r2.res.alreadyCovered.map((a) => a.name).sort(), ["Earthquakes", "Launches"]);
  assert.match(r2.res.message, /Already covered by a working skill/);

  // run 3, after delete all: the skills are gone, the journal still remembers them. Both are explored again and none is listed as covered.
  const r3 = await oneRun(skills, T0 + 2 * 86_400_000, []);
  assert.deepEqual(r3.app.presses.sort(), ["Earthquakes", "Launches"]);
  assert.deepEqual(r3.res.alreadyCovered, []);
  assert.doesNotMatch(r3.res.message, /Already covered|earlier run/);
  assert.deepEqual(r3.res.saved.sort(), saved.map((e) => e.skill as string).sort(), "the skills are saved again");

  // only one of them is saved again (the other was deleted): that one is left alone, the other is explored
  const r4 = await oneRun(skills, T0 + 3 * 86_400_000, [working[0]!]);
  assert.deepEqual(r4.res.alreadyCovered.map((a) => a.skill), [working[0]!.name]);
  assert.equal(r4.app.presses.length, 1);
  assert.notEqual(r4.app.presses[0], r4.res.alreadyCovered[0]!.name);
});

test("R152: forgetCovered drops the covered items of the journal and keeps the rest of the exploring skill", async () => {
  const skills = new MemSkills();
  await oneRun(skills, T0, []);
  const id = "explore-quake-map";
  // one item that failed, to stay
  const loaded = await loadExplore(skills, APP, NOW);
  const withFail = recordRun(loaded.journal, [{ name: "Tides", kind: "ability", way: "click", outcome: "failed", why: "nothing changed", presses: 1, available: ["click"] }], { nowIso: NOW });
  await skills.writeFile(id, "references/journal.json", JSON.stringify(withFail));
  const method = skills.files.get(`${id}/SKILL.md`);
  const was = Object.values(withFail.items).filter((e) => e.last === "covered").length;
  assert.ok(was >= 2, "both abilities (and the controls they were pressed through) were covered");
  assert.equal(await ex.forgetCovered(skills, APP, NOW), was);
  const after = JSON.parse(skills.files.get(`${id}/references/journal.json`)!);
  assert.deepEqual(Object.keys(after.items), [journalKey("ability", "Tides")]);
  assert.equal(skills.files.get(`${id}/SKILL.md`), method, "the method is untouched");
  assert.equal(await ex.forgetCovered(skills, APP, NOW), 0, "nothing more to forget");
  assert.equal(await ex.forgetCovered(new MemSkills(), APP, NOW), 0, "an app with no exploring skill has nothing to forget");
});

const tgt = (name: string): LearnTarget => ({ role: "button", name, point: { x: 10, y: 10 }, vw: 1280, vh: 720 });
const click1 = (name: string): LearnStep => ({ kind: "click", target: tgt(name) });

test("R152: delete all tells the node which apps lost skills, so their covered items are forgotten (not for a skill that stayed)", async () => {
  const store = new MemStore();
  const A: LearnedApp = { name: "World map", origin: "http://maps.test:8080" };
  const B: LearnedApp = { name: "Other app", origin: "http://other.test" };
  for (const [app, name] of [[A, "show cloud layer"], [B, "show other thing"]] as const) {
    const data: LearnedSkillData = { v: 1, app, name, start_url: `${app.origin}/`, steps: [click1("Layers")], goal: deriveGoal(name, [click1("Layers")]) };
    await store.create(skillId(app, name), buildSkillText(data));
  }
  const told: LearnedApp[][] = [];
  const svc = new LearnService({ panes: new FixturePane(LAYOUT_A), store, settleMs: 0, sleep: async () => {}, backup: async () => "/backup", afterDeleteAll: async (apps) => void told.push(apps) });
  const r = await svc.deleteAll("all");
  assert.equal(r.deleted.length, 2);
  assert.equal(told.length, 1);
  assert.deepEqual(told[0]!.map((a) => a.origin).sort(), [A.origin, B.origin]);

  // a skill that could not be archived stays: its app is not told, as its skill still covers
  const store2 = new MemStore();
  const dataA: LearnedSkillData = { v: 1, app: A, name: "show cloud layer", start_url: `${A.origin}/`, steps: [click1("Layers")], goal: deriveGoal("show cloud layer", [click1("Layers")]) };
  const idA = skillId(A, "show cloud layer");
  await store2.create(idA, buildSkillText(dataA));
  store2.archive = async () => {
    throw new Error("locked");
  };
  const told2: LearnedApp[][] = [];
  const svc2 = new LearnService({ panes: new FixturePane(LAYOUT_A), store: store2, settleMs: 0, sleep: async () => {}, backup: async () => "/backup", afterDeleteAll: async (apps) => void told2.push(apps) });
  const r2 = await svc2.deleteAll("here");
  assert.equal(r2.kept.length, 1);
  assert.deepEqual(told2.flat(), []);
});
