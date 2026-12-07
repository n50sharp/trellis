// R151 (follow-up): the app's saved state is kept before a test run and put back after it (site_state.ts). Two test runs on one pane (the arrival
// test, the post-explore pass, the new-skill trials) did keep A, keep B, put back A, put back B: B kept what A had changed and put that back.
// keep -> run -> put back is one turn on the pane now, and the run inside it (LearnService.verify) does not wait for the turn it is in.
import assert from "node:assert/strict";
import { test } from "node:test";
import { aroundOnPane, buildSkillText, deriveGoal, inPaneTurn, LearnService, skillId } from "./index.ts";
import { FixturePane, LAYOUT_A, MemStore } from "./fixture.test-util.ts";
import type { LearnedSkillData, LearnStep, LearnTarget } from "./types.ts";

const ORIGIN = "http://maps.test:8080";
const APP = { name: "World map", origin: ORIGIN };
const tgt = (name: string): LearnTarget => ({ role: "button", name, point: { x: 10, y: 10 }, vw: 1280, vh: 720 });
const click = (name: string): LearnStep => ({ kind: "click", target: tgt(name) });
async function save(store: MemStore, name: string): Promise<string> {
  const steps = [click("Layers"), click("Cloud layer")];
  const data: LearnedSkillData = { v: 1, app: APP, name, start_url: `${ORIGIN}/world`, steps, goal: deriveGoal(name, steps) };
  const id = skillId(APP, name);
  await store.create(id, buildSkillText(data));
  return id;
}
const later = (ms = 3): Promise<void> => new Promise((r) => setTimeout(r, ms));
const keeperLog = (log: string[], who: string) => ({
  keep: async () => void (await later(), log.push(`keep ${who}`)),
  putBack: async () => void (await later(), log.push(`putBack ${who}`)),
});

test("R151: two test runs on one pane keep and put back their own saved state one after the other, and both work", async () => {
  const store = new MemStore();
  const pane = new FixturePane(LAYOUT_A);
  const log: string[] = [];
  const svc = new LearnService({ panes: pane, store, settleMs: 0, sleep: async () => {} });
  const a = await save(store, "show cloud layer");
  const b = await save(store, "show cloud layer again");
  const run = (who: string, id: string) =>
    aroundOnPane("p1", keeperLog(log, who), () => (log.push(`hold ${who}`), () => void log.push(`release ${who}`)), async () => {
      log.push(`run ${who}`);
      return svc.verify(id, "p1"); // verify takes its own turn on the pane: inside this one it must not wait for itself
    });
  const [ta, tb] = await Promise.race([Promise.all([run("A", a), run("B", b)]), later(2000).then(() => assert.fail("deadlock: a run waits for the turn it is in"))]);
  assert.equal(ta.status, "working", ta.reason);
  assert.equal(tb.status, "working", tb.reason);
  assert.deepEqual(log, ["keep A", "hold A", "run A", "release A", "putBack A", "keep B", "hold B", "run B", "release B", "putBack B"]);
});

test("R151: without a turn the same two sequences interleave (the control that shows the test can fail)", async () => {
  const log: string[] = [];
  const seq = async (who: string) => {
    const k = keeperLog(log, who);
    await k.keep();
    await later();
    await k.putBack();
  };
  await Promise.all([seq("A"), seq("B")]);
  assert.deepEqual(log.slice(0, 2), ["keep A", "keep B"]);
});

test("R151: a turn on one pane never holds up another pane; an inner turn on the same pane runs at once; a failed turn frees the pane", async () => {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  const order: string[] = [];
  const first = inPaneTurn("p1", async () => (await gate, order.push("p1 first")));
  const other = await inPaneTurn("p2", async () => (order.push("p2"), "done"));
  assert.equal(other, "done");
  const second = inPaneTurn("p1", async () => void order.push("p1 second"));
  await later(10);
  assert.deepEqual(order, ["p2"], "the second run on p1 waits for the first");
  open();
  await Promise.all([first, second]);
  assert.deepEqual(order, ["p2", "p1 first", "p1 second"]);
  const nested = await inPaneTurn("p1", async () => inPaneTurn("p1", async () => inPaneTurn("p3", async () => inPaneTurn("p1", async () => "inner"))));
  assert.equal(nested, "inner");
  await assert.rejects(inPaneTurn("p1", async () => Promise.reject(new Error("boom"))), /boom/);
  assert.equal(await inPaneTurn("p1", async () => "after the failure"), "after the failure");
});
