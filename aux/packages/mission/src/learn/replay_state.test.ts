// D94 (Kheira v1.0.4): a learned skill looks at the screen first. Fake page with a Data layers panel and a Live flights
// switch; the same recorded steps must work whether the panel is open or closed and the switch on or off.
import assert from "node:assert/strict";
import { test } from "node:test";
import http from "node:http";
import { replaySkill } from "./replay.ts";
import { deriveGoal } from "./goal.ts";
import { buildSkillText, parseSkillText } from "./skillfile.ts";
import { handleLearnHttp, LearnService } from "./index.ts";
import { MemStore } from "./fixture.test-util.ts";
import type { ExecAction, ExecResult, LearnGoal, LearnPanePort, LearnStep, LearnTarget, PaneRef, PaneView } from "./types.ts";

const tgt = (name: string, role = "button", on?: boolean): LearnTarget => ({ role, name, point: { x: 10, y: 10 }, vw: 1000, vh: 800, ...(on === undefined ? {} : { on }) });
const click = (name: string, role = "button", on?: boolean): LearnStep => ({ kind: "click", target: tgt(name, role, on) });

// the recorded list from the owner's report: open the panel, flip the switch, close the panel
const STEPS: LearnStep[] = [click("DATA LAYERS"), click("Live Flights: OFF"), click("DATA LAYERS")];

class Fake implements LearnPanePort {
  clicks: string[] = [];
  /** the page does not react to the switch when stuck */
  stuck = false;
  /** the panel closes when the switch is flipped (the toggle leaves the screen) */
  closeOnFlip = false;
  open: boolean;
  live: boolean;
  flavour: "text" | "aria";
  constructor(open: boolean, live: boolean, flavour: "text" | "aria" = "text") {
    this.open = open;
    this.live = live;
    this.flavour = flavour;
  }
  async view(): Promise<PaneView> {
    const refs: PaneRef[] = [{ ref: "e1", role: "button", name: "DATA LAYERS" }, { ref: "e9", role: "button", name: "Help" }];
    if (this.open) {
      if (this.flavour === "text") refs.push({ ref: "e2", role: "button", name: `Live Flights: ${this.live ? "ON" : "OFF"}` });
      else refs.push({ ref: "e2", role: "button", name: "Live Flights", pressed: this.live });
    }
    return { url: "http://x.test/", title: "t", viewport: { w: 1000, h: 800 }, refs };
  }
  app() {
    return { name: "x", origin: "http://x.test" };
  }
  async exec(_p: string, a: ExecAction): Promise<ExecResult> {
    if (a.kind !== "click") return { ok: true };
    this.clicks.push(a.text ?? "?");
    if (a.ref === "e1") this.open = !this.open;
    if (a.ref === "e2" && !this.stuck) this.live = !this.live;
    if (a.ref === "e2" && this.closeOnFlip) this.open = false;
    return { ok: true };
  }
}

const skill = (steps: LearnStep[]) => ({ id: "s", title: "Flights: Turn on live flight", data: { v: 1 as const, app: { name: "x", origin: "http://x.test" }, name: "turn on live flight", start_url: "http://x.test/", steps } });
const run = (p: Fake, steps: LearnStep[] = STEPS) => replaySkill(p, "p1", skill(steps), { as: "agent", settleMs: 0, sleep: async () => {} });

test("D94: panel closed, switch off: the recorded steps run as before (open, flip, close)", async () => {
  const p = new Fake(false, false);
  const r = await run(p);
  assert.equal(r.status, "done");
  assert.deepEqual(p.clicks, ["DATA LAYERS", "Live Flights: OFF", "DATA LAYERS"]);
  assert.equal(p.live, true);
  assert.equal(p.open, false);
});

test("D94: the layers panel is already open: the opener is skipped (not clicked shut) and the panel is left as it was", async () => {
  const p = new Fake(true, false);
  const r = await run(p);
  assert.equal(r.status, "done", r.message);
  assert.deepEqual(p.clicks, ["Live Flights: OFF"]);
  assert.equal(p.live, true);
  assert.equal(p.open, true);
  assert.match(r.steps[0]!.note ?? "", /already open/);
});

