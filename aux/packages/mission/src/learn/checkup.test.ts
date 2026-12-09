// D102 (Kheira v1.0.4): the skill check-up the agent runs when the owner asks ("check my skills", "tidy my skills"): skills filed under a
// bare address are refiled under the app's name, duplicates are merged (the kept one is the working one; the other's name stays as an
// alias), every safe old skill gets one test run and a status, unsafe ones are never run, and one plain summary says all of it.
// Fake skills, a fake page, an in-memory store: no app is named in the code under test.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSkillText, checkupSkills, deriveGoal, LearnService, skillId } from "./index.ts";
import { FixturePane, LAYOUT_A, MemStore } from "./fixture.test-util.ts";
import type { LearnedApp, LearnedSkillData, LearnStep, LearnTarget } from "./types.ts";

const settle = { settleMs: 0, sleep: async () => {} };
const ORIGIN = "http://maps.test:8080";
const OTHER = "http://other.test:9000";
const APP: LearnedApp = { name: "World map", origin: ORIGIN };
const BARE: LearnedApp = { name: "maps.test:8080", origin: ORIGIN };

const tgt = (name: string, role = "button"): LearnTarget => ({ role, name, point: { x: 10, y: 10 }, vw: 1280, vh: 720 });
const click1 = (name: string, role = "button"): LearnStep => ({ kind: "click", target: tgt(name, role) });
const CLOUD: LearnStep[] = [click1("Layers"), click1("Cloud layer", "option")];

async function put(store: MemStore, app: LearnedApp, name: string, steps: LearnStep[], extra: Partial<LearnedSkillData> = {}): Promise<string> {
  const data: LearnedSkillData = { v: 1, app, name, start_url: `${app.origin}/world`, steps, goal: deriveGoal(name, steps), ...extra };
  const id = skillId(app, name);
  await store.create(id, buildSkillText(data));
  return id;
}

/** The owner's old skills: a good one, its copy under the bare address, an unsafe one, a broken one, and one of an app that is not open. */
async function oldSkills() {
  const store = new MemStore();
  const pane = new FixturePane(LAYOUT_A, "World map");
  const svc = new LearnService({ panes: pane, store, ...settle });
  const ids = {
    cloud: await put(store, APP, "show cloud layer", CLOUD),
    copy: await put(store, BARE, "show the cloud layer", CLOUD),
    unsafe: await put(store, APP, "save my view", [click1("Layers"), click1("Save settings")]),
    broken: await put(store, APP, "show gone thing", [click1("Layers"), click1("Gone button", "option")]),
    far: await put(store, { name: "other.test:9000", origin: OTHER }, "open the menu", [click1("Menu")]),
  };
  return { store, pane, svc, ids };
}
const open = [{ pane_id: "p1", origin: ORIGIN, name: "World map" }];

