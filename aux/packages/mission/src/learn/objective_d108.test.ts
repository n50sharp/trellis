// D108 (Kheira v1.0.7): approved exploring always explores. A fake app (no app is named anywhere) that
//   - draws its controls late after every fresh load (the first looks show nothing to press),
//   - keeps its "<Layer>: OFF" switches inside a collapsed panel (a fresh load closes it),
//   - changes ONLY the switch's own name when it is pressed ("Weather: OFF" -> "Weather: ON"; the page shows nothing else new).
// The chain under test is the real one: exploreObjectives -> the recorder (agentEvents) -> LearnService.cut -> the D96 test run.
import assert from "node:assert/strict";
import { test } from "node:test";
import { agentEvents, FeatureList, type ExploreView } from "./explore.ts";
import { LearnService } from "./index.ts";
import { MemStore } from "./fixture.test-util.ts";
import { deriveCheck, evaluateCheck, exploreObjectives, type KnownSkill, type ObjectiveSurface } from "./objective.ts";
import type { SeedList } from "./seed.ts";
import type { ExecAction, ExecResult, LearnPanePort, PaneRef, PaneView } from "./types.ts";

const ORIGIN = "http://map.test:8080";
const LAYERS = ["Live Flights", "Weather", "Aircraft Labels"];

class LateApp implements LearnPanePort {
  url = `${ORIGIN}/map`;
  /** looks since the last fresh load (the page draws its controls late: the first `lateLooks` show nothing) */
  looks = 0;
  panelOpen = false;
  on = new Set<string>();
  clicked: string[] = [];
  loads = 0;
  private readonly lateLooks: number;
  private readonly extra: Array<{ role: string; name: string; heading?: string }>;
  private readonly panelBroken: boolean;
  constructor(lateLooks = 2, extra: Array<{ role: string; name: string; heading?: string }> = [], panelBroken = false) {
    this.lateLooks = lateLooks;
    this.extra = extra;
    this.panelBroken = panelBroken;
  }
  private els(): Array<{ role: string; name: string; heading?: string; expanded?: boolean }> {
    if (this.looks <= this.lateLooks) return [];
    const out: Array<{ role: string; name: string; heading?: string; expanded?: boolean }> = [{ role: "button", name: "Layers", expanded: this.panelOpen }, ...this.extra];
    if (this.panelOpen) for (const l of LAYERS) out.push({ role: "button", name: `${l}: ${this.on.has(l) ? "ON" : "OFF"}` });
    return out;
  }
  async view(): Promise<PaneView> {
    this.looks++;
    const refs: PaneRef[] = this.els().map((e, i) => ({ ref: `e${i + 1}`, role: e.role, name: e.name, ...(e.expanded !== undefined ? { expanded: e.expanded } : {}), ...(e.heading ? { heading: e.heading } : {}), box: { x: 20, y: 20 + i * 40, w: 140, h: 30 } }) as PaneRef);
    return { url: this.url, title: "Fake map", viewport: { w: 1280, h: 720 }, refs };
  }
  app(paneId: string): { name: string; origin: string } | null {
    return paneId === "p1" ? { name: "Fake map", origin: ORIGIN } : null;
  }
  async exec(_paneId: string, a: ExecAction): Promise<ExecResult> {
    if (a.kind === "navigate") {
      this.url = a.url;
      this.looks = 0;
      this.loads++;
      this.panelOpen = false;
      this.on.clear();
      return { ok: true };
    }
    if (a.kind !== "click") return { ok: true };
    const els = this.els();
    const el = a.text ? els.find((e) => e.name === a.text) : a.ref ? els[Number(a.ref.slice(1)) - 1] : els.find((_, i) => a.y !== undefined && a.y >= 20 + i * 40 && a.y <= 50 + i * 40);
    if (!el) return { ok: false, error: "not found" };
    this.clicked.push(el.name);
    if (el.name === "Layers" && !this.panelBroken) this.panelOpen = !this.panelOpen;
    const m = /^(.*): (ON|OFF)$/.exec(el.name);
    if (m) {
      if (this.on.has(m[1]!)) this.on.delete(m[1]!);
      else this.on.add(m[1]!);
    }
    return { ok: true };
  }
}

