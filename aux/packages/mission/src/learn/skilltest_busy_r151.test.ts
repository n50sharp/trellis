// R151 (CHANGELOG, found 7 Dec on Ryzen): the test runs of the click skills exploring saved ran at the same time on ONE pane (the chat's
// post-explore pass and the new-skill trials), the pane answered "another pane.act is running on this pane" and the collision was stored as
// "not working yet". Test runs of skills on one pane go one after another, and a busy pane is never a failure of the skill.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSkillText, deriveGoal, LearnService, skillId } from "./index.ts";
import { FixturePane, LAYOUT_A, MemStore } from "./fixture.test-util.ts";
import type { ExecAction, ExecResult, LearnedSkillData, LearnStep, LearnTarget } from "./types.ts";

const ORIGIN = "http://maps.test:8080";
const APP = { name: "World map", origin: ORIGIN };
const BUSY = "another pane.act is running on this pane";
const settle = { settleMs: 0, sleep: async () => {} };

const tgt = (name: string): LearnTarget => ({ role: "button", name, point: { x: 10, y: 10 }, vw: 1280, vh: 720 });
const click = (name: string): LearnStep => ({ kind: "click", target: tgt(name) });

async function save(store: MemStore, name: string, steps: LearnStep[]): Promise<string> {
  const data: LearnedSkillData = { v: 1, app: APP, name, start_url: `${ORIGIN}/world`, steps, goal: deriveGoal(name, steps) };
  const id = skillId(APP, name);
  await store.create(id, buildSkillText(data));
  return id;
}

/** Like the real pane controller: one act at a time on a pane; a second one at the same moment is refused with the busy words. */
class OneActPane extends FixturePane {
  inFlight = 0;
  maxInFlight = 0;
  busyAnswers = 0;
  /** the first N acts are refused as busy (something else holds the pane) */
  busyFirst = 0;
  /** every act is refused as busy */
  alwaysBusy = false;
  override async exec(p: string, a: ExecAction, as: Parameters<FixturePane["exec"]>[2]): Promise<ExecResult> {
    if (this.alwaysBusy || this.busyFirst > 0 || this.inFlight > 0) {
      if (this.busyFirst > 0) this.busyFirst--;
      this.busyAnswers++;
      return { ok: false, error: BUSY };
    }
    this.inFlight++;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    try {
      await new Promise((r) => setTimeout(r, 5)); // an act takes a moment
      return await super.exec(p, a, as);
    } finally {
      this.inFlight--;
    }
  }
}

test("R151: two click skills saved by one explore are tested one at a time on the pane and both end working", async () => {
  const store = new MemStore();
  const pane = new OneActPane(LAYOUT_A);
  const svc = new LearnService({ panes: pane, store, ...settle });
  const a = await save(store, "show cloud layer", [click("Layers"), click("Cloud layer")]);
  const b = await save(store, "show cloud layer again", [click("Layers"), click("Cloud layer")]);
  // the post-explore pass and the new-skill trials start their runs at the same moment
  const [ta, tb] = await Promise.all([svc.verify(a, "p1"), svc.verify(b, "p1")]);
  assert.equal(pane.maxInFlight, 1, "one act at a time");
  assert.equal(pane.busyAnswers, 0, "the second run waited for the first, it never met a busy pane");
  assert.equal(ta.status, "working", ta.reason);
  assert.equal(tb.status, "working", tb.reason);
  assert.match(store.files.get(a)!, /Test run: working/);
  assert.match(store.files.get(b)!, /Test run: working/);
});

test("R151: a pane that is busy for a moment is waited for: the run is tried again and ends working", async () => {
  const store = new MemStore();
  const pane = new OneActPane(LAYOUT_A);
  pane.busyFirst = 2;
  const svc = new LearnService({ panes: pane, store, ...settle });
  const a = await save(store, "show cloud layer", [click("Layers"), click("Cloud layer")]);
  const t = await svc.verify(a, "p1");
  assert.equal(t.status, "working", t.reason);
  assert.ok(pane.busyAnswers >= 1);
});

test("R151: a busy pane is never stored as 'not working yet': the skill stays untested with a plain reason", async () => {
  const store = new MemStore();
  const pane = new OneActPane(LAYOUT_A);
  pane.alwaysBusy = true;
  const svc = new LearnService({ panes: pane, store, ...settle });
  const a = await save(store, "show cloud layer", [click("Layers"), click("Cloud layer")]);
  const t = await svc.verify(a, "p1");
  assert.equal(t.status, "untested", t.reason);
  assert.match(t.reason ?? "", /busy/);
  assert.ok(!/another pane\.act/.test(t.reason ?? ""), "no tool words");
  assert.ok(!/Test run: not working/.test(store.files.get(a)!), "nothing stored as a failure");
  const [info] = await svc.list();
  assert.ok(!(info!.test_words ?? "").startsWith("not working"), info!.test_words);
  // a real failure on a free pane is still a failure
  pane.alwaysBusy = false;
  pane.elements = LAYOUT_A.filter((e) => e.name !== "Cloud layer");
  const bad = await svc.verify(a, "p1");
  assert.equal(bad.status, "not_working");
});