test("D94: the switch is already ON: the run is ok, nothing is clicked, the step says 'already on'", async () => {
  const p = new Fake(true, true);
  const r = await run(p);
  assert.equal(r.status, "done", r.message);
  assert.deepEqual(p.clicks, []);
  assert.equal(r.steps[1]!.ok, true);
  assert.match(r.steps[1]!.note ?? "", /already on/);
});

test("D94: panel closed and the switch is hidden but its end state cannot be seen: opens, finds it already ON, closes again", async () => {
  const p = new Fake(false, true);
  const r = await run(p);
  assert.equal(r.status, "done", r.message);
  assert.deepEqual(p.clicks, ["DATA LAYERS", "DATA LAYERS"]);
  assert.equal(p.live, true);
});

test("D94: a switch that shows an aria pressed state: ON already is done, OFF is clicked and the end state checked", async () => {
  const steps = [click("DATA LAYERS"), click("Live Flights", "button", false), click("DATA LAYERS")];
  const on = new Fake(true, true, "aria");
  assert.equal((await run(on, steps)).status, "done");
  assert.deepEqual(on.clicks, []);
  const off = new Fake(true, false, "aria");
  const r = await run(off, steps);
  assert.equal(r.status, "done", r.message);
  assert.deepEqual(off.clicks, ["Live Flights"]);
  assert.equal(off.live, true);
});

test("D94: after the click the end state must show: a stuck switch fails in plain words", async () => {
  const p = new Fake(true, false);
  p.stuck = true;
  const r = await run(p);
  assert.equal(r.status, "needs_agent");
  assert.match(r.message, /Step 2/);
  assert.match(r.message, /Live Flights: OFF/);
  assert.match(r.message, /Live Flights: ON/);
  assert.match(r.message, /still/);
});

test("D94: a missing target hands over to the agent naming the step and what the page shows", async () => {
  const p = new Fake(false, false);
  const r = await run(p, [click("Export report")]);
  assert.equal(r.status, "needs_agent");
  assert.deepEqual(p.clicks, []);
  assert.match(r.message, /^Step 1: Export report not found/);
  assert.match(r.message, /page shows/i);
  assert.match(r.message, /DATA LAYERS/);
});

test("D94: a plain click whose next target is also visible is NOT skipped when there is no closer and the next is no switch (no guessing)", async () => {
  const p = new Fake(true, false);
  const r = await run(p, [click("Help"), click("DATA LAYERS")]);
  assert.equal(r.status, "done");
  assert.deepEqual(p.clicks, ["Help", "DATA LAYERS"]);
});

test("D94 rework: a skill recorded without the closing click: panel already open, the opener is skipped too", async () => {
  const steps = [click("DATA LAYERS"), click("Live Flights: OFF")];
  const open = new Fake(true, false);
  const r = await run(open, steps);
  assert.equal(r.status, "done", r.message);
  assert.deepEqual(open.clicks, ["Live Flights: OFF"]);
  assert.equal(open.live, true);
  assert.equal(open.open, true);
  assert.match(r.steps[0]!.note ?? "", /already open/);
  // panel closed: opened as recorded
  const shut = new Fake(false, false);
  assert.equal((await run(shut, steps)).status, "done");
  assert.deepEqual(shut.clicks, ["DATA LAYERS", "Live Flights: OFF"]);
  assert.equal(shut.live, true);
});

test("D94 rework: a button whose name only ends in on/off ('Session', 'Icon') is not a switch", async () => {
  const { switchLabels } = await import("./goal.ts");
  for (const n of ["Session", "Person", "Icon", "Button", "Turn on", "Turn off", "Live Flights: OFF", "Sound ON", "Wifi - Off"]) {
    const sw = switchLabels(n);
    assert.equal(sw !== null, ["Live Flights: OFF", "Sound ON", "Wifi - Off"].includes(n), n);
  }
  assert.equal(switchLabels("Live Flights: OFF")?.end, "Live Flights: ON");
  class Page extends Fake {
    async view(): Promise<PaneView> {
      return { url: "http://x.test/", title: "t", viewport: { w: 1000, h: 800 }, refs: [{ ref: "e5", role: "button", name: "Session" }] };
    }
  }
  const p = new Page(false, false);
  const r = await run(p, [click("Session")]);
  assert.equal(r.status, "done", r.message);
  assert.deepEqual(p.clicks, ["Session"]);
  assert.equal(r.confirmed, undefined);
});

