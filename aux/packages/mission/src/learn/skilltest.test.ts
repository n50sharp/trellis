// D96 (Kheira v1.0.4): every saved skill gets ONE test run: working (goal met), not working yet (plain reason) or untested (unsafe).
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSkillText, deriveGoal, LearnService, skillId, type RecInputEvent } from "./index.ts";
import { testWords, unsafeReason } from "./skilltest.ts";
import { FixturePane, LAYOUT_A, MemStore } from "./fixture.test-util.ts";
import type { ExecAction, ExecResult, LearnedSkillData, LearnPanePort, LearnStep, LearnTarget, PaneRef, PaneView } from "./types.ts";

const settle = { settleMs: 0, sleep: async () => {} };
const click = (x: number, y: number): RecInputEvent => ({ type: "down", x, y, button: "left", clicks: 1 });
const ORIGIN = "http://maps.test:8080";
const APP = { name: "World map", origin: ORIGIN };

async function recordCloudLayer() {
  const store = new MemStore();
  const pane = new FixturePane(LAYOUT_A);
  const svc = new LearnService({ panes: pane, store, ...settle, newId: () => "lr-1" });
  const s = await svc.start({ name: "show cloud layer", pane_id: "p1" });
  for (const [x, y] of [[50, 35], [60, 70]] as const) {
    await svc.events(s.id, [click(x, y)]);
    pane.clickAt(x, y);
  }
  await svc.stop(s.id);
  const id = skillId(APP, "show cloud layer");
  return { svc, store, pane, id };
}

const tgt = (name: string, role = "button"): LearnTarget => ({ role, name, point: { x: 10, y: 10 }, vw: 1280, vh: 720 });
const click1 = (name: string): LearnStep => ({ kind: "click", target: tgt(name) });

async function saveData(store: MemStore, name: string, steps: LearnStep[], goalName = name): Promise<{ id: string; data: LearnedSkillData }> {
  const data: LearnedSkillData = { v: 1, app: APP, name, start_url: `${ORIGIN}/world`, steps, goal: deriveGoal(goalName, steps) };
  const id = skillId(APP, name);
  await store.create(id, buildSkillText(data));
  return { id, data };
}

test("a safe recorded skill is test-run from its start address and marked working, saved in the file", async () => {
  const { svc, store, pane, id } = await recordCloudLayer();
  pane.menuOpen = true; // not a fresh page: the run must start from the start address anyway
  pane.clicked = [];
  const t = await svc.verify(id, "p1");
  assert.equal(t.status, "working", t.reason);
  assert.deepEqual(pane.navigated, [`${ORIGIN}/world`]);
  assert.equal(pane.actions[0]!.kind, "navigate", "the fresh start comes first");
  assert.deepEqual(pane.clicked, ["Layers", "Cloud layer"]);
  assert.match(store.files.get(id)!, /Test run: working/);
  const [info] = await svc.list();
  assert.ok(info!.test_words!.startsWith("working"), info!.test_words);
  assert.equal(info!.test?.status, "working");
});

test("a skill whose target is gone is not working yet: step, what was not found, what the page shows; no tool names", async () => {
  const { svc, store, pane, id } = await recordCloudLayer();
  pane.elements = LAYOUT_A.filter((e) => e.name !== "Cloud layer");
  const t = await svc.verify(id, "p1");
  assert.equal(t.status, "not_working");
  const why = t.reason!;
  assert.ok(why.startsWith("Step 2:"), why);
  assert.ok(why.includes("not found"), why);
  assert.ok(why.includes("The page shows"), why);
  assert.ok(!why.includes("pane_snapshot"), why);
  assert.ok(!why.includes("Finish the goal yourself"), why);
  assert.match(store.files.get(id)!, /Test run: not working/);
  assert.ok((await svc.list())[0]!.test_words!.startsWith("not working yet: Step 2:"));
});

test("an unsafe skill is never run: untested, may change data, the pane is not touched", async () => {
  const store = new MemStore();
  const pane = new FixturePane(LAYOUT_A);
  const svc = new LearnService({ panes: pane, store, ...settle });
  const made = [
    await saveData(store, "finish up", [click1("Save order")]),
    await saveData(store, "tidy up", [click1("Layers"), click1("Delete item")]),
    await saveData(store, "add one", [click1("Upload file")]),
    await saveData(store, "log me in", [{ kind: "type", target: tgt("Password", "textbox"), secret: true, chars: 8 }]),
    await saveData(store, "log in two", [{ kind: "type", target: tgt("Password", "textbox"), chars: 8 }]),
  ];
  for (const m of made) {
    const t = await svc.verify(m.id, "p1");
    assert.equal(t.status, "untested", m.id);
    assert.ok(t.reason!.startsWith("may change data"), t.reason);
    assert.match(store.files.get(m.id)!, /Test run: untested/);
  }
  assert.deepEqual(pane.actions, []);
  assert.deepEqual(pane.navigated, []);
  assert.deepEqual(pane.clicked, []);
});