test("'check my skills' refiles bare-address skills, merges duplicates with an alias, test-runs safe old skills and marks them, and answers one plain summary", async () => {
  const { store, pane, svc, ids } = await oldSkills();
  const r = await checkupSkills(svc, { panes: open });

  // (1) refiled under the app's name
  assert.deepEqual(r.refiled.map((x) => [x.from, x.to]), [["maps.test:8080: show the cloud layer", "World map: show the cloud layer"]]);
  // (2) the copy is merged into the working one, and its name is kept as an alias
  assert.deepEqual(r.merged.map((m) => [m.kept, m.dropped, m.alias]), [["World map: show cloud layer", "World map: show the cloud layer", "show the cloud layer"]]);
  assert.ok(store.archived.has(ids.copy), "the copy leaves the active list (it stays in the archive: nothing is deleted)");
  assert.ok(!store.archived.has(ids.cloud));
  assert.match(store.files.get(ids.cloud)!, /Also called: show the cloud layer/);
  assert.equal((await svc.find("show the cloud layer")).info.id, ids.cloud, "the alias finds the kept skill");
  assert.deepEqual((await svc.get(ids.cloud)).data.aliases, ["show the cloud layer"]);
  // (3) safe skills got one test run and a status; unsafe ones were never run
  assert.equal((await svc.get(ids.cloud)).data.test?.status, "working");
  assert.equal((await svc.get(ids.broken)).data.test?.status, "not_working");
  assert.deepEqual(r.working.map((x) => x.title), ["World map: show cloud layer"]);
  assert.equal(r.notWorking.length, 1);
  assert.equal(r.notWorking[0]!.title, "World map: show gone thing");
  assert.match(r.notWorking[0]!.reason, /Step 2/);
  assert.deepEqual(r.unsafe.map((x) => x.title), ["World map: save my view"]);
  assert.deepEqual(r.handOver, [], "a skill with no end state to confirm is never handed to the agent for a repair (D97)");
  assert.equal(svc.repairing("p1"), undefined);
  assert.equal(pane.clicked.includes("Save settings"), false, "the unsafe skill's button was never clicked");
  assert.equal((await svc.get(ids.unsafe)).data.test?.status, "untested");
  // the skill of an app that is not open: not tested, and the answer says which app to open
  assert.deepEqual(r.needOpen, ["other.test:9000"]);
  assert.equal((await svc.get(ids.far)).data.test, undefined, "an app that is not open is not marked");
  // nothing was deleted: the unsafe, the broken and the far skill are all still listed
  const left = (await svc.list()).map((s) => s.id).sort();
  assert.deepEqual(left, [ids.broken, ids.cloud, ids.far, ids.unsafe].sort());
  // one plain summary
  const s = r.summary;
  assert.match(s, /Refiled 1/);
  assert.match(s, /World map: show the cloud layer/);
  assert.match(s, /Merged 1/);
  assert.match(s, /show the cloud layer/);
  assert.match(s, /Working \(1\)/);
  assert.match(s, /Not working yet \(1\)/);
  assert.match(s, /Step 2/);
  assert.match(s, /Not tested because .*change something \(1\)/);
  assert.match(s, /Open other\.test:9000/);
  assert.match(s, /Nothing was deleted/);
  assert.ok(!/pane_|origin|json|steps_version/i.test(s), s);
});

test("a second check-up has nothing to refile or merge and does not test-run a skill that worked a moment ago", async () => {
  const { svc, pane } = await oldSkills();
  await checkupSkills(svc, { panes: open });
  pane.clicked = [];
  pane.actions = [];
  pane.navigated = [];
  const r = await checkupSkills(svc, { panes: open });
  assert.deepEqual(r.refiled, []);
  assert.deepEqual(r.merged, []);
  assert.deepEqual(pane.clicked, ["Layers"], "only the broken skill is tried again (it stops at its second step); the working one is not run again");
  assert.equal(pane.navigated.length, 1);
  assert.deepEqual(r.working.map((x) => x.title), ["World map: show cloud layer"]);
});

test("a bare-address skill takes the app's name from a skill of the same app, with no pane open", async () => {
  const { svc, store, ids } = await oldSkills();
  const r = await checkupSkills(svc, { panes: [] });
  assert.equal(r.refiled.length, 1, "the name is known from the other skills of the app");
  assert.ok(store.files.get(ids.copy)!.includes('app_name: "World map"'));
  assert.deepEqual(r.needOpen.sort(), ["World map", "other.test:9000"]);
  assert.equal(r.working.length, 0);
});

test("a bare address nobody can name stays as it is and is said so", async () => {
  const store = new MemStore();
  const svc = new LearnService({ panes: new FixturePane(LAYOUT_A, "World map"), store, ...settle });
  await put(store, { name: "other.test:9000", origin: OTHER }, "open the menu", [click1("Menu")]);
  const r = await checkupSkills(svc, { panes: [] });
  assert.deepEqual(r.refiled, []);
  assert.deepEqual(r.notRefiled, ["other.test:9000: open the menu"]);
  assert.match(r.summary, /could not be filed under an app name/i);
});

test("different skills are not merged: other target, or opposite end state", async () => {
  const store = new MemStore();
  const svc = new LearnService({ panes: new FixturePane(LAYOUT_A, "World map"), store, ...settle });
  await put(store, APP, "show cloud layer", CLOUD);
  await put(store, APP, "show traffic layer", [click1("Layers"), click1("Traffic layer", "option")]);
  const on: LearnStep[] = [click1("PANEL"), click1("X: OFF")];
  await put(store, APP, "turn x on", on);
  await put(store, APP, "turn x off", [click1("PANEL"), click1("X: ON")]);
  const r = await checkupSkills(svc, { panes: open, merge: false });
  assert.deepEqual(r.merged, []);
  const r2 = await checkupSkills(svc, { panes: open });
  assert.deepEqual(r2.merged, []);
  assert.equal((await svc.list()).length, 4);
});