const noSeed: SeedList = { app: ORIGIN, origin: ORIGIN, taken_at: "2026-12-05T00:00:00Z", items: [], notes: [], looked: { scripts: 0, tool_lists: 0 } };

async function setup(app = new LateApp()) {
  const store = new MemStore();
  const svc = new LearnService({ panes: app, store, settleMs: 0, sleep: async () => {}, newId: (() => { let n = 0; return () => `lr-${++n}`; })() });
  const s = await svc.start({ name: "Fake map", pane_id: "p1" });
  const sid = s.id;
  const look = async (): Promise<ExploreView> => (await app.view()) as ExploreView;
  const features = new FeatureList(ORIGIN);
  const surface: ObjectiveSurface = {
    look,
    act: async (req) => {
      const view = await look();
      await svc.events(sid, agentEvents(req, view));
      const r = await app.exec("p1", req as unknown as ExecAction);
      return { ok: r.ok, ...(r.ok ? {} : { summary: r.error }) };
    },
    save: async (name, goal) => {
      const r = await svc.cut(sid, name, goal);
      return { name: r.skill.name, updated: r.updated === true };
    },
    drop: async () => svc.drop(sid),
  };
  // the owner's first look: the page has drawn by now
  app.looks = 99;
  features.add(await look());
  app.looks = 0;
  const go = (o: { known?: KnownSkill[]; seed?: SeedList; slept?: number[]; readyGapMs?: number } = {}) =>
    exploreObjectives({ seed: o.seed ?? noSeed, features, surface, limitMs: 600_000, now: Date.now, readyGapMs: o.readyGapMs ?? 0, ...(o.known ? { known: o.known } : {}), ...(o.slept ? { sleep: async (ms: number) => void o.slept!.push(ms) } : {}) });
  return { app, svc, sid, features, surface, go };
}

test("D108: late controls and 'Layer: OFF' switches in a closed panel: one skill per switch, with the panel path and the state check", async () => {
  const t = await setup();
  assert.deepEqual(t.features.pending().map((f) => f.name), ["Layers"], "only the panel button is there at the start");
  const out = await t.go();
  const skills = await t.svc.listWithData();
  const byName = new Map(skills.map((s) => [s.data.name, s.data]));
  for (const l of LAYERS) {
    const d = byName.get(`Turn ${l} on`);
    assert.ok(d, `a skill for ${l}: ${out.message} / ${JSON.stringify(out.skipped)} / ${[...byName.keys()].join(", ")}`);
    // the state check: the switch's own name flipped to ON (the skill's goal keeps that end state, which a run confirms on the page)
    assert.equal(d.goal?.end?.label, `${l}: ON`);
    assert.equal(d.goal?.end?.state, "on");
    // the skill starts with the steps that open the panel, then presses the switch
    const names = d.steps.flatMap((s) => (s.kind === "click" ? [s.target.name] : []));
    assert.deepEqual(names, ["Layers", `${l}: OFF`]);
  }
  // the same switch in its other state is not a second feature
  assert.equal(skills.filter((s) => /Turn Weather/.test(s.data.name)).length, 1);
  assert.ok(!out.skipped.some((s) => /could not find it again/.test(s.why)), JSON.stringify(out.skipped));
});

test("D108: the saved skill's test run replays the panel path and confirms the state", async () => {
  const t = await setup(new LateApp(0));
  await t.go();
  const sk = (await t.svc.listWithData()).find((s) => s.data.name === "Turn Weather on")!;
  assert.ok(sk);
  const test = await t.svc.verify(sk.info.id, "p1", { limitMs: 20_000 });
  assert.equal(test.status, "working", JSON.stringify(test));
});

