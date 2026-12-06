// R141: every new skill is test-run right away, one at a time, before the planner or an agent is offered it; one that could change something
// is only marked, never run; nothing runs while the node is busy; a skill whose app is not open waits for a pane of it; near-copies of the
// tested app are merged into the working one. Real LearnService over an in-memory store and a fixture page.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSkillText, deriveGoal, LearnService, skillId } from "./index.ts";
import { createSkillTrials, neverTried, trialOrder, TRIAL_NOT_ANSWERING } from "./trials.ts";
import { FixturePane, LAYOUT_A, MemStore } from "./fixture.test-util.ts";
import type { LearnedApp, LearnedSkillData, LearnStep, LearnTarget } from "./types.ts";

const settle = { settleMs: 0, sleep: async () => {} };
const ORIGIN = "http://maps.test:8080";
const APP: LearnedApp = { name: "World map", origin: ORIGIN };
const tgt = (name: string, role = "button"): LearnTarget => ({ role, name, point: { x: 10, y: 10 }, vw: 1280, vh: 720 });
const click1 = (name: string, role = "button"): LearnStep => ({ kind: "click", target: tgt(name, role) });

async function put(store: MemStore, name: string, steps: LearnStep[], extra: Partial<LearnedSkillData> = {}): Promise<string> {
  const data: LearnedSkillData = { v: 1, app: APP, name, start_url: `${ORIGIN}/world`, steps, goal: deriveGoal(name, steps), ...extra };
  const id = skillId(APP, name);
  await store.create(id, buildSkillText(data));
  return id;
}

function rig() {
  const store = new MemStore();
  const pane = new FixturePane(LAYOUT_A, "World map");
  const svc = new LearnService({ panes: pane, store, ...settle });
  let open = [{ pane_id: "p1", origin: ORIGIN }];
  let busy = false;
  let t = 0;
  const order: string[] = [];
  const trials = createSkillTrials({
    service: svc,
    panes: () => open,
    busy: () => busy,
    now: () => t,
    around: async (_p, _o, run) => {
      const r = await run();
      return r;
    },
    audit: (_k, p) => void order.push(String(p.skill)),
  });
  return { store, pane, svc, trials, order, setOpen: (v: typeof open) => (open = v), setBusy: (v: boolean) => (busy = v), advance: (ms: number) => (t += ms) };
}

test("R141: a new safe skill is test-run right away and becomes working; one that could change data is only marked, never clicked", async () => {
  const r = rig();
  const cloud = await put(r.store, "show cloud layer", [click1("Layers"), click1("Cloud layer", "option")]);
  const save = await put(r.store, "save my view", [click1("Layers"), click1("Save settings")]);
  const round = await r.trials.tick();
  assert.ok(round);
  assert.deepEqual(round.tested.map((x) => [x.skill, x.result.status]), [[cloud, "working"]]);
  assert.deepEqual(round.marked, ["World map: save my view"]);
  assert.equal((await r.svc.get(cloud)).data.test?.status, "working");
  assert.match((await r.svc.get(save)).data.test?.reason ?? "", /^may change data/);
  assert.equal(r.pane.clicked.includes("Save settings"), false, "the unsafe skill's button was never clicked");
  // nothing new: the next tick does nothing (no run again)
  assert.equal(await r.trials.tick(), undefined);
});

test("R141: tests run one at a time, read-only ones first; nothing runs while the node is busy, and it goes on after", async () => {
  const r = rig();
  const clicks = await put(r.store, "show cloud layer", [click1("Layers"), click1("Cloud layer", "option")]);
  const address = await put(r.store, "open the world page", [{ kind: "navigate", url: `${ORIGIN}/world` }]);
  r.setBusy(true);
  assert.equal(await r.trials.tick(), undefined, "a mission step runs here: no test run");
  r.setBusy(false);
  const round = await r.trials.tick();
  assert.deepEqual(round?.tested.map((x) => x.skill), [address, clicks], "the address-only skill first, then the clicks, one after the other");
  assert.deepEqual(r.order, [address, clicks]);
  // the order rule itself
  assert.deepEqual(trialOrder({ v: 1, app: APP, name: "x", start_url: "", steps: [], tool: { steps: [{ kind: "read", tool: "list" }] } } as LearnedSkillData), [0, 0]);
  assert.equal(neverTried(undefined), true);
  assert.equal(neverTried({ status: "untested", reason: "may change data (x)" }), false);
  assert.equal(neverTried({ status: "working" }), false);
});

test("R141: a skill whose app is not open waits, and is tested once a pane of its app opens", async () => {
  const r = rig();
  r.setOpen([]);
  const id = await put(r.store, "show cloud layer", [click1("Layers"), click1("Cloud layer", "option")]);
  assert.equal(await r.trials.tick(), undefined);
  assert.equal((await r.svc.get(id)).data.test, undefined, "not marked: it waits");
  r.setOpen([{ pane_id: "p1", origin: ORIGIN }]);
  const round = await r.trials.tick();
  assert.deepEqual(round?.tested.map((x) => x.result.status), ["working"]);
});

test("R141: an app that does not answer leaves the skill untested (not 'not working'); a new save is looked at on the next tick", async () => {
  const r = rig();
  const id = await put(r.store, "show cloud layer", [click1("Layers"), click1("Cloud layer", "option")]);
  const real = r.pane.exec.bind(r.pane);
  r.pane.exec = async (p, a, as) => (a.kind === "navigate" ? { ok: false, error: "connection refused" } : real(p, a, as));
  const round = await r.trials.tick();
  assert.equal(round?.tested[0]?.result.status, "untested");
  assert.equal((await r.svc.get(id)).data.test?.reason, TRIAL_NOT_ANSWERING);
  r.trials.saved();
  assert.equal(await r.trials.tick(), undefined, "it is not tried again until the open apps change");
});

test("R141: after a test run, near-copies of that app are merged into the working one", async () => {
  const r = rig();
  const good = await put(r.store, "show cloud layer", [click1("Layers"), click1("Cloud layer", "option")]);
  const copy = await put(r.store, "display the cloud layers", [click1("Layers"), click1("Cloud layer", "option"), click1("Gone button")], { test: { status: "not_working", reason: "Step 3 gone", at: "2026-12-06T00:00:00Z" } });
  const round = await r.trials.tick();
  assert.deepEqual(round?.merged.map((m) => [m.kept, m.dropped]), [["World map: show cloud layer", "World map: display the cloud layers"]]);
  assert.ok(r.store.archived.has(copy));
  assert.ok(!r.store.archived.has(good));
  assert.ok([...r.store.extra.keys()].some((k) => k === `${good}/references/merged-${copy}.json`), "the copy's steps are kept with the skill that stays");
});
