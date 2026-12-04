// D97 (Kheira v1.0.4): when a run returns needs_agent and the agent then reaches the skill's goal another way (its end state shows on
// the page), the agent's pane actions of that turn become the skill's new steps: version + 1, the old steps kept in the skill's folder,
// and the next run takes them. No repair without a confirmed goal, and never from actions that save, send, delete or type passwords.
import assert from "node:assert/strict";
import { test } from "node:test";
import { LearnService, agentEvents, parseSkillText, buildSkillText, deriveGoal } from "./index.ts";
import { MemStore } from "./fixture.test-util.ts";
import type { ExecAction, ExecResult, LearnPanePort, LearnStep, LearnTarget, PaneRef, PaneView, SkillTest } from "./types.ts";

const tgt = (name: string, role = "button", on?: boolean): LearnTarget => ({ role, name, point: { x: 10, y: 10 }, vw: 1000, vh: 800, ...(on === undefined ? {} : { on }) });
const click = (name: string, role = "button", on?: boolean): LearnStep => ({ kind: "click", target: tgt(name, role, on) });

/** The page changed since the skill was recorded: the switch is now called "All flights: OFF" (it was "Live Flights: OFF"). */
class Page implements LearnPanePort {
  label = "All flights";
  open = false;
  flights = false;
  weather = false;
  clicks: string[] = [];
  /** the switch is an aria switch ("Flights", pressed) instead of a label ending in ON/OFF */
  aria = false;
  async view(): Promise<PaneView> {
    const refs: PaneRef[] = [
      { ref: "e1", role: "button", name: "DATA LAYERS", box: { x: 0, y: 0, w: 100, h: 30 } },
      { ref: "e9", role: "button", name: "Help", box: { x: 0, y: 40, w: 100, h: 30 } },
      { ref: "e8", role: "button", name: "Save settings", box: { x: 0, y: 80, w: 100, h: 30 } },
    ];
    if (this.open) {
      if (this.aria) refs.push({ ref: "e2", role: "button", name: this.label, pressed: this.flights, box: { x: 0, y: 120, w: 100, h: 30 } });
      else refs.push({ ref: "e2", role: "button", name: `${this.label}: ${this.flights ? "ON" : "OFF"}`, box: { x: 0, y: 120, w: 100, h: 30 } });
      refs.push({ ref: "e3", role: "button", name: `Weather: ${this.weather ? "ON" : "OFF"}`, box: { x: 0, y: 160, w: 100, h: 30 } });
    }
    return { url: "http://x.test/", title: "t", viewport: { w: 1000, h: 800 }, refs };
  }
  app(paneId: string) {
    return paneId === "p1" ? { name: "x", origin: "http://x.test" } : null;
  }
  async exec(_p: string, a: ExecAction): Promise<ExecResult> {
    if (a.kind !== "click") return { ok: true };
    const v = await this.view();
    const el = v.refs.find((r) => (a.ref ? r.ref === a.ref : r.name === a.text));
    if (!el) return { ok: false, error: "not found" };
    this.clicks.push(el.name);
    if (el.ref === "e1") this.open = !this.open;
    if (el.ref === "e2") this.flights = !this.flights;
    if (el.ref === "e3") this.weather = !this.weather;
    return { ok: true };
  }
}

const OLD_STEPS: LearnStep[] = [click("DATA LAYERS"), click("Live Flights: OFF"), click("DATA LAYERS")];
const NAME = "turn on live flight";

async function setup(o: { steps?: LearnStep[]; test?: SkillTest; page?: Page; now?: () => Date; noGoal?: boolean } = {}) {
  const store = new MemStore();
  const page = o.page ?? new Page();
  const steps = o.steps ?? OLD_STEPS;
  const data = { v: 1 as const, app: { name: "Flights app", origin: "http://x.test" }, name: NAME, start_url: "http://x.test/", steps, ...(o.noGoal ? {} : { goal: deriveGoal(NAME, steps) }), ...(o.test ? { test: o.test } : {}) };
  await store.create("learned-x", buildSkillText(data));
  const svc = new LearnService({ panes: page, store, settleMs: 0, sleep: async () => {}, ...(o.now ? { now: o.now } : {}) });
  const before = [...store.files.values()][0]!;
  return { store, page, svc, before, id: "learned-x" };
}