test("D94 rework: a click that closes the panel is done but the end state is NOT reported as confirmed", async () => {
  const p = new Fake(true, false);
  p.closeOnFlip = true;
  const r = await run(p, [click("DATA LAYERS"), click("Live Flights: OFF")]);
  assert.equal(r.status, "done", r.message);
  assert.deepEqual(p.clicks, ["Live Flights: OFF"]);
  assert.equal(r.confirmed, undefined);
  assert.doesNotMatch(r.message, /Confirmed/);
  assert.match(r.message, /could not see Live Flights: ON/);
  assert.match(r.steps[1]!.note ?? "", /could not see/);
});

test("D94 rework: a click that closes the panel, then a later step shows the end state: confirmed at the end", async () => {
  const p = new Fake(true, false);
  p.closeOnFlip = true;
  // flipping closes the panel; the last step opens it again and the end state shows
  const r = await run(p, [click("Live Flights: OFF"), click("DATA LAYERS")]);
  assert.equal(r.status, "done", r.message);
  assert.equal(r.confirmed, "Live Flights: ON");
});

test("D94: recording a click on a switch that shows its state keeps whether it was on, so replay can tell", async () => {
  const { Recorder } = await import("./recorder.ts");
  const view: PaneView = { url: "http://x.test/", title: "t", viewport: { w: 1000, h: 800 }, refs: [{ ref: "e1", role: "switch", name: "Live Flights", box: { x: 0, y: 0, w: 50, h: 20 }, checked: true }] };
  const port: LearnPanePort = { view: async () => view, app: () => ({ name: "x", origin: "http://x.test" }), exec: async () => ({ ok: true }) };
  const rec = new Recorder(port, "p1");
  await rec.begin();
  await rec.feed([{ type: "down", x: 10, y: 10, button: "left", clicks: 1 }]);
  const steps = await rec.finish();
  assert.equal(steps.length, 1);
  assert.equal((steps[0] as { target: LearnTarget }).target.on, true);
});

// ---- D94 addition: the skill keeps its goal and end state; a step that cannot be matched hands over to the agent

test("D94: the goal is worked out at record time from the last switch step (label flip)", () => {
  const g = deriveGoal("Turn on live flight", STEPS);
  assert.equal(g.text, "Turn on live flight");
  assert.equal(g.end?.label, "Live Flights: ON");
  assert.equal(g.end?.state, "on");
});

test("D94: the goal for a switch that only has an on/off state names the state", () => {
  const g = deriveGoal("Turn off sound", [click("Sound", "switch", true)]);
  assert.equal(g.end?.state, "off");
  assert.match(g.end?.label ?? "", /Sound/);
  assert.match(g.end?.label ?? "", /off/i);
});

test("D94: a skill with no switch has a goal in words and no end state", () => {
  const g = deriveGoal("Open reports", [click("Reports")]);
  assert.deepEqual(g, { text: "Open reports" });
});

test("D94: the goal is saved in the skill file (in words and in the machine block) and read back", () => {
  const data = { v: 1 as const, app: { name: "x", origin: "http://x.test" }, name: "turn on live flight", start_url: "http://x.test/", steps: STEPS, goal: deriveGoal("turn on live flight", STEPS) };
  const text = buildSkillText(data);
  assert.match(text, /Goal: turn on live flight/);
  assert.match(text, /End state to confirm: "Live Flights: ON"/);
  const back = parseSkillText({ id: "learned-x-turn-on-live-flight", text });
  assert.equal(back?.data.goal?.end?.label, "Live Flights: ON");
});