/** A small page with a switch "X: OFF" in a panel; the click flips it unless stuck. */
class SwitchPane implements LearnPanePort {
  url = `${ORIGIN}/world`;
  open = false;
  on = false;
  stuck = false;
  actions: ExecAction[] = [];
  async view(): Promise<PaneView> {
    const refs: PaneRef[] = [{ ref: "e1", role: "button", name: "PANEL" }];
    if (this.open) refs.push({ ref: "e2", role: "button", name: `X: ${this.on ? "ON" : "OFF"}` });
    return { url: this.url, title: "t", viewport: { w: 1280, h: 720 }, refs };
  }
  app() {
    return APP;
  }
  async exec(_p: string, a: ExecAction): Promise<ExecResult> {
    this.actions.push(a);
    if (a.kind === "navigate") this.url = a.url;
    if (a.kind === "click") {
      if (a.ref === "e1") this.open = !this.open;
      if (a.ref === "e2" && !this.stuck) this.on = !this.on;
    }
    return { ok: true };
  }
}

test("end state: a switch that never shows ON is not working; one that shows ON is working", async () => {
  const store = new MemStore();
  const pane = new SwitchPane();
  const svc = new LearnService({ panes: pane, store, ...settle });
  const { id } = await saveData(store, "turn x on", [click1("PANEL"), click1("X: OFF")]);
  pane.stuck = true;
  const bad = await svc.verify(id, "p1");
  assert.equal(bad.status, "not_working", bad.reason);
  assert.ok(bad.reason!.includes("X: ON"), bad.reason);
  pane.stuck = false;
  pane.open = false;
  pane.on = false;
  const good = await svc.verify(id, "p1");
  assert.equal(good.status, "working", good.reason);
  assert.match(store.files.get(id)!, /Test run: working/);
});

/** After a load the controls come in one by one over the first four looks; a click made before that does nothing. */
class LoadingPane extends SwitchPane {
  looks = 0;
  override async view(): Promise<PaneView> {
    this.looks++;
    const v = await super.view();
    const more = ["Part A", "Part B", "Part C", "Part D"].slice(0, Math.min(this.looks, 4));
    return { ...v, refs: [...v.refs, ...more.map((name, i): PaneRef => ({ ref: `p${i + 1}`, role: "button", name }))] };
  }
  override async exec(p: string, a: ExecAction): Promise<ExecResult> {
    if (a.kind === "navigate") {
      this.looks = 0;
      this.open = false;
    }
    if (a.kind === "click" && this.looks < 4) return { ok: true };
    return super.exec(p, a);
  }
}

test("the test run waits for the freshly loaded page to be ready before its first step", async () => {
  const store = new MemStore();
  const pane = new LoadingPane();
  const svc = new LearnService({ panes: pane, store, ...settle });
  const { id } = await saveData(store, "turn x on", [click1("PANEL"), click1("X: OFF")]);
  const t = await svc.verify(id, "p1");
  assert.equal(t.status, "working", t.reason);
});

/** A load shows a first-visit card that swallows every click until Escape is pressed. */
class FirstVisitPane extends SwitchPane {
  card = false;
  readonly hasCard: boolean;
  constructor(hasCard: boolean) {
    super();
    this.hasCard = hasCard;
  }
  override async view(): Promise<PaneView> {
    const v = await super.view();
    if (!this.card) return v;
    const buttons = ["SKIP · ESC", "Don't show this again"].map((name, i): PaneRef => ({ ref: `c${i + 1}`, role: "button", name }));
    return { ...v, refs: [...v.refs, ...buttons] };
  }
  override async exec(p: string, a: ExecAction): Promise<ExecResult> {
    if (a.kind === "navigate") {
      this.card = this.hasCard;
      this.open = false;
      this.on = false;
    }
    if (this.card && a.kind === "key" && a.key === "Escape") this.card = false;
    if (this.card && a.kind === "click") {
      this.actions.push(a);
      return { ok: true };
    }
    return super.exec(p, a);
  }
}

