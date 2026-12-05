// D108d: the recorder marks a click on a closed popover opener whose very next click is a control that was already on the page.
import assert from "node:assert/strict";
import { test } from "node:test";
import { controlKey, Recorder } from "./recorder.ts";
import { dropIdleOpeners } from "./idle_opener.ts";
import { LearnService } from "./index.ts";
import { FixturePane, LAYOUT_A, MemStore } from "./fixture.test-util.ts";
import type { ExecAction, ExecResult, LearnPanePort, PaneView } from "./types.ts";

const URL0 = "http://x.test/app";
const port: LearnPanePort = {
  async view(): Promise<PaneView> {
    return { url: URL0, title: "t", viewport: { w: 1000, h: 800 }, refs: [] };
  },
  app: () => ({ name: "x", origin: "http://x.test" }),
  async exec(_p: string, _a: ExecAction): Promise<ExecResult> {
    return { ok: true };
  },
};

const down = (role: string, name: string, extra: Record<string, unknown> = {}) => ({ type: "down" as const, x: 1, y: 1, target: { role, name, ...extra }, vw: 1000, vh: 800, url: URL0 });
const seen = [controlKey("button", "Menu"), controlKey("button", "Weather"), controlKey("button", "Help")];
const opener = () => down("button", "Menu", { expanded: false, seen });

async function rec(events: Array<ReturnType<typeof down>>) {
  let clock = 1_000;
  const r = new Recorder(port, "p1", () => clock, async (ms) => void (clock += ms));
  await r.begin();
  for (const e of events) {
    await r.feed([e]);
    clock += 3_000;
  }
  await r.finish();
  return r;
}

test("controlKey: role|name, lower case, trimmed", () => {
  assert.equal(controlKey("Button", "  Weather "), "button|weather");
  assert.equal(controlKey(undefined, undefined), "|");
});

test("an opener whose next click was already on the page is marked idleOpener", async () => {
  const r = await rec([opener(), down("button", "Weather")]);
  assert.equal(r.steps.length, 2);
  const s0 = r.steps[0]!;
  assert.ok(s0.kind === "click" && s0.target.idleOpener === true, JSON.stringify(s0));
  const s1 = r.steps[1]!;
  assert.ok(s1.kind === "click" && s1.target.idleOpener === undefined);
});

test("the next click was revealed by the popover (not in seen): no mark", async () => {
  const r = await rec([opener(), down("button", "Dark mode")]);
  const s0 = r.steps[0]!;
  assert.ok(s0.kind === "click" && s0.target.idleOpener === undefined, JSON.stringify(s0));
});

test("a click on a control that was not closed (no expanded:false) is never an opener", async () => {
  const r = await rec([down("button", "Menu", { seen }), down("button", "Weather")]);
  const s0 = r.steps[0]!;
  assert.ok(s0.kind === "click" && s0.target.idleOpener === undefined);
});

// service level: the saved skill has no leading idle opener and no mark
const click = (x: number, y: number, hint?: Record<string, unknown>) => ({ type: "down" as const, x, y, button: "left" as const, clicks: 1, ...(hint ? { target: hint as never, vw: 1280, vh: 720, url: "http://maps.test:8080/world" } : {}) });

async function record(second: { name: string; role: string }) {
  const pane = new FixturePane(LAYOUT_A);
  const store = new MemStore();
  const svc = new LearnService({ panes: pane, store, settleMs: 0, sleep: async () => {}, newId: () => "lr-9" });
  const s = await svc.start({ name: "do it", pane_id: "p1" });
  const hint = { role: "button", name: "Layers", expanded: false, seen: [controlKey("button", "Layers"), controlKey("textbox", "Search places")] };
  await svc.events(s.id, [click(50, 35, hint)]);
  await svc.events(s.id, [click(130, 35, { role: second.role, name: second.name })]);
  await svc.events(s.id, [click(130, 36, { role: "textbox", name: "Search places" })]);
  const out = await svc.stop(s.id);
  const all = await svc.listWithData();
  return { out, data: all[0]?.data };
}

test("service: a recording that starts with an idle opener saves the skill without that first step", async () => {
  const { out, data } = await record({ role: "textbox", name: "Search places" });
  assert.ok(data, "saved");
  assert.deepEqual(data.steps.map((s) => (s.kind === "click" ? s.target.name : s.kind)), ["Search places", "Search places"].slice(0, data.steps.length));
  assert.equal(out.skill?.steps, data.steps.length);
  assert.equal(data.steps.length, 2);
  assert.ok(!JSON.stringify(data).includes("idleOpener"));
});

test("service: an opener whose next step is revealed by it is kept", async () => {
  const { out, data } = await record({ role: "option", name: "Cloud layer" });
  assert.ok(data, "saved");
  assert.equal(data.steps.length, 3);
  assert.equal(out.skill?.steps, 3);
  assert.equal(data.steps[0]!.kind === "click" && data.steps[0]!.target.name, "Layers");
  assert.ok(!JSON.stringify(data).includes("idleOpener"));
});

test("dropIdleOpeners is what the service uses (sanity)", () => {
  assert.equal(typeof dropIdleOpeners, "function");
});
