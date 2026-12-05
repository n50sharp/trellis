// D95 (Kheira v1.0.4): a learned skill uses the app's direct way (an address setting) first; clicks are the fallback.
// Fake app: its Live Flights switch also changes a hash parameter (flights=1) and the app reads that parameter back.
import assert from "node:assert/strict";
import { test } from "node:test";
import { replaySkill } from "./replay.ts";
import { applyDirect, directChange } from "./direct.ts";
import { buildSkillText, parseSkillText } from "./skillfile.ts";
import { LearnService } from "./index.ts";
import { MemStore } from "./fixture.test-util.ts";
import type { DirectWay, ExecAction, ExecResult, LearnPanePort, LearnStep, LearnTarget, PaneRef, PaneView } from "./types.ts";

const START = "http://x.test/app?view=a&zoom=3#pane=left&flights=0";
const tgt = (name: string, role = "button"): LearnTarget => ({ role, name, point: { x: 10, y: 10 }, vw: 1000, vh: 800 });
const click = (name: string): LearnStep => ({ kind: "click", target: tgt(name) });
const STEPS: LearnStep[] = [click("DATA LAYERS"), click("Live Flights: OFF"), click("DATA LAYERS")];
const WAY: DirectWay = { in: "hash", key: "flights", value: "1", prefix: "#" };

