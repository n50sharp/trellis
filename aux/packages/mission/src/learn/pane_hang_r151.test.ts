// R151 / F4 (Chief Engineer review, probe RV-151d): a pane's turn is bounded. A run's limit is only looked at between steps, so an act that never
// answers held the turn, and every later test run on that pane, for the life of the process. The turn ends at the limit + a grace; a late
// answer of the abandoned run changes nothing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSkillText, deriveGoal, LearnService, PANE_NO_ANSWER, skillId, withinBound } from "./index.ts";
import { FixturePane, LAYOUT_A, MemStore } from "./fixture.test-util.ts";
import type { ExecAction, ExecResult, LearnedSkillData, LearnStep, LearnTarget } from "./types.ts";

const ORIGIN = "http://maps.test:8080";
const APP = { name: "World map", origin: ORIGIN };
const tgt = (name: string): LearnTarget => ({ role: "button", name, point: { x: 10, y: 10 }, vw: 1280, vh: 720 });
const click = (name: string): LearnStep => ({ kind: "click", target: tgt(name) });
const later = (ms = 3): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function save(store: MemStore, name: string): Promise<string> {
  const steps = [click("Layers"), click("Cloud layer")];
  const data: LearnedSkillData = { v: 1, app: APP, name, start_url: `${ORIGIN}/world`, steps, goal: deriveGoal(name, steps) };
  const id = skillId(APP, name);
  await store.create(id, buildSkillText(data));
  return id;
}

/** The act with this number (1 = the start address, 2 = the first click) never answers until `answerLate()`. */
class HangPane extends FixturePane {
  calls = 0;
  hangAt = 2;
  private late: (() => void) | undefined;
  // the pane queue is per process: every test uses its own pane id, so the app is open on any of them
  override app(_paneId: string): { name: string; origin: string } | null {
    return super.app("p1");
  }
  override async exec(p: string, a: ExecAction, as: Parameters<FixturePane["exec"]>[2]): Promise<ExecResult> {
    if (++this.calls === this.hangAt) {
      await new Promise<void>((r) => (this.late = r));
      return super.exec(p, a, as);
    }
    return super.exec(p, a, as);
  }
  answerLate(): void {
    this.late?.();
  }
}

test("R151 F4: an act that never answers gives the pane up at the limit + grace: the run is untested, the next run on the pane goes ahead", async () => {
  const store = new MemStore();
  const pane = new HangPane(LAYOUT_A);
  const svc = new LearnService({ panes: pane, store, settleMs: 0, sleep: async () => {}, turnGraceMs: 50 });
  const a = await save(store, "show cloud layer");
  const b = await save(store, "show cloud layer again");
  const first = svc.verify(a, "hang1", { limitMs: 100 });
  const second = svc.verify(b, "hang1", { limitMs: 2000 });
  const [ta, tb] = await Promise.race([Promise.all([first, second]), later(3000).then(() => assert.fail("STILL WAITING: a hung act holds the pane's turn"))]);
  assert.equal(ta.status, "untested", ta.reason);
  assert.equal(ta.reason, PANE_NO_ANSWER);
  assert.ok(!/Test run: not working/.test(store.files.get(a)!), "an unanswered pane is not stored as a failure");
  assert.equal(tb.status, "working", tb.reason);
});

test("R151 F4: what the abandoned run answers later cannot overwrite a newer result or touch the pane again", async () => {
  const store = new MemStore();
  const pane = new HangPane(LAYOUT_A);
  const svc = new LearnService({ panes: pane, store, settleMs: 0, sleep: async () => {}, turnGraceMs: 30 });
  const a = await save(store, "show cloud layer");
  const ta = await svc.verify(a, "hang2", { limitMs: 60 });
  assert.equal(ta.reason, PANE_NO_ANSWER);
  const tb = await svc.verify(a, "hang2", { limitMs: 2000 }); // the same skill again: a newer result, working
  assert.equal(tb.status, "working", tb.reason);
  const calls = pane.calls;
  const file = store.files.get(a)!;
  assert.match(file, /Test run: working/);
  pane.answerLate(); // the hung click comes back long after
  await later(50);
  assert.equal(pane.calls, calls, "the abandoned run does not go on to its next step");
  assert.equal(store.files.get(a), file, "and the stored result is still the newer one");
  assert.equal((await svc.list())[0]!.test?.status, "working");
});

test("R151 F4: withinBound: the answer comes through in time, a late one is dropped, a failure passes on, the timer is not left running", async () => {
  assert.equal(await withinBound(1000, async () => "ok", () => "late"), "ok");
  let aborted = false;
  const r = await withinBound(20, (gone) => new Promise<string>((res) => gone.addEventListener("abort", () => ((aborted = true), setTimeout(() => res("too late"), 5)))), () => "expired");
  assert.equal(r, "expired");
  assert.ok(aborted, "the run is told to stop");
  await assert.rejects(withinBound(1000, async () => Promise.reject(new Error("boom")), () => "x"), /boom/);
});