test("duplicates by near-same steps (different words in the name) merge, and the working copy is the one kept", async () => {
  const store = new MemStore();
  const pane = new FixturePane(LAYOUT_A, "World map");
  const svc = new LearnService({ panes: pane, store, ...settle });
  // the first copy is broken (its last target is gone), the second is the same path through a target that exists
  const bad = await put(store, APP, "go to the clouds", [click1("Layers"), click1("Cloud layerz", "option")]);
  const good = await put(store, APP, "clouds on", CLOUD);
  const same = await put(store, APP, "Search and fly to a place", [click1("Layers"), click1("Cloud layer", "option"), click1("Layers")]);
  const near = await put(store, APP, "Search for a place and fly to it", [click1("Layers"), click1("Cloud layer", "option"), click1("Layers")]);
  const r = await checkupSkills(svc, { panes: open });
  const kept = new Set((await svc.list()).map((s) => s.id));
  assert.ok(kept.has(same) !== kept.has(near), "one of the two named copies is left");
  assert.equal(r.merged.length, 1, JSON.stringify(r.merged));
  assert.ok(r.merged[0]!.alias.length > 0);
  // the broken one is not the same skill as the good one (different steps), so both stay
  assert.ok(kept.has(bad) && kept.has(good));
});

test("one app only: other apps' skills are left alone", async () => {
  const { svc, ids } = await oldSkills();
  const r = await checkupSkills(svc, { panes: open, app: "world map" });
  assert.equal(r.scope, "World map");
  assert.equal((await svc.get(ids.far)).data.test, undefined);
  assert.deepEqual(r.needOpen, []);
});

test("the test pass stops when its time is up and says which skills were not reached", async () => {
  const { svc } = await oldSkills();
  let t = 0;
  const r = await checkupSkills(svc, { panes: open, totalMs: 1, now: () => (t += 5) });
  assert.ok(r.timeUp.length > 0, "something was left for the next time");
  assert.match(r.summary, /ran out of time/i);
});

// C14 (docs/78-v110-design.md 5.4 point 2): a held skill (it failed the same way twice) is still test-run by the check-up, because
// that is how a hold clears, but at most once a day with the same skill text.
test("C14: the check-up test-runs a held skill at most once a day with the same hash", async () => {
  const store = new MemStore();
  const pane = new FixturePane(LAYOUT_A, "World map");
  let clock = Date.parse("2026-12-09T08:00:00Z");
  const brokenId = skillId(APP, "show gone thing");
  const heldSince = new Date(clock - 3_600_000).toISOString();
  const svc = new LearnService({ panes: pane, store, ...settle, now: () => new Date(clock), health: (id) => (id === brokenId ? { held_since: heldSince, hold_fp: "abcabcabcabc", error_text: "Gone button not found" } : undefined) });
  await put(store, APP, "show gone thing", [click1("Layers"), click1("Gone button", "option")]);
  const runs = (): number => pane.actions.length;
  const first = await checkupSkills(svc, { panes: open, merge: false, now: () => clock });
  assert.ok(runs() > 0, "the first check-up of the day test-runs it (that is how a hold clears)");
  assert.equal(first.onHold, undefined);
  const after1 = runs();
  clock += 3_600_000;
  const second = await checkupSkills(svc, { panes: open, merge: false, now: () => clock });
  assert.equal(runs(), after1, "not again the same day");
  assert.deepEqual(second.onHold, ["World map: show gone thing"]);
  assert.match(second.summary, /Held, already tested today \(1; each failed the same way twice\): "World map: show gone thing"\. I test them again tomorrow, or as soon as they change\./);
  clock += 24 * 3_600_000;
  await checkupSkills(svc, { panes: open, merge: false, now: () => clock });
  assert.ok(runs() > after1, "the next day it is tested again");
  assert.equal(store.archived.size, 0, "nothing is deleted");
});