class Fake implements LearnPanePort {
  url: string;
  clicks: string[] = [];
  navigated: string[] = [];
  open: boolean;
  live = false;
  /** the app does not read the address parameter (a direct way that no longer works) */
  ignoreAddress = false;
  /** the switch does not react to a click */
  stuck = false;
  /** the app reloads on an address change and shows the panel closed */
  closeOnNav = false;
  constructor(open: boolean, url = START) {
    this.open = open;
    this.url = url;
    this.live = /[#&]flights=1(&|$)/.test(url);
  }
  private setFlag(on: boolean): void {
    this.live = on;
    this.url = this.url.replace(/flights=\d/, `flights=${on ? 1 : 0}`);
  }
  async view(): Promise<PaneView> {
    const refs: PaneRef[] = [{ ref: "e1", role: "button", name: "DATA LAYERS" }, { ref: "e9", role: "button", name: "Help" }];
    if (this.open) refs.push({ ref: "e2", role: "button", name: `Live Flights: ${this.live ? "ON" : "OFF"}` });
    return { url: this.url, title: "t", viewport: { w: 1000, h: 800 }, refs };
  }
  app() {
    return { name: "x", origin: "http://x.test" };
  }
  async exec(_p: string, a: ExecAction): Promise<ExecResult> {
    if (a.kind === "navigate") {
      this.navigated.push(a.url);
      this.url = a.url;
      if (!this.ignoreAddress) this.live = /[#&]flights=1(&|$)/.test(a.url);
      if (this.closeOnNav) this.open = false;
      return { ok: true };
    }
    if (a.kind !== "click") return { ok: true };
    this.clicks.push(a.text ?? "?");
    if (a.ref === "e1") this.open = !this.open;
    if (a.ref === "e2" && !this.stuck) this.setFlag(!this.live);
    return { ok: true };
  }
}

const skill = (direct?: DirectWay) => ({
  id: "s",
  title: "Flights: Turn on live flight",
  data: { v: 1 as const, app: { name: "x", origin: "http://x.test" }, name: "turn on live flight", start_url: START, steps: STEPS, ...(direct ? { direct } : {}) },
});
const run = (p: Fake, direct?: DirectWay) => replaySkill(p, "p1", skill(direct), { as: "agent", settleMs: 0, sleep: async () => {} });

test("D95: a skill whose switch changes the address runs by address change, keeps the other parameters, and confirms the end state without clicks", async () => {
  const p = new Fake(true);
  const r = await run(p, WAY);
  assert.equal(r.status, "done", r.message);
  assert.deepEqual(p.clicks, []);
  assert.deepEqual(p.navigated, ["http://x.test/app?view=a&zoom=3#pane=left&flights=1"]);
  assert.equal(r.confirmed, "Live Flights: ON");
  assert.match(r.message, /Confirmed: Live Flights: ON/);
  assert.match(r.message, /address/i);
});

test("D95: a direct way that does not confirm falls back to the steps (and puts the address back first)", async () => {
  const p = new Fake(true);
  p.ignoreAddress = true;
  const r = await run(p, WAY);
  assert.equal(r.status, "done", r.message);
  assert.equal(p.navigated.length, 2);
  assert.equal(p.navigated[1], START);
  assert.deepEqual(p.clicks, ["Live Flights: OFF"]);
  assert.equal(p.live, true);
  assert.equal(r.confirmed, "Live Flights: ON");
});

test("D95: a direct way whose end state is hidden after the change (panel closed) falls back to the steps and still ends confirmed", async () => {
  const p = new Fake(true);
  p.closeOnNav = true;
  const r = await run(p, WAY);
  assert.equal(r.status, "done", r.message);
  assert.deepEqual(p.clicks, ["DATA LAYERS", "Live Flights: OFF", "DATA LAYERS"]);
  assert.equal(p.live, true);
  assert.equal(r.confirmed, "Live Flights: ON");
});

test("D95: the direct way fails and the steps cannot finish either: the agent gets it (needs_agent)", async () => {
  const p = new Fake(true);
  p.ignoreAddress = true;
  p.stuck = true;
  const r = await run(p, WAY);
  assert.equal(r.status, "needs_agent", r.message);
});

test("D95: no direct way: nothing changes (steps run as before, no address change)", async () => {
  const p = new Fake(true);
  const r = await run(p);
  assert.equal(r.status, "done", r.message);
  assert.deepEqual(p.navigated, []);
  assert.deepEqual(p.clicks, ["Live Flights: OFF"]);
});

test("D95: the end state already shows: no address change, no click", async () => {
  const p = new Fake(true, START.replace("flights=0", "flights=1"));
  const r = await run(p, WAY);
  assert.equal(r.status, "done", r.message);
  assert.deepEqual(p.navigated, []);
  assert.deepEqual(p.clicks, []);
  assert.equal(r.confirmed, "Live Flights: ON");
});

test("D95: record keeps the direct way when the switch changed one hash parameter and the end state then showed", async () => {
  const p = new Fake(false);
  const store = new MemStore();
  const svc = new LearnService({ panes: p, store, settleMs: 0, sleep: async () => {}, newId: () => "lr-1" });
  const s = await svc.start({ name: "turn on live flight", pane_id: "p1" });
  const ev = (name: string) => ({ type: "down" as const, x: 1, y: 1, target: { role: "button", name }, vw: 1000, vh: 800, url: p.url });
  await svc.events(s.id, [ev("DATA LAYERS")]);
  p.open = true;
  await svc.events(s.id, [ev("Live Flights: OFF")]);
  p.live = true;
  p.url = p.url.replace("flights=0", "flights=1");
  await svc.events(s.id, [ev("DATA LAYERS")]);
  p.open = false;
  const res = await svc.stop(s.id, true);
  assert.ok(res.skill);
  const got = parseSkillText({ id: res.skill.id, text: [...store.files.values()][0]! });
  assert.deepEqual(got?.data.direct, WAY);
  assert.match([...store.files.values()][0]!, /flights/);
});

test("D95 + R118: directChange returns null when unchanged, path differs, or 4+ keys change; keeps 2-3 keys together", () => {
  assert.equal(directChange(START, START), null);
  assert.equal(directChange(START, "http://x.test/other?view=a&zoom=3#pane=left&flights=1"), null);
  assert.equal(directChange(START, "http://x.test/app?view=b&zoom=4&extra=1#pane=right&flights=1"), null);
  assert.deepEqual(directChange(START, "http://x.test/app?view=b&zoom=3#pane=left&flights=1"), {
    in: "query",
    key: "view",
    value: "b",
    also: [{ in: "hash", key: "flights", value: "1", prefix: "#" }],
  });
});

test("D95: record keeps no direct way when the end state was not confirmed", async () => {
  const p = new Fake(true);
  const store = new MemStore();
  const svc = new LearnService({ panes: p, store, settleMs: 0, sleep: async () => {}, newId: () => "lr-2" });
  const s = await svc.start({ name: "turn on live flight", pane_id: "p1" });
  const ev = (name: string) => ({ type: "down" as const, x: 1, y: 1, target: { role: "button", name }, vw: 1000, vh: 800, url: p.url });
  await svc.events(s.id, [ev("Live Flights: OFF")]);
  // the address changed but the page still shows the switch as it was
  p.url = p.url.replace("flights=0", "flights=1");
  const res = await svc.stop(s.id, true);
  const got = parseSkillText({ id: res.skill!.id, text: [...store.files.values()][0]! });
  assert.equal(got?.data.direct, undefined);
});

test("D95: directChange reads query parameters, new, changed and removed ones, and refuses volatile values", () => {
  assert.deepEqual(directChange("http://x.test/a?m=1", "http://x.test/a?m=1&flights=on"), { in: "query", key: "flights", value: "on" });
  assert.deepEqual(directChange("http://x.test/a?m=1&flights=off", "http://x.test/a?m=1&flights=on"), { in: "query", key: "flights", value: "on" });
  assert.deepEqual(directChange("http://x.test/a?flights=on", "http://x.test/a"), { in: "query", key: "flights", value: null });
  assert.deepEqual(directChange("http://x.test/a", "http://x.test/a#layers=flights"), { in: "hash", key: "layers", value: "flights", prefix: "#" });
  assert.equal(directChange("http://x.test/a", "http://x.test/a?ts=1733300000000"), null);
  assert.equal(directChange("http://x.test/a", "http://x.test/a?session=abc"), null);
});

test("D95: applyDirect changes only its parameter and keeps the rest of the current address", () => {
  assert.equal(applyDirect("http://x.test/app?view=z#pane=right&flights=0&a=b", WAY), "http://x.test/app?view=z#pane=right&flights=1&a=b");
  assert.equal(applyDirect("http://x.test/app?view=z", WAY), "http://x.test/app?view=z#flights=1");
  assert.equal(applyDirect("http://x.test/app?view=z", { in: "query", key: "flights", value: "on" }), "http://x.test/app?view=z&flights=on");
  assert.equal(applyDirect("http://x.test/app?view=z&flights=on#h=1", { in: "query", key: "flights", value: null }), "http://x.test/app?view=z#h=1");
  assert.equal(applyDirect("http://x.test/app#/map", { in: "hash", key: "flights", value: "1", prefix: "#/map?" }), "http://x.test/app#/map?flights=1");
  assert.equal(applyDirect("not a url", WAY), null);
});

test("D95: the skill file keeps the direct way (in the machine steps and in words) and reads it back", () => {
  const data = skill(WAY).data;
  const text = buildSkillText(data);
  assert.match(text, /Direct way/);
  assert.deepEqual(parseSkillText({ id: "s", text: text.replace("name: ", "name: ") })?.data.direct, WAY);
});