/** What the agent does through pane_act: look, act, and the learn wiring tells the service what was done. */
async function agentClick(page: Page, svc: LearnService, text: string): Promise<string | undefined> {
  const view = await page.view();
  const req = { kind: "click", text };
  const r = await page.exec("p1", { kind: "click", text });
  assert.equal(r.ok, true);
  return svc.repairAct("p1", agentEvents(req, view));
}

const stored = (s: MemStore, id: string) => parseSkillText({ id, text: s.files.get(id)! })!;

test("D97: a confirmed agent finish rewrites the skill's steps (old version kept) and the next run uses them", async () => {
  const { store, page, svc, id } = await setup();
  const res = await svc.replay(NAME, "p1", "agent");
  assert.equal(res.status, "needs_agent");
  assert.equal(res.failed_step?.index, 1);
  assert.ok(page.open, "the run had opened the panel before it stopped");
  const said = await agentClick(page, svc, "All flights: OFF");
  assert.equal(said, "I updated the skill Flights app: turn on live flight: the page had changed.");
  const now = stored(store, id);
  // the steps the run already did, then what the agent did
  assert.deepEqual(now.data.steps.map((s) => (s.kind === "click" ? s.target.name : s.kind)), ["DATA LAYERS", "All flights: OFF"]);
  assert.equal(now.data.steps_version, 2);
  assert.equal(now.data.goal?.end?.label, "All flights: ON");
  assert.equal(now.data.direct, undefined);
  assert.match(store.files.get(id)!, /Steps version: 2/);
  // the old steps are kept in the skill's folder
  const kept = JSON.parse(store.extra.get(`${id}/references/steps-v1.json`)!) as { version: number; steps: LearnStep[] };
  assert.equal(kept.version, 1);
  assert.deepEqual(kept.steps, OLD_STEPS);
  // the next run (fresh page) takes the new steps
  const p2 = new Page();
  const svc2 = new LearnService({ panes: p2, store, settleMs: 0, sleep: async () => {} });
  const again = await svc2.replay(NAME, "p1", "agent");
  assert.equal(again.status, "done", again.message);
  assert.equal(again.confirmed, "All flights: ON");
  assert.deepEqual(p2.clicks, ["DATA LAYERS", "All flights: OFF"]);
});

test("D97: a second repair keeps version 2 as steps-v2.json and bumps to 3", async () => {
  const { store, page, svc, id } = await setup();
  await svc.replay(NAME, "p1", "agent");
  assert.ok(await agentClick(page, svc, "All flights: OFF"));
  // the page changes again: the switch is now an aria switch
  const p2 = new Page();
  p2.aria = true;
  p2.label = "Flights all";
  const svc2 = new LearnService({ panes: p2, store, settleMs: 0, sleep: async () => {} });
  const r = await svc2.replay(NAME, "p1", "agent");
  assert.equal(r.status, "needs_agent");
  const view = await p2.view();
  await p2.exec("p1", { kind: "click", text: "Flights all" });
  const said = await svc2.repairAct("p1", agentEvents({ kind: "click", text: "Flights all" }, view));
  assert.match(said ?? "", /I updated the skill/);
  assert.equal(stored(store, id).data.steps_version, 3);
  assert.ok(store.extra.has(`${id}/references/steps-v1.json`));
  assert.ok(store.extra.has(`${id}/references/steps-v2.json`));
});

test("D97: no repair without a confirmed goal: the agent did something else", async () => {
  const { store, page, svc, before } = await setup();
  await svc.replay(NAME, "p1", "agent");
  assert.equal(await agentClick(page, svc, "Help"), undefined);
  assert.equal(page.flights, false);
  assert.equal(store.files.get("learned-x"), before);
  assert.equal(store.extra.size, 0);
});

test("D97: no repair when the agent switched on something else (another switch is not the goal)", async () => {
  const { store, page, svc, before } = await setup();
  await svc.replay(NAME, "p1", "agent");
  assert.equal(await agentClick(page, svc, "Weather: OFF"), undefined);
  assert.equal(page.weather, true);
  assert.equal(store.files.get("learned-x"), before);
  assert.equal(store.extra.size, 0);
});

test("D97: a run whose goal was met needs no repair, and a later agent act changes nothing", async () => {
  const page = new Page();
  const { store, svc, before } = await setup({ page, steps: [click("DATA LAYERS"), click("All flights: OFF"), click("DATA LAYERS")] });
  const r = await svc.replay(NAME, "p1", "agent");
  assert.equal(r.status, "done");
  assert.equal(await agentClick(page, svc, "Help"), undefined);
  assert.equal(store.files.get("learned-x"), before);
});