test("D108: after a fresh load the pass waits until the page stops changing (two looks at least 1 s apart), then looks for the button", async () => {
  const t = await setup(new LateApp(3));
  const slept: number[] = [];
  const out = await t.go({ slept, readyGapMs: 1000 });
  assert.ok(slept.length > 0 && slept.every((ms) => ms === 1000), JSON.stringify(slept));
  assert.ok(out.saved.includes("Turn Weather on"), out.message);
});

test("D108: a page that never settles is waited on for a bounded time, not forever", async () => {
  const app = new LateApp(0);
  let n = 0;
  const flicker = { ...app, view: async () => ({ url: app.url, title: "t", viewport: { w: 1, h: 1 }, refs: [{ ref: "e1", role: "button", name: `Clock ${++n}` }] }) } as unknown as LateApp;
  const features = new FeatureList(ORIGIN);
  features.add((await flicker.view()) as ExploreView);
  const slept: number[] = [];
  const surface: ObjectiveSurface = { look: async () => (await flicker.view()) as ExploreView, act: async () => ({ ok: true }), save: async () => "x", drop: async () => {} };
  const out = await exploreObjectives({ seed: noSeed, features, surface, limitMs: 600_000, now: Date.now, readyGapMs: 1000, readyMaxMs: 15_000, sleep: async (ms) => void slept.push(ms) });
  assert.ok(slept.length <= 20 && slept.length >= 14, `waited ${slept.length} times`);
  assert.ok(out.skipped.length >= 1);
});

test("D108: a feature that a WORKING skill covers is left alone and listed as 'already covered'; one that is not working is pressed again", async () => {
  const known: KnownSkill[] = [
    { name: "Turn Weather on", objective: "Turn Weather on", status: "working", controls: ["Layers", "Weather: OFF"] },
    { name: "Turn Aircraft Labels on", objective: "Turn Aircraft Labels on", status: "not_working", controls: ["Layers", "Aircraft Labels: OFF"] },
  ];
  const t = await setup();
  const out = await t.go({ known });
  assert.deepEqual(out.alreadyCovered, [{ name: "Weather: OFF", skill: "Turn Weather on" }]);
  assert.match(out.message, /Already covered by a working skill.*Weather: OFF \(by Turn Weather on\)/);
  assert.ok(!t.app.clicked.includes("Weather: OFF"), "the covered switch was never pressed");
  assert.ok(out.saved.includes("Turn Live Flights on") && out.saved.includes("Turn Aircraft Labels on"), out.message);
  assert.ok(!out.saved.includes("Turn Weather on"));
});

test("D108: an ability the last coverage report shows as covered by a working skill is skipped; failed and unreached ones come first", async () => {
  const mk = (name: string): SeedList["items"][number] => ({ name, kind: "read", evidence: [{ source: "tool", text: `${name} (tool)` }] });
  const seed: SeedList = {
    ...noSeed,
    items: [mk("List orders"), mk("Show weather"), mk("Count flights")],
    coverage: [
      { name: "List orders", skillName: "List orders", kind: "read", status: "covered", via: "screen" },
      { name: "Count flights", kind: "read", status: "failed", why: "it changed nothing" },
    ],
  };
  const t = await setup();
  const out = await t.go({ seed, known: [{ name: "List orders", objective: "List orders", status: "working" }] });
  assert.deepEqual(out.alreadyCovered.filter((a) => a.name === "List orders"), [{ name: "List orders", skill: "List orders" }]);
  const order = out.coverage?.map((c) => c.name);
  assert.ok(order?.includes("List orders"));
  assert.equal(out.coverage?.find((c) => c.name === "List orders")?.status, "covered");
});

test("D108: a panel that cannot be opened again is said, not pressed blindly", async () => {
  const t = await setup(new LateApp(0, [], true));
  const out = await t.go();
  assert.ok(out.skipped.some((s) => /Layers|nothing I could confirm/.test(s.why)), JSON.stringify(out.skipped));
  assert.equal(out.saved.length, 0, out.message);
});