test("D94: recording a switch click stores the goal with its end state in the saved skill", async () => {
  const store = new MemStore();
  const view: PaneView = { url: "http://x.test/", title: "t", viewport: { w: 1000, h: 800 }, refs: [{ ref: "e2", role: "button", name: "Live Flights: OFF", box: { x: 0, y: 0, w: 100, h: 30 } }] };
  const port: LearnPanePort = { view: async () => view, app: () => ({ name: "x", origin: "http://x.test" }), exec: async () => ({ ok: true }) };
  const svc = new LearnService({ panes: port, store, settleMs: 0, sleep: async () => {}, newId: () => "lr-1" });
  const s = await svc.start({ name: "turn on live flight", pane_id: "p1" });
  await svc.events(s.id, [{ type: "down", x: 10, y: 10, button: "left", clicks: 1 }]);
  const out = await svc.stop(s.id);
  assert.ok(out.skill);
  const text = [...store.files.values()][0]!;
  const back = parseSkillText({ id: "x", text });
  assert.equal(back?.data.goal?.end?.label, "Live Flights: ON");
});

test("D94: the run result is the confirmed end state (already on, and after a click)", async () => {
  const already = await run(new Fake(true, true));
  assert.equal(already.status, "done");
  assert.equal(already.confirmed, "Live Flights: ON");
  assert.match(already.message, /Live Flights: ON/);
  const clicked = await run(new Fake(true, false));
  assert.equal(clicked.confirmed, "Live Flights: ON");
});

test("D94: needs_agent carries the goal, the failed step and what the page shows instead (structure: role and name, no picture)", async () => {
  const p = new Fake(false, false);
  const goal: LearnGoal = { text: "Turn on live flight", end: { name: "Live Flights", label: "Live Flights: ON", state: "on" } };
  const sk = skill([click("Export report")]);
  const r = await replaySkill(p, "p1", { ...sk, data: { ...sk.data, goal } }, { as: "agent", settleMs: 0, sleep: async () => {} });
  assert.equal(r.status, "needs_agent");
  assert.equal(r.goal, "Turn on live flight");
  assert.equal(r.end_state, "Live Flights: ON");
  assert.equal(r.failed_step?.index, 0);
  assert.match(r.failed_step?.text ?? "", /Export report/);
  assert.ok(r.page?.includes('button "DATA LAYERS"'));
  assert.match(r.message, /Goal: Turn on live flight/);
  assert.match(r.message, /Live Flights: ON/);
  assert.match(r.message, /pane_snapshot/);
  assert.match(r.message, /pane_act/);
  assert.equal(r.confirmed, undefined);
  assert.deepEqual(p.clicks, []);
});

test("D94: an old skill without a stored goal still gets one when the run hands over", async () => {
  const p = new Fake(false, false);
  const r = await run(p, [click("DATA LAYERS"), click("Live Flights: OFF"), click("Nothing here")]);
  assert.equal(r.status, "needs_agent");
  assert.equal(r.goal, "turn on live flight");
  assert.equal(r.end_state, "Live Flights: ON");
  assert.equal(r.confirmed, "Live Flights: ON"); // the switch step was reached and confirmed before the later step failed
});

test("D94: POST /mission/api/learn/run returns needs_agent with the goal for the chat path to hand to the agent", async () => {
  const store = new MemStore();
  const sk = skill([click("Export report")]);
  const data = { ...sk.data, goal: { text: "Turn on live flight", end: { name: "Live Flights", label: "Live Flights: ON", state: "on" as const } } };
  store.files.set("learned-x-turn-on-live-flight", buildSkillText(data));
  const svc = new LearnService({ panes: new Fake(false, false), store, settleMs: 0, sleep: async () => {} });
  const srv = http.createServer((req, res) => void handleLearnHttp(svc, req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}/mission/api/learn`;
    const r = await fetch(`${base}/run`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "turn on live flight", pane_id: "p1", as: "agent" }) });
    assert.equal(r.status, 200);
    const body = (await r.json()) as { status: string; goal?: string; end_state?: string; page?: string[] };
    assert.equal(body.status, "needs_agent");
    assert.equal(body.goal, "Turn on live flight");
    assert.equal(body.end_state, "Live Flights: ON");
    assert.ok(body.page?.length);
  } finally {
    srv.close();
  }
});