test("D97: an owner's run (not the agent) never arms a repair", async () => {
  const { store, page, svc, before } = await setup();
  const r = await svc.replay(NAME, "p1", "owner");
  assert.equal(r.status, "needs_agent");
  assert.equal(await agentClick(page, svc, "All flights: OFF"), undefined);
  assert.equal(store.files.get("learned-x"), before);
});

test("D97: never repair from actions that save, send or delete (even when the goal shows afterwards)", async () => {
  const { store, page, svc, before } = await setup();
  await svc.replay(NAME, "p1", "agent");
  assert.equal(await agentClick(page, svc, "Save settings"), undefined);
  assert.equal(await agentClick(page, svc, "All flights: OFF"), undefined);
  assert.equal(page.flights, true, "the goal was reached");
  assert.equal(store.files.get("learned-x"), before, "but the skill is left as it was");
  assert.equal(store.extra.size, 0);
});

test("D97: a skill marked not working yet becomes working after a confirmed repair", async () => {
  const at = "2026-12-05T10:00:00.000Z";
  const { store, page, svc, id } = await setup({ test: { status: "not_working", reason: "Step 2: Live Flights: OFF not found on the page", at }, now: () => new Date(at) });
  await svc.replay(NAME, "p1", "agent");
  assert.match(store.files.get(id)!, /Test run: not working yet/);
  assert.ok(await agentClick(page, svc, "All flights: OFF"));
  const now = stored(store, id);
  assert.equal(now.data.test?.status, "working");
  assert.equal(now.info.test_words?.startsWith("working"), true);
  assert.match(store.files.get(id)!, /Test run: working/);
  assert.doesNotMatch(store.files.get(id)!, /not working yet/);
});

test("D97: a switch that shows its state by aria (no ON/OFF in its name) is repaired too", async () => {
  const page = new Page();
  page.aria = true;
  page.label = "Flights all";
  const steps: LearnStep[] = [click("DATA LAYERS"), click("Live Flights", "button", false), click("DATA LAYERS")];
  const { store, svc, id } = await setup({ page, steps });
  const r = await svc.replay(NAME, "p1", "agent");
  assert.equal(r.status, "needs_agent");
  const said = await agentClick(page, svc, "Flights all");
  assert.match(said ?? "", /I updated the skill/);
  const sw = stored(store, id).data.steps[1]!;
  assert.equal(sw.kind === "click" && sw.target.name, "Flights all");
  assert.equal(sw.kind === "click" && sw.target.on, false);
});

test("D97: a skill with no end state to confirm is never repaired", async () => {
  const { store, page, svc, before } = await setup({ steps: [click("DATA LAYERS"), click("Live Reports"), click("DATA LAYERS")] });
  const r = await svc.replay(NAME, "p1", "agent");
  assert.equal(r.status, "needs_agent");
  assert.equal(await agentClick(page, svc, "All flights: OFF"), undefined);
  assert.equal(store.files.get("learned-x"), before);
});

test("D97: a store that cannot keep the old version makes no repair", async () => {
  const { store, page, svc, before } = await setup();
  (store as { writeFile?: unknown }).writeFile = undefined;
  await svc.replay(NAME, "p1", "agent");
  assert.equal(await agentClick(page, svc, "All flights: OFF"), undefined);
  assert.equal(store.files.get("learned-x"), before);
});

test("D97: the repair window ends: acts long after the hand-over change nothing", async () => {
  let t = Date.parse("2026-12-05T10:00:00.000Z");
  const { store, page, svc, before } = await setup({ now: () => new Date(t) });
  await svc.replay(NAME, "p1", "agent");
  t += 11 * 60_000;
  assert.equal(await agentClick(page, svc, "All flights: OFF"), undefined);
  assert.equal(store.files.get("learned-x"), before);
});

test("D97: a new run of any skill on the pane ends the earlier hand-over", async () => {
  const { store, page, svc, before } = await setup();
  await svc.replay(NAME, "p1", "agent");
  page.open = false;
  await svc.replay("no such thing", "p1", "agent").catch(() => undefined);
  assert.equal(svc.repairing("p1"), undefined);
  assert.equal(store.files.get("learned-x"), before);
});

test("D97: the hand-over tells the agent its steps will be kept when the end state shows", async () => {
  const { svc } = await setup();
  const r = await svc.replay(NAME, "p1", "agent");
  assert.match(r.message, /keep the steps you take/i);
});