test("D108: a list of languages is not pressed one by one; with no way to put the app back none is pressed (D108e)", async () => {
  const t = await setup(new LateApp(0, [{ role: "button", name: "English", heading: "Language" }, { role: "button", name: "Français", heading: "Language" }, { role: "button", name: "Deutsch", heading: "Language" }]));
  const out = await t.go();
  assert.ok(!t.app.clicked.includes("English") && !t.app.clicked.includes("Français") && !t.app.clicked.includes("Deutsch"), t.app.clicked.join(","));
  assert.ok(out.skipped.some((s) => /languages/.test(s.name) && /put it back/.test(s.why)), JSON.stringify(out.skipped));
});

// ---- the pure parts --------------------------------------------------------------------------------------------------------------

const view = (url: string, refs: Array<Partial<PaneRef> & { name: string }>) => ({ url, refs: refs.map((r, i) => ({ ref: `e${i}`, role: "button", ...r })) as PaneRef[] });

test("D108: a control whose name carries its state counts as changed when the state flips; that is the done-check", () => {
  const f = { name: "Layer: OFF", role: "button" };
  const c = deriveCheck(view("http://a.test/", [{ name: "Layer: OFF" }]), view("http://a.test/", [{ name: "Layer: ON" }]), f);
  assert.deepEqual(c, { kind: "switch", name: "Layer", state: "on" });
  assert.equal(evaluateCheck(c!, view("http://a.test/", [{ name: "Layer: ON" }])).ok, true);
  assert.equal(evaluateCheck(c!, view("http://a.test/", [{ name: "Layer: OFF" }])).ok, false);
  // ON to OFF, in any case or separator
  assert.deepEqual(deriveCheck(view("u", [{ name: "Traffic - On" }]), view("u", [{ name: "Traffic - Off" }]), { name: "Traffic - On", role: "button" }), { kind: "switch", name: "Traffic", state: "off" });
});

test("D108: pressed, checked, expanded and selected flips are state changes too", () => {
  for (const key of ["pressed", "checked", "expanded", "selected"] as const) {
    const c = deriveCheck(view("u", [{ name: "Details", [key]: false }]), view("u", [{ name: "Details", [key]: true }]), { name: "Details", role: "button" });
    assert.deepEqual(c, { kind: "switch", name: "Details", state: "on" }, key);
  }
  assert.equal(deriveCheck(view("u", [{ name: "Details", expanded: true }]), view("u", [{ name: "Details", expanded: true }]), { name: "Details", role: "button" }), null);
});

test("D108: the feature list remembers the presses that revealed a control, and starts over on a new page", () => {
  const list = new FeatureList(ORIGIN);
  const mk = (names: string[], url = `${ORIGIN}/a`): ExploreView => ({ url, title: "", viewport: { w: 1, h: 1 }, refs: names.map((n, i) => ({ ref: `e${i}`, role: "button", name: n })) });
  list.add(mk(["Menu"]));
  list.pressed("Menu", `${ORIGIN}/a`);
  list.add(mk(["Menu"])); // a look made before the press took effect does not use it up
  list.add(mk(["Menu", "Layers"]));
  list.pressed("Layers", `${ORIGIN}/a`);
  list.add(mk(["Menu", "Layers", "Weather: OFF"]));
  list.pressed("Weather: OFF", `${ORIGIN}/a`);
  list.add(mk(["Menu", "Layers", "Weather: ON", "Other"], `${ORIGIN}/b`)); // the page moved: no path
  const by = new Map(list.pending().map((f) => [f.name, f.path]));
  assert.equal(by.get("Menu"), undefined);
  assert.deepEqual(by.get("Layers"), ["Menu"]);
  assert.deepEqual(by.get("Weather: OFF"), ["Menu", "Layers"]);
  assert.equal(by.get("Weather: ON"), undefined, "the same switch in its other state is not a new feature");
  assert.equal(by.get("Other"), undefined);
  list.loaded();
});