test("the test run closes a first-visit card with Escape before its first step, and sends no key without one", async () => {
  const run = async (hasCard: boolean) => {
    const store = new MemStore();
    const pane = new FirstVisitPane(hasCard);
    const svc = new LearnService({ panes: pane, store, ...settle });
    const { id } = await saveData(store, "turn x on", [click1("PANEL"), click1("X: OFF")]);
    return { t: await svc.verify(id, "p1"), kinds: pane.actions.map((a) => a.kind) };
  };
  const card = await run(true);
  assert.equal(card.t.status, "working", card.t.reason);
  assert.ok(card.kinds.indexOf("key") >= 0 && card.kinds.indexOf("key") < card.kinds.indexOf("click"), card.kinds.join(", "));
  const plain = await run(false);
  assert.equal(plain.t.status, "working", plain.t.reason);
  assert.ok(!plain.kinds.includes("key"), plain.kinds.join(", "));
});

test("a run that is stopped (aborted signal) is not working, a tiny limit leaves it untested, and verify never throws", async () => {
  const a = await recordCloudLayer();
  const ac = new AbortController();
  ac.abort();
  const t = await a.svc.verify(a.id, "p1", { signal: ac.signal });
  assert.equal(t.status, "not_working");
  assert.ok(t.reason && t.reason.length > 0);
  const b = await recordCloudLayer();
  const slow = new LearnService({ panes: b.pane, store: b.store, settleMs: 20, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) });
  const t2 = await slow.verify(b.id, "p1", { limitMs: 1 });
  // R151: time used up before the first step ran says nothing about the skill: untested, never "not working yet"
  assert.equal(t2.status, "untested");
  assert.match(t2.reason ?? "", /time was up/);
  const c = await a.svc.verify("learned-nope", "p1").then(() => "ok", (e: Error) => e.message);
  assert.notEqual(c, "ok"); // an unknown skill is the caller's error, not a test result
});

test("replay: an agent run of a not-working skill gets the note; a working one and an owner run do not", async () => {
  const bad = await recordCloudLayer();
  bad.pane.elements = LAYOUT_A.filter((e) => e.name !== "Cloud layer");
  await bad.svc.verify(bad.id, "p1");
  const ra = await bad.svc.replay("show cloud layer", "p1", "agent");
  assert.ok(ra.message.includes("did not work yet"), ra.message);
  const ro = await bad.svc.replay("show cloud layer", "p1", "owner");
  assert.ok(!ro.message.includes("Note:"), ro.message);

  const good = await recordCloudLayer();
  assert.equal((await good.svc.verify(good.id, "p1")).status, "working");
  const rg = await good.svc.replay("show cloud layer", "p1", "agent");
  assert.ok(!rg.message.includes("Note:"), rg.message);
  const rgo = await good.svc.replay("show cloud layer", "p1", "owner");
  assert.ok(!rgo.message.includes("Note:"), rgo.message);
});

test("unsafeReason and testWords", () => {
  const base = (steps: LearnStep[], name = "go"): LearnedSkillData => ({ v: 1, app: APP, name, start_url: ORIGIN, steps });
  assert.equal(unsafeReason(base([click1("Layers")])), null);
  assert.match(unsafeReason(base([click1("Delete item")]))!, /Delete item.*may change data/);
  assert.match(unsafeReason(base([click1("Layers")], "send the report"))!, /may change data/);
  assert.ok(unsafeReason(base([{ kind: "type", secret: true, chars: 3 }])));
  assert.ok(unsafeReason(base([{ kind: "type", target: tgt("Password", "textbox"), chars: 3 }])));
  assert.equal(testWords(undefined), "untested");
  assert.equal(testWords({ status: "untested" }), "untested");
  assert.equal(testWords({ status: "untested", reason: "may change data" }), "untested: may change data");
  assert.equal(testWords({ status: "working" }), "working");
  assert.equal(testWords({ status: "working", reason: "no end state" }), "working (no end state)");
  assert.equal(testWords({ status: "not_working", reason: "Step 2: x not found" }), "not working yet: Step 2: x not found");
  assert.equal(testWords({ status: "not_working" }), "not working yet");
});

test("R120 / D96: unsafeReason judges verb + object", () => {
  const base = (steps: LearnStep[], name = "go"): LearnedSkillData => ({ v: 1, app: APP, name, start_url: ORIGIN, steps });
  for (const name of ["Reset view", "Clear filter", "Reset zoom", "Clear layer"]) {
    assert.equal(unsafeReason(base([click1(name)])), null, `${name} should be safe`);
  }
  for (const name of ["Reset account", "Delete file", "Send message", "Clear data", "Reset", "Delete view"]) {
    assert.ok(unsafeReason(base([click1(name)])), `${name} should be unsafe`);
  }
});
