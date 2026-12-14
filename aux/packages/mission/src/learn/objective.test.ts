// Exploring works down the seed list, one objective + done-check per skill (docs 67-68, item 2 and 7).
// A small fake app (no app is named anywhere): buttons that open a list, set an address key, do nothing, or would delete / download.
// The chain under test is the real one: exploreObjectives -> the recorder (agentEvents) -> LearnService.cut -> the test run (verify).
import assert from "node:assert/strict";
import { test } from "node:test";
import { isChrome } from "./appwide.ts";
import { agentEvents, FeatureList, type ExploreView } from "./explore.ts";
import { LearnService } from "./index.ts";
import { MemStore } from "./fixture.test-util.ts";
import { checkWords, dataFields, deriveCheck, evaluateCheck, exploreObjectives, sameObjective, vagueTitle, type DoneCheck, type KnownSkill, type ObjectiveResult, type ObjectiveSurface } from "./objective.ts";
import type { SeedItem, SeedList } from "./seed.ts";
import { continuedFrom, continuedLine, type ExplorePlan } from "./explore_skill.ts";
import type { ExecAction, ExecResult, LearnPanePort, PaneRef, PaneView, ToolWay } from "./types.ts";

const settle = { settleMs: 0, sleep: async () => {} };
const ORIGIN = "http://shop.test:8080";

interface El {
  ref: string;
  role: string;
  name: string;
  y: number;
}

/** A fake shop: the page state is kept in the address (panel=) and in memory (the order list). Nothing here is app specific to Kheira. */
class FakeApp implements LearnPanePort {
  url = `${ORIGIN}/app`;
  ordersOpen = false;
  /** the order list never shows (a broken app, for the negative test run) */
  broken = false;
  clicked: string[] = [];
  private els(): El[] {
    const out: El[] = [
      { ref: "e1", role: "button", name: "Orders", y: 20 },
      { ref: "e2", role: "button", name: "Show panel", y: 60 },
      { ref: "e3", role: "button", name: "Help", y: 100 },
      { ref: "e4", role: "button", name: "Delete order", y: 140 },
      { ref: "e5", role: "button", name: "Export report", y: 180 },
    ];
    if (this.ordersOpen && !this.broken) out.push({ ref: "e6", role: "heading", name: "Order list", y: 220 });
    if (new URL(this.url).searchParams.get("panel") === "layers") out.push({ ref: "e7", role: "heading", name: "Layer settings", y: 260 });
    return out;
  }
  async view(): Promise<PaneView> {
    const refs: PaneRef[] = this.els().map((e) => ({ ref: e.ref, role: e.role, name: e.name, box: { x: 20, y: e.y, w: 120, h: 30 } }));
    return { url: this.url, title: "Fake shop", viewport: { w: 1280, h: 720 }, refs };
  }
  app(paneId: string): { name: string; origin: string } | null {
    return paneId === "p1" ? { name: "Fake shop", origin: ORIGIN } : null;
  }
  async exec(_paneId: string, a: ExecAction): Promise<ExecResult> {
    if (a.kind === "navigate") {
      this.url = a.url;
      this.ordersOpen = false; // a fresh load
      return { ok: true };
    }
    if (a.kind !== "click") return { ok: true };
    const el = a.ref ? this.els().find((e) => e.ref === a.ref) : a.text ? this.els().find((e) => e.name === a.text) : this.els().find((e) => a.x !== undefined && a.y !== undefined && a.y >= e.y && a.y <= e.y + 30);
    if (!el) return { ok: false, error: "not found" };
    this.clicked.push(el.name);
    if (el.name === "Orders") this.ordersOpen = true;
    if (el.name === "Show panel") this.url = `${ORIGIN}/app?panel=layers`;
    return { ok: true };
  }
}

function seed(items: Array<Partial<SeedItem> & { name: string }>): SeedList {
  return {
    app: ORIGIN,
    origin: ORIGIN,
    taken_at: "2026-12-05T00:00:00Z",
    items: items.map((i) => ({ kind: "read" as const, evidence: [{ source: "tool" as const, text: i.name }], ...i })),
    notes: [],
    looked: { scripts: 0, tool_lists: 1 },
  };
}

const ITEMS = [
  { name: "List orders", kind: "read" as const, evidence: [{ source: "tool" as const, text: "list_orders (List the orders in the shop)" }] },
  { name: 'The "panel" setting in the address', kind: "read" as const, evidence: [{ source: "address" as const, text: "panel (read from the page address)" }] },
  { name: "Export report", kind: "change" as const, evidence: [{ source: "tool" as const, text: "export_report (Export the sales report)" }] },
  { name: "Look around", kind: "read" as const, evidence: [{ source: "script" as const, text: "lookAround (Looks around)" }] },
  { name: 'Remembered setting "lastView"', kind: "change" as const, evidence: [{ source: "storage" as const, text: "lastView (kept by the page)" }] },
];

async function makeLearnRig<T extends LearnPanePort & { exec(paneId: string, a: ExecAction): Promise<ExecResult> }>(app: T, name: string, newId: () => string, opts?: { now?: () => Date }) {
  const store = new MemStore();
  const svc = new LearnService({ panes: app, store, ...settle, newId, ...(opts?.now ? { now: opts.now } : {}) });
  const sid = (await svc.start({ name, pane_id: "p1" })).id;
  const look = async (): Promise<ExploreView> => (await app.view()) as ExploreView;
  const surface: ObjectiveSurface = {
    look,
    act: async (req) => {
      const view = await look();
      await svc.events(sid, agentEvents(req, view));
      const r = await app.exec("p1", req as unknown as ExecAction);
      return { ok: r.ok, ...(r.ok ? {} : { summary: r.error }) };
    },
    save: async (skName, goal) => {
      const r = await svc.cut(sid, skName, goal);
      return { name: r.skill.name, updated: r.updated === true, ...(r.kept ? { kept: true } : {}), ...(r.summary ? { summary: r.summary } : {}) } as never;
    },
    drop: async () => svc.drop(sid),
  };
  return { app, store, svc, sid, look, surface };
}

async function setup() {
  let tick = Date.parse("2026-12-14T00:00:00Z");
  const base = await makeLearnRig(new FakeApp(), "Fake shop", () => "lr-1", { now: () => new Date((tick += 10)) });
  const features = async (): Promise<FeatureList> => {
    const f = new FeatureList(ORIGIN);
    f.add(await base.look());
    return f;
  };
  return { ...base, features };
}

const run = (t: Awaited<ReturnType<typeof setup>>, items: typeof ITEMS, features: FeatureList) => exploreObjectives({ readyGapMs: 0, seed: seed(items), features, surface: t.surface, limitMs: 60_000, now: Date.now });

test("R115: exploring a fake app saves one skill per seed objective with a non-switch done-check, and the test run confirms each", async () => {
  const t = await setup();
  const out = await run(t, ITEMS, await t.features());
  assert.deepEqual(out.saved.sort(), ["Change the panel setting", "List orders"].sort(), out.message);
  const skills = await t.svc.listWithData();
  assert.equal(skills.length, 2, "one skill per objective, none for the button that did nothing");
  const byName = new Map(skills.map((s) => [s.data.name, s.data]));
  const orders = byName.get("List orders")!;
  assert.equal(orders.goal?.objective, "List orders");
  assert.deepEqual(orders.goal?.check, { kind: "text", text: "Order list" });
  const panel = byName.get("Change the panel setting")!;
  assert.deepEqual(panel.goal?.check, { kind: "address", key: "panel", value: "layers" });
  for (const s of skills) {
    assert.notEqual(s.data.goal?.check?.kind, "switch", "not a switch check");
    const r = await t.svc.verify(s.info.id, "p1");
    assert.equal(r.status, "working", `${s.info.name}: ${r.reason}`);
    assert.match(t.store.files.get(s.info.id)!, /Done when:/, "the done-check is in the skill file in plain words");
  }
  // what was not covered says why, in plain words
  const why = new Map(out.skipped.map((s) => [s.name, s.why]));
  assert.match(why.get("Export report")!, /no control|not reached|approval/i);
  assert.match(why.get("Look around")!, /too vague/i);
  assert.match(why.get("Help")!, /changed nothing/i);
  assert.ok(![...why.keys()].some((k) => /lastView/.test(k)) || /not an ability/.test([...why].find(([k]) => /lastView/.test(k))![1]));
  // the risky buttons were never pressed
  assert.ok(!t.app.clicked.some((c) => /Delete|Export/.test(c)), t.app.clicked.join(","));
});

test("R115: a skill whose done-check no longer shows is not working yet, and says what it never saw", async () => {
  const t = await setup();
  await run(t, ITEMS, await t.features());
  t.app.broken = true; // the order list never shows now
  const orders = (await t.svc.listWithData()).find((s) => s.data.name === "List orders")!;
  const r = await t.svc.verify(orders.info.id, "p1");
  assert.equal(r.status, "not_working");
  assert.match(r.reason ?? "", /never saw/);
  assert.match(r.reason ?? "", /Order list/);
});

test("R115: the same objective found again updates the saved skill instead of adding another (same check, other words)", async () => {
  const t = await setup();
  await run(t, ITEMS, await t.features());
  const before = await t.svc.listWithData();
  assert.equal(before.length, 2);
  // a second pass phrases the same ability differently; the done-check is the same
  const again = await run(t, [{ name: "Show orders", kind: "read", evidence: [{ source: "tool", text: "show_orders (Show the orders)" }] }], await t.features());
  assert.deepEqual(again.saved, [], again.message);
  // (the visible "Show panel" control is reached by the feature pass and has the same done-check as the saved panel skill: it updates that one too)
  assert.deepEqual(again.updated.sort(), ["Change the panel setting", "List orders"]);
  const after = await t.svc.listWithData();
  assert.equal(after.length, 2, "no third skill");
  const orders = after.find((s) => s.data.name === "List orders")!;
  assert.equal(orders.data.steps_version, 2);
  assert.ok([...t.store.extra.keys()].some((k) => k.endsWith("steps-v1.json")), "the old steps are kept");
  // and the updated skill still passes its test run
  assert.equal((await t.svc.verify(orders.info.id, "p1")).status, "working");
  // the same words again keep the clean working skill instead of overwriting it
  const third = (await run(t, [ITEMS[0]!], await t.features())) as ObjectiveResult & { kept?: string[] };
  assert.ok(third.kept?.includes("List orders"), third.message);
  assert.ok(!third.updated.includes("List orders"), third.message);
  assert.match(third.message, /Kept .*List orders as it is/);
  assert.deepEqual(third.saved, []);
  assert.equal((await t.svc.listWithData()).length, 2);
});

test("K1: re-exploring a clean working skill that ties keeps it as-is, reports kept/keptSummary, and marks trail.kept", async () => {
  let tick = Date.parse("2026-12-14T00:00:00Z");
  const app = new FakeApp();
  const origView = app.view.bind(app);
  app.view = async () => {
    const v = await origView();
    return { ...v, refs: v.refs.filter((r) => r.name === "Orders" || r.name === "Order list") };
  };
  const t = await makeLearnRig(app, "Fake shop", () => "lr-1", { now: () => new Date((tick += 10)) });
  const oneFeature = () => {
    const f = new FeatureList(ORIGIN);
    f.add({ url: `${ORIGIN}/app`, title: "Fake shop", viewport: { w: 1280, h: 720 }, refs: [{ ref: "e1", role: "button", name: "Orders", box: { x: 20, y: 20, w: 120, h: 30 } }] });
    return f;
  };
  await exploreObjectives({ readyGapMs: 0, seed: seed([ITEMS[0]!]), features: oneFeature(), surface: t.surface, limitMs: 60_000, now: Date.now });
  const [orders] = await t.svc.listWithData();
  assert.ok(orders);
  assert.equal((await t.svc.verify(orders.info.id, "p1")).status, "working");

  const out = (await exploreObjectives({ readyGapMs: 0, seed: seed([ITEMS[0]!]), features: oneFeature(), surface: t.surface, limitMs: 60_000, now: Date.now })) as ObjectiveResult & { kept?: string[]; keptSummary?: string[] };
  assert.ok(out.kept?.includes("List orders"), out.message);
  assert.ok((out.keptSummary?.length ?? 0) >= 1 && /Kept .*List orders as it is/.test(out.keptSummary![0]!), out.message);
  assert.ok(!out.updated.includes("List orders"), out.message);
  assert.ok(!out.saved.includes("List orders"), out.message);
  assert.ok(out.message.includes(out.keptSummary![0]!), out.message);
  assert.doesNotMatch(out.message, /I updated/);
  assert.ok(out.trail.some((tr) => tr.name === ITEMS[0]!.name && tr.kept === true), JSON.stringify(out.trail));
  const cont = continuedFrom(undefined, out.trail, { first: false, version: 1, changes: [], journal: { v: 1, app: "Fake shop", runs: 1, updated_at: "", items: {} } } as never);
  assert.equal(cont.kept, 1);
  assert.equal(cont.newSkills, 0);
  assert.match(continuedLine(cont, "Fake shop"), /1 working skill kept as-is/);
});

test("R115: visible features that no seed names get their own objective too; one that changes nothing is skipped", async () => {
  const t = await setup();
  const out = await run(t, [], await t.features());
  // Orders and Show panel change the page, Help does not
  assert.equal(out.saved.length, 2, out.message);
  assert.ok(out.skipped.some((s) => s.name === "Help" && /changed nothing/i.test(s.why)));
  for (const s of await t.svc.listWithData()) assert.ok(s.data.goal?.check, `${s.data.name} has a done-check`);
});

test("R115: the time limit stops the run and says which objectives were not reached", async () => {
  const t = await setup();
  let now = 0;
  const out = await exploreObjectives({ readyGapMs: 0, seed: seed(ITEMS.slice(0, 2)), features: await t.features(), surface: { ...t.surface, look: async () => { now += 40_000; return t.surface.look(); } }, limitMs: 50_000, now: () => now });
  assert.equal(out.timeUp, true);
  assert.ok(out.skipped.some((s) => /time was up/.test(s.why)));
});

test("R115: a read through a tool gives a data done-check (the fields that came back); an empty answer is not a skill", async () => {
  const t = await setup();
  const saved: Array<{ name: string; check?: DoneCheck }> = [];
  const surface: ObjectiveSurface = {
    ...t.surface,
    read: async (item) => (item.name === "List orders" ? { data: { orders: [{ id: "o-1", total: 12 }] } } : { data: [] }),
    save: async (name, goal) => {
      saved.push({ name, ...(goal?.check ? { check: goal.check } : {}) });
      return name;
    },
  };
  const out = await exploreObjectives({ readyGapMs: 0, seed: seed([ITEMS[0]!, { name: "Get stock", kind: "read", evidence: [{ source: "tool", text: "get_stock (Get the stock)" }] }]), features: new FeatureList(ORIGIN), surface, limitMs: 60_000, now: Date.now });
  assert.deepEqual(out.saved, ["List orders"]);
  assert.deepEqual(saved[0]!.check, { kind: "data", op: "List orders", fields: ["id", "total"] });
  assert.ok(out.skipped.some((s) => s.name === "Get stock" && /nothing came back/i.test(s.why)), JSON.stringify(out.skipped));
  // a tool that changes data is never called for its objective
  const calls: string[] = [];
  const out2 = await exploreObjectives({ readyGapMs: 0, seed: seed([ITEMS[2]!]), features: new FeatureList(ORIGIN), surface: { ...surface, read: async (i) => { calls.push(i.name); return { data: { ok: 1 } }; } }, limitMs: 1000, now: Date.now });
  assert.deepEqual(calls, []);
  assert.match(out2.skipped[0]!.why, /approval/i);
});

// ---- the pieces ------------------------------------------------------------------------------------------------------------------

test("D108h: a list with no records is passed over for the first list of records, else the answer's own keys", () => {
  assert.deepEqual(dataFields({ view: null, aircraft: [], unavailable_feeds: ["military"], stale_feeds: [], feeds: [{ feed: "civil", freshness: "live" }] }), ["feed", "freshness"]);
  assert.deepEqual(dataFields({ summary: "none", unavailable_feeds: ["military"], aircraft: [] }), ["summary", "unavailable_feeds", "aircraft"]);
  assert.deepEqual(dataFields(["military"]), []);
  assert.deepEqual(dataFields("military"), []);
});

test("R115: vague and panel-name titles are refused; plain objectives pass", () => {
  for (const bad of ["Look around", "Explore", "Settings", "Settings panel", "Layers tab", "Click button", "Use app", "Do something", "Misc stuff", ""]) assert.ok(vagueTitle(bad), `"${bad}" is refused`);
  for (const good of ["List orders", "Turn Flights on and off", "Open the Layers tab", "Change the panel setting", "Use Zoom in", "Find an order by number"]) assert.equal(vagueTitle(good), null, `"${good}" is allowed`);
});

test("R115: done-checks are read from the page: address key or route, label or text, switch state, data fields", () => {
  const v = (url: string, refs: Array<[string, string, Partial<PaneRef>?]> = []): ExploreView => ({ url, title: "", viewport: { w: 1, h: 1 }, refs: refs.map(([role, name, x], i) => ({ ref: `e${i}`, role, name, ...(x ?? {}) })) });
  assert.equal(evaluateCheck({ kind: "address", key: "panel", value: "layers" }, v(`${ORIGIN}/a?panel=layers&zoom=4`)).ok, true);
  assert.equal(evaluateCheck({ kind: "address", key: "panel", value: "layers" }, v(`${ORIGIN}/a?panel=other`)).ok, false);
  assert.equal(evaluateCheck({ kind: "address", key: "mode" }, v(`${ORIGIN}/a#/map?mode=x`)).ok, true, "a key in the hash route counts");
  assert.equal(evaluateCheck({ kind: "address", key: "", value: "/orders" }, v(`${ORIGIN}/orders`)).ok, true, "a route");
  assert.equal(evaluateCheck({ kind: "text", text: "Order list" }, v(ORIGIN, [["heading", "Order list"]])).ok, true);
  assert.equal(evaluateCheck({ kind: "text", text: "Order list" }, v(ORIGIN, [["heading", "Orders"]])).ok, false);
  assert.equal(evaluateCheck({ kind: "switch", name: "Flights", state: "on" }, v(ORIGIN, [["switch", "Flights", { checked: true }]])).ok, true);
  assert.equal(evaluateCheck({ kind: "switch", name: "Flights", state: "on" }, v(ORIGIN, [["switch", "Flights", { checked: false }]])).ok, false);
  const data: DoneCheck = { kind: "data", op: "List orders", fields: ["id", "total"] };
  assert.equal(evaluateCheck(data, v(ORIGIN), { orders: [{ id: 1, total: 2 }] }).ok, true);
  assert.equal(evaluateCheck(data, v(ORIGIN), { orders: [] }).ok, false);
  assert.equal(evaluateCheck(data, v(ORIGIN)).ok, false, "no data came back");
  assert.match(checkWords({ kind: "text", text: "Order list" }), /Order list/);
  assert.match(checkWords({ kind: "address", key: "panel", value: "layers" }), /panel/);
});

test("R115: deriveCheck ignores keys that drift (camera, time), prefers an address change, then a switch, then a new label; none when nothing changed", () => {
  const v = (url: string, names: string[] = []): ExploreView => ({ url, title: "", viewport: { w: 1, h: 1 }, refs: names.map((n, i) => ({ ref: `e${i}`, role: "button", name: n })) });
  const f = { name: "Go", role: "button", ref: "e0", url: ORIGIN };
  assert.deepEqual(deriveCheck(v(`${ORIGIN}/a?lat=1&zoom=3`), v(`${ORIGIN}/a?lat=2&zoom=4&mode=sat`), f), { kind: "address", key: "mode", value: "sat" });
  assert.deepEqual(deriveCheck(v(`${ORIGIN}/a?lat=1`), v(`${ORIGIN}/a?lat=2`, ["Go"]), f), null, "only a drifting key changed");
  assert.deepEqual(deriveCheck(v(ORIGIN, ["Go"]), v(ORIGIN, ["Go", "Details"]), f), { kind: "text", text: "Details" });
  assert.equal(deriveCheck(v(ORIGIN, ["Go"]), v(ORIGIN, ["Go"]), f), null);
  assert.deepEqual(deriveCheck(v(`${ORIGIN}/a`), v(`${ORIGIN}/orders`), f), { kind: "address", key: "", value: "/orders" });
  const sw = (on: boolean): ExploreView => ({ url: ORIGIN, title: "", viewport: { w: 1, h: 1 }, refs: [{ ref: "e0", role: "switch", name: "Flights", checked: on }] });
  assert.deepEqual(deriveCheck(sw(false), sw(true), { name: "Flights", role: "switch", ref: "e0", url: ORIGIN }), { kind: "switch", name: "Flights", state: "on" });
});

test("R115: the same objective is the same words, or the same done-check, in the same app", () => {
  const a = { objective: "List orders", check: { kind: "text", text: "Order list" } as DoneCheck };
  assert.equal(sameObjective(a, { objective: "list the orders", check: undefined }), true, "same words (articles and case ignored)");
  assert.equal(sameObjective(a, { objective: "Show orders", check: { kind: "text", text: "order list" } }), true, "same check");
  assert.equal(sameObjective(a, { objective: "Show orders", check: { kind: "text", text: "Order history" } }), false);
  assert.equal(sameObjective(a, { objective: "Open the Layers tab" }), false);
});

test("D108g: a goal with a start address saves the skill with it, not the page the app was on at the last save or drop", async () => {
  const t = await setup();
  t.app.url = `${ORIGIN}/app?panel=layers`;
  await t.svc.drop(t.sid);
  await t.surface.act({ kind: "click", text: "Orders" });
  const goal = { objective: "List orders", check: { kind: "text" as const, text: "Order list" }, start: `${ORIGIN}/app` };
  await t.svc.cut(t.sid, "List orders", goal);
  const [saved] = await t.svc.listWithData();
  assert.equal(saved!.data.start_url, `${ORIGIN}/app`);
});

// ---- D108: late controls, panel paths, and state-in-name switches (merged from objective_d108.test.ts) ----

const MAP_ORIGIN = "http://map.test:8080";
const LAYERS = ["Live Flights", "Weather", "Aircraft Labels"];

class LateLoadApp implements LearnPanePort {
  url = `${MAP_ORIGIN}/map`;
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
    return paneId === "p1" ? { name: "Fake map", origin: MAP_ORIGIN } : null;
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

const noSeed: SeedList = { app: MAP_ORIGIN, origin: MAP_ORIGIN, taken_at: "2026-12-05T00:00:00Z", items: [], notes: [], looked: { scripts: 0, tool_lists: 0 } };

async function setupLate(app = new LateLoadApp()) {
  let n = 0;
  const base = await makeLearnRig(app, "Fake map", () => `lr-${++n}`);
  const features = new FeatureList(MAP_ORIGIN);
  app.looks = 99;
  features.add(await base.look());
  app.looks = 0;
  const go = (o: { known?: KnownSkill[]; seed?: SeedList; slept?: number[]; readyGapMs?: number } = {}) =>
    exploreObjectives({ seed: o.seed ?? noSeed, features, surface: base.surface, limitMs: 600_000, now: Date.now, readyGapMs: o.readyGapMs ?? 0, ...(o.known ? { known: o.known } : {}), ...(o.slept ? { sleep: async (ms: number) => void o.slept!.push(ms) } : {}) });
  return { ...base, features, go };
}

test("D108: late controls and 'Layer: OFF' switches in a closed panel: one skill per switch, with the panel path and the state check", async () => {
  const t = await setupLate();
  assert.deepEqual(t.features.pending().map((f) => f.name), ["Layers"], "only the panel button is there at the start");
  const out = await t.go();
  const skills = await t.svc.listWithData();
  const byName = new Map(skills.map((s) => [s.data.name, s.data]));
  for (const l of LAYERS) {
    const d = byName.get(`Turn ${l} on`);
    assert.ok(d, `a skill for ${l}: ${out.message} / ${JSON.stringify(out.skipped)} / ${[...byName.keys()].join(", ")}`);
    assert.equal(d.goal?.end?.label, `${l}: ON`);
    assert.equal(d.goal?.end?.state, "on");
    const names = d.steps.flatMap((s) => (s.kind === "click" ? [s.target.name] : []));
    assert.deepEqual(names, ["Layers", `${l}: OFF`]);
  }
  assert.equal(skills.filter((s) => /Turn Weather/.test(s.data.name)).length, 1);
  assert.ok(!out.skipped.some((s) => /could not find it again/.test(s.why)), JSON.stringify(out.skipped));
});

test("D108: the saved skill's test run replays the panel path and confirms the state", async () => {
  const t = await setupLate(new LateLoadApp(0));
  await t.go();
  const sk = (await t.svc.listWithData()).find((s) => s.data.name === "Turn Weather on")!;
  assert.ok(sk);
  const res = await t.svc.verify(sk.info.id, "p1", { limitMs: 20_000 });
  assert.equal(res.status, "working", JSON.stringify(res));
});

test("D108: after a fresh load the pass waits until the page stops changing (two looks at least 1 s apart), then looks for the button", async () => {
  const t = await setupLate(new LateLoadApp(3));
  const slept: number[] = [];
  const out = await t.go({ slept, readyGapMs: 1000 });
  assert.ok(slept.length > 0 && slept.every((ms) => ms === 1000), JSON.stringify(slept));
  assert.ok(out.saved.includes("Turn Weather on"), out.message);
});

test("D108: a page that never settles is waited on for a bounded time, not forever", async () => {
  const app = new LateLoadApp(0);
  let n = 0;
  const flicker = { ...app, view: async () => ({ url: app.url, title: "t", viewport: { w: 1, h: 1 }, refs: [{ ref: "e1", role: "button", name: `Clock ${++n}` }] }) } as unknown as LateLoadApp;
  const features = new FeatureList(MAP_ORIGIN);
  features.add((await flicker.view()) as ExploreView);
  const slept: number[] = [];
  const surface: ObjectiveSurface = { look: async () => (await flicker.view()) as ExploreView, act: async () => ({ ok: true }), save: async () => "x", drop: async () => {} };
  const out = await exploreObjectives({ seed: noSeed, features, surface, limitMs: 600_000, now: Date.now, readyGapMs: 1000, readyMaxMs: 15_000, sleep: async (ms) => void slept.push(ms) });
  assert.ok(slept.length <= 20 && slept.length >= 14, `waited ${slept.length} times`);
  assert.ok(out.skipped.length >= 1);
});

test("D108: a feature that a WORKING skill covers is left alone and listed as 'already covered'; one that is not working is pressed again", async () => {
  const knownList: KnownSkill[] = [
    { name: "Turn Weather on", objective: "Turn Weather on", status: "working", controls: ["Layers", "Weather: OFF"] },
    { name: "Turn Aircraft Labels on", objective: "Turn Aircraft Labels on", status: "not_working", controls: ["Layers", "Aircraft Labels: OFF"] },
  ];
  const t = await setupLate();
  const out = await t.go({ known: knownList });
  assert.deepEqual(out.alreadyCovered, [{ name: "Weather: OFF", skill: "Turn Weather on" }]);
  assert.match(out.message, /Already covered by a working skill.*Weather: OFF \(by Turn Weather on\)/);
  assert.ok(!t.app.clicked.includes("Weather: OFF"), "the covered switch was never pressed");
  assert.ok(out.saved.includes("Turn Live Flights on") && out.saved.includes("Turn Aircraft Labels on"), out.message);
  assert.ok(!out.saved.includes("Turn Weather on"));
});

test("D108: an ability the last coverage report shows as covered by a working skill is skipped; failed and unreached ones come first", async () => {
  const mk = (name: string): SeedList["items"][number] => ({ name, kind: "read", evidence: [{ source: "tool", text: `${name} (tool)` }] });
  const s: SeedList = {
    ...noSeed,
    items: [mk("List orders"), mk("Show weather"), mk("Count flights")],
    coverage: [
      { name: "List orders", skillName: "List orders", kind: "read", status: "covered", via: "screen" },
      { name: "Count flights", kind: "read", status: "failed", why: "it changed nothing" },
    ],
  };
  const t = await setupLate();
  const out = await t.go({ seed: s, known: [{ name: "List orders", objective: "List orders", status: "working" }] });
  assert.deepEqual(out.alreadyCovered.filter((a) => a.name === "List orders"), [{ name: "List orders", skill: "List orders" }]);
  const order = out.coverage?.map((c) => c.name);
  assert.ok(order?.includes("List orders"));
  assert.equal(out.coverage?.find((c) => c.name === "List orders")?.status, "covered");
});

test("D108: a panel that cannot be opened again is said, not pressed blindly", async () => {
  const t = await setupLate(new LateLoadApp(0, [], true));
  const out = await t.go();
  assert.ok(out.skipped.some((s) => /Layers|nothing I could confirm/.test(s.why)), JSON.stringify(out.skipped));
  assert.equal(out.saved.length, 0, out.message);
});

test("D108: a list of languages is not pressed one by one; with no way to put the app back none is pressed (D108e)", async () => {
  const t = await setupLate(new LateLoadApp(0, [{ role: "button", name: "English", heading: "Language" }, { role: "button", name: "Français", heading: "Language" }, { role: "button", name: "Deutsch", heading: "Language" }]));
  const out = await t.go();
  assert.ok(!t.app.clicked.includes("English") && !t.app.clicked.includes("Français") && !t.app.clicked.includes("Deutsch"), t.app.clicked.join(","));
  assert.ok(out.skipped.some((s) => /languages/.test(s.name) && /put it back/.test(s.why)), JSON.stringify(out.skipped));
});

const d108View = (url: string, refs: Array<Partial<PaneRef> & { name: string }>) => ({ url, refs: refs.map((r, i) => ({ ref: `e${i}`, role: "button", ...r })) as PaneRef[] });

test("D108: a control whose name carries its state counts as changed when the state flips; that is the done-check", () => {
  const f = { name: "Layer: OFF", role: "button" };
  const c = deriveCheck(d108View("http://a.test/", [{ name: "Layer: OFF" }]), d108View("http://a.test/", [{ name: "Layer: ON" }]), f);
  assert.deepEqual(c, { kind: "switch", name: "Layer", state: "on" });
  assert.equal(evaluateCheck(c!, d108View("http://a.test/", [{ name: "Layer: ON" }])).ok, true);
  assert.equal(evaluateCheck(c!, d108View("http://a.test/", [{ name: "Layer: OFF" }])).ok, false);
  assert.deepEqual(deriveCheck(d108View("u", [{ name: "Traffic - On" }]), d108View("u", [{ name: "Traffic - Off" }]), { name: "Traffic - On", role: "button" }), { kind: "switch", name: "Traffic", state: "off" });
});

test("D108: pressed, checked, expanded and selected flips are state changes too", () => {
  for (const key of ["pressed", "checked", "expanded", "selected"] as const) {
    const c = deriveCheck(d108View("u", [{ name: "Details", [key]: false }]), d108View("u", [{ name: "Details", [key]: true }]), { name: "Details", role: "button" });
    assert.deepEqual(c, { kind: "switch", name: "Details", state: "on" }, key);
  }
  assert.equal(deriveCheck(d108View("u", [{ name: "Details", expanded: true }]), d108View("u", [{ name: "Details", expanded: true }]), { name: "Details", role: "button" }), null);
});

test("D108: the feature list remembers the presses that revealed a control, and starts over on a new page", () => {
  const list = new FeatureList(MAP_ORIGIN);
  const mk = (names: string[], url = `${MAP_ORIGIN}/a`): ExploreView => ({ url, title: "", viewport: { w: 1, h: 1 }, refs: names.map((n, i) => ({ ref: `e${i}`, role: "button", name: n })) });
  list.add(mk(["Menu"]));
  list.pressed("Menu", `${MAP_ORIGIN}/a`);
  list.add(mk(["Menu"]));
  list.add(mk(["Menu", "Layers"]));
  list.pressed("Layers", `${MAP_ORIGIN}/a`);
  list.add(mk(["Menu", "Layers", "Weather: OFF"]));
  list.pressed("Weather: OFF", `${MAP_ORIGIN}/a`);
  list.add(mk(["Menu", "Layers", "Weather: ON", "Other"], `${MAP_ORIGIN}/b`));
  const by = new Map(list.pending().map((f) => [f.name, f.path]));
  assert.equal(by.get("Menu"), undefined);
  assert.deepEqual(by.get("Layers"), ["Menu"]);
  assert.deepEqual(by.get("Weather: OFF"), ["Menu", "Layers"]);
  assert.equal(by.get("Weather: ON"), undefined, "the same switch in its other state is not a new feature");
  assert.equal(by.get("Other"), undefined);
  list.loaded();
});

// ---- D108g: exploring tries real features first and fast (merged from objective_d108g.test.ts) ----

type Kind = "switch" | "escape" | "closebtn" | "stuck";
interface Ctl {
  name: string;
  kind: Kind;
}

class DialogApp {
  url = `${MAP_ORIGIN}/map`;
  loads = 0;
  open: Ctl | null = null;
  on = new Set<string>();
  clicked: string[] = [];
  keys: string[] = [];
  private readonly ctls: Ctl[];
  constructor(ctls: Ctl[]) {
    this.ctls = ctls;
  }
  private label(c: Ctl): string {
    return c.kind === "switch" ? `${c.name}: ${this.on.has(c.name) ? "ON" : "OFF"}` : c.name;
  }
  refs(): Array<{ ref: string; role: string; name: string }> {
    const out: Array<{ role: string; name: string }> = this.ctls.map((c) => ({ role: "button", name: this.label(c) }));
    if (this.open) {
      out.push({ role: "heading", name: `${this.open.name} panel text` });
      if (this.open.kind === "closebtn") out.push({ role: "button", name: `Close ${this.open.name}` });
    }
    return out.map((r, i) => ({ ref: `e${i + 1}`, ...r }));
  }
  view(): ExploreView {
    return { url: this.url, title: "Fake map", refs: this.refs().map((r, i) => ({ ...r, box: { x: 10, y: 10 + i * 30, w: 120, h: 24 } })) } as unknown as ExploreView;
  }
  act(a: Record<string, unknown>): { ok: boolean; summary?: string } {
    if (a["kind"] === "navigate") {
      this.url = String(a["url"]);
      this.loads++;
      this.open = null;
      this.on.clear();
      return { ok: true };
    }
    if (a["kind"] === "key") {
      this.keys.push(String(a["key"]));
      if (a["key"] === "Escape" && this.open && this.open.kind === "escape") this.open = null;
      return { ok: true };
    }
    if (a["kind"] !== "click") return { ok: true };
    const r = this.refs().find((x) => x.name === a["text"]);
    if (!r) return { ok: false, summary: "not found" };
    if (this.open && !/^Close /.test(r.name) && r.role !== "heading") return { ok: false, summary: "covered by a dialog" };
    this.clicked.push(r.name);
    if (/^Close /.test(r.name)) {
      this.open = null;
      return { ok: true };
    }
    const c = this.ctls.find((x) => this.label(x) === r.name);
    if (!c) return { ok: true };
    if (c.kind === "switch") {
      if (this.on.has(c.name)) this.on.delete(c.name);
      else this.on.add(c.name);
    } else this.open = c;
    return { ok: true };
  }
}

function setupDialog(app: DialogApp, s: SeedList = noSeed) {
  const features = new FeatureList(MAP_ORIGIN);
  features.add(app.view());
  const saves: string[] = [];
  const surface: ObjectiveSurface = {
    look: async () => app.view(),
    act: async (req) => app.act(req as unknown as Record<string, unknown>),
    save: async (name) => {
      saves.push(name);
      return { name, updated: false };
    },
    drop: async () => undefined,
  };
  const go = () => exploreObjectives({ seed: s, features, surface, limitMs: 600_000, now: Date.now, readyGapMs: 0 });
  return { app, features, saves, surface, go };
}

const firstPresses = (clicked: string[]): string[] => {
  const seen: string[] = [];
  for (const c of clicked) {
    const base = c.replace(/: (ON|OFF)$/, "");
    if (/^Close /.test(c) || seen.includes(base)) continue;
    seen.push(base);
  }
  return seen;
};

test("D108g: app chrome is told from real features by its words", () => {
  for (const n of ["Language", "Help", "Attribution", "Sign in", "Log in", "API keys", "Share link", "Panel size", "Docking", "Layout", "About", "Dark mode"]) assert.equal(isChrome({ name: n }), true, n);
  for (const n of ["Satellites: OFF", "Live Flights", "Military Flights", "Street Traffic", "Transit", "Rail", "Bike Share", "Directions", "OSM Places", "Draw", "Import", "Scene", "Search", "Weather: ON", "Delete account", "Shared vessels"]) assert.equal(isChrome({ name: n }), false, n);
  assert.equal(isChrome({ name: "Pick one", path: ["Help"] }), true);
});

test("D108g: real features are tried before app chrome (the visible-feature pass)", async () => {
  const app = new DialogApp([
    { name: "Help", kind: "escape" },
    { name: "Attribution", kind: "closebtn" },
    { name: "Share link", kind: "escape" },
    { name: "Satellites", kind: "switch" },
    { name: "Live Flights", kind: "switch" },
    { name: "Search", kind: "escape" },
  ]);
  const t = setupDialog(app);
  await t.go();
  const order = firstPresses(app.clicked);
  assert.deepEqual(order, ["Satellites", "Live Flights", "Search", "Help", "Attribution", "Share link"]);
});

test("D108g: real features are tried before app chrome (the seed list), each group in the seed list's own order", async () => {
  const app = new DialogApp([
    { name: "Help", kind: "escape" },
    { name: "Attribution", kind: "closebtn" },
    { name: "Satellites", kind: "switch" },
    { name: "Live Flights", kind: "switch" },
    { name: "Search", kind: "escape" },
  ]);
  const item = (name: string) => ({ name, kind: "read" as const, evidence: [{ source: "route", text: `${name} (route)` }] });
  const s: SeedList = { ...noSeed, items: [item("Help"), item("Attribution"), item("Search"), item("Satellites"), item("Live Flights")] };
  const t = setupDialog(app, s);
  await t.go();
  assert.deepEqual(firstPresses(app.clicked), ["Search", "Satellites", "Live Flights", "Help", "Attribution"]);
});

test("D108g: ten presses in a row load the app once when each one is closed again", async () => {
  const names = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel", "India", "Juliet"];
  const kinds: Kind[] = ["switch", "escape", "closebtn", "switch", "escape", "closebtn", "switch", "escape", "closebtn", "switch"];
  const app = new DialogApp(names.map((name, i) => ({ name, kind: kinds[i]! })));
  const t = setupDialog(app);
  const out = await t.go();
  assert.equal(t.saves.length, 10, `${JSON.stringify(out.skipped)}`);
  assert.equal(app.loads, 2, "one load to start from a known page, one at the end for the start-view check, none between presses");
  assert.ok(app.keys.includes("Escape"));
  assert.ok(app.clicked.includes("Close Charlie"), "a dialog with its own close button is closed with it");
  assert.equal(app.on.size, 0);
  assert.equal(app.open, null);
});

test("D108g: the app is loaded again only after a press the close step cannot undo", async () => {
  const app = new DialogApp([
    { name: "Alpha", kind: "escape" },
    { name: "Bravo", kind: "switch" },
    { name: "Console", kind: "stuck" },
    { name: "Delta", kind: "escape" },
    { name: "Echo", kind: "closebtn" },
  ]);
  const t = setupDialog(app);
  const out = await t.go();
  assert.equal(t.saves.length, 5, `${JSON.stringify(out.skipped)}`);
  assert.equal(app.loads, 3);
  assert.equal(app.open, null);
});

test("D108g: a press that fails to close does not leave a dialog on top of the next feature", async () => {
  const app = new DialogApp([
    { name: "Console", kind: "stuck" },
    { name: "Alpha", kind: "escape" },
  ]);
  const t = setupDialog(app);
  const out = await t.go();
  assert.equal(t.saves.length, 2, JSON.stringify(out.skipped));
  assert.ok(app.loads >= 3);
});

interface PanelEl {
  name: string;
  role?: string;
  checked?: boolean;
}
interface PanelSpec {
  start: string[];
  opener?: string;
  items?: PanelEl[];
  panel?: "escape" | "toggle" | "stuck";
  openerVanishes?: boolean;
  popup?: boolean;
  live?: string;
  inner?: { opener: string; items: string[] };
  reveals?: { by: string; name: string };
}

const SKIP_POPUP = "SKIP · ESC";
const NEVER_AGAIN = "Don't show this again";

class PanelApp extends DialogApp {
  private readonly spec: PanelSpec;
  panelOpen = false;
  innerOpen = false;
  popupOpen: boolean;
  private opened = false;
  private gone = false;
  private looks = 0;
  onAct: (kind: string) => void = () => undefined;
  constructor(spec: PanelSpec) {
    super([]);
    this.spec = spec;
    this.popupOpen = spec.popup === true;
  }
  private labelOf(e: PanelEl): string {
    return /: OFF$/.test(e.name) && this.on.has(e.name) ? e.name.replace(/OFF$/, "ON") : e.name;
  }
  override refs(): Array<{ ref: string; role: string; name: string; checked?: boolean }> {
    const s = this.spec;
    const out: PanelEl[] = s.start.map((name) => ({ name }));
    if (s.opener && !this.gone) out.push({ name: s.opener });
    if (s.live) out.push({ name: `${s.live} ${1200 + this.looks}` });
    if (this.panelOpen) for (const e of s.items ?? []) out.push({ ...e, name: this.labelOf(e), ...(e.role === "switch" ? { checked: this.on.has(e.name) } : {}) });
    if (this.panelOpen && s.reveals && this.on.has(s.reveals.by)) out.push({ name: this.labelOf({ name: s.reveals.name }) });
    if (this.panelOpen && this.innerOpen) for (const name of s.inner?.items ?? []) out.push({ name });
    if (this.open) out.push({ name: `${this.open.name} panel text`, role: "heading" });
    if (this.popupOpen) out.push({ name: SKIP_POPUP }, { name: NEVER_AGAIN });
    return out.map((e, i) => ({ ...e, ref: `e${i + 1}`, role: e.role ?? "button" }));
  }
  override view(): ExploreView {
    this.looks++;
    return super.view();
  }
  override act(a: Record<string, unknown>): { ok: boolean; summary?: string } {
    this.onAct(String(a["kind"]));
    const s = this.spec;
    if (a["kind"] === "navigate") {
      if (s.openerVanishes && this.opened) this.gone = true;
      if (s.panel !== "toggle") this.panelOpen = false;
      this.innerOpen = false;
      return super.act(a);
    }
    if (a["kind"] === "key") {
      this.keys.push(String(a["key"]));
      if (a["key"] === "Escape") {
        if (this.popupOpen) this.popupOpen = false;
        else if (this.open) this.open = null;
        else if ((s.panel ?? "escape") === "escape") this.panelOpen = this.innerOpen = false;
      }
      return { ok: true };
    }
    if (a["kind"] !== "click") return { ok: true };
    const r = this.refs().find((x) => x.name === a["text"]);
    if (!r) return { ok: false, summary: "not found" };
    const popupButton = r.name === SKIP_POPUP || r.name === NEVER_AGAIN;
    if ((this.popupOpen && !popupButton) || this.open) return { ok: false, summary: "covered by a dialog" };
    this.clicked.push(r.name);
    if (popupButton) {
      this.popupOpen = false;
      return { ok: true };
    }
    if (r.name === s.opener) {
      this.opened = true;
      this.panelOpen = s.panel === "toggle" ? !this.panelOpen : true;
      return { ok: true };
    }
    if (r.name === s.inner?.opener) {
      this.innerOpen = true;
      return { ok: true };
    }
    const item = (s.items ?? []).find((e) => this.labelOf(e) === r.name);
    const key = item?.name ?? r.name;
    if (item?.role === "switch" || /: (ON|OFF)$/.test(r.name)) {
      if (this.on.has(key)) this.on.delete(key);
      else this.on.add(key);
    } else this.open = { name: r.name, kind: "escape" };
    return { ok: true };
  }
}

const ORDINARY = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel"];

test("D108g: a one-time welcome popup does not cause a load before every press", async () => {
  const runOnce = async (n: number) => {
    const names = ORDINARY.slice(0, n);
    const app = new PanelApp({ start: names, popup: true });
    const out = await setupDialog(app).go();
    for (const name of names) assert.ok(app.clicked.includes(name), `${name} pressed: ${JSON.stringify(out.skipped)}`);
    assert.equal(app.popupOpen, false);
    return app.loads;
  };
  const few = await runOnce(3);
  const many = await runOnce(8);
  assert.equal(many, few, `loads grow with the number of features: ${few} for 3, ${many} for 8`);
  assert.ok(many <= 3, `${many} loads`);
});

test("D108g: layer switches are tried before other real buttons, and chrome last", async () => {
  const app = new PanelApp({
    start: ["Help", "Draw", "Search"],
    opener: "DATA LAYERS",
    items: [{ name: "Satellites: OFF" }, { name: "Rail: OFF" }, { name: "Weather overlay", role: "switch" }],
  });
  const t = setupDialog(app);
  const features = new FeatureList(MAP_ORIGIN);
  const first = app.view();
  features.add({ ...first, refs: first.refs.filter((r) => r.name === "DATA LAYERS") });
  features.add(first);
  await exploreObjectives({ seed: noSeed, features, surface: t.surface, limitMs: 600_000, now: Date.now, readyGapMs: 0 });
  assert.deepEqual(firstPresses(app.clicked), ["DATA LAYERS", "Satellites", "Rail", "Weather overlay", "Draw", "Search", "Help"]);
});

test("D108g: a panel the app remembers as open is not closed by pressing its opener again", async () => {
  const app = new PanelApp({ start: [], opener: "DATA LAYERS", items: [{ name: "Rail: OFF" }], panel: "toggle" });
  const t = setupDialog(app);
  known(app, t.features, "DATA LAYERS");
  t.features.markDone(t.features.all().find((f) => f.name === "DATA LAYERS")!);
  app.panelOpen = true;
  const out = await t.go();
  const at = app.clicked.indexOf("Rail: OFF");
  assert.ok(at >= 0, `Rail pressed: ${app.clicked.join(", ")} ${JSON.stringify(out.skipped)}`);
  assert.ok(!app.clicked.slice(0, at).includes("DATA LAYERS"), app.clicked.join(", "));
  assert.equal(t.saves.length, 1, JSON.stringify(out.skipped));
});

test("D108g: a switch skill behind a panel exploring opened has the opener click among its recorded steps", async () => {
  const app = new PanelApp({ start: [], opener: "DATA LAYERS", items: [{ name: "Rail: OFF" }, { name: "Bike lanes: OFF" }], panel: "toggle" });
  const t = setupDialog(app);
  let steps: string[] = [];
  const switchSkills: string[][] = [];
  const act = app.act.bind(app);
  app.act = (a) => {
    const r = act(a);
    if (r.ok && a["kind"] === "click") steps.push(String(a["text"]));
    return r;
  };
  t.surface.drop = async () => {
    steps = [];
  };
  const save = t.surface.save;
  t.surface.save = async (name, goal) => {
    if (goal?.check?.kind === "switch") switchSkills.push(steps);
    steps = [];
    return save(name, goal);
  };
  const out = await t.go();
  assert.equal(switchSkills.length, 2, JSON.stringify(out.skipped));
  for (const rec of switchSkills) {
    const sw = rec.findIndex((c) => /: (ON|OFF)$/.test(c));
    assert.ok(sw >= 0 && rec.slice(0, sw).includes("DATA LAYERS"), `recorded: ${rec.join(" / ")}`);
  }
});

test("D108g: features whose path cannot be replayed are skipped without a load each", async () => {
  const runOnce = async (n: number) => {
    const app = new PanelApp({ start: [], opener: "More tools", items: ORDINARY.slice(0, n).map((name) => ({ name })), panel: "stuck", openerVanishes: true });
    const out = await setupDialog(app).go();
    for (const name of ORDINARY.slice(0, n)) assert.ok(!app.clicked.includes(name));
    assert.ok(out.skipped.length >= 1);
    return app.loads;
  };
  const few = await runOnce(2);
  const many = await runOnce(7);
  assert.equal(many, few, `loads grow with the number of unreachable features: ${few} for 2, ${many} for 7`);
});

test("D108g: popup, key, close and collapse buttons are chrome", () => {
  for (const n of ["Use Project keys: POWER UP · 12 KEYS WAITING", "Project keys", "Manage keys", "USE CHATGPT OAUTH", "Close chat", "Close voice panel", "DISMISS", "SKIP · ESC", "Don't show this again", "NOT NOW", "Collapse DATA LAYERS", "Tour"]) assert.equal(isChrome({ name: n }), true, n);
});

test("D108g: features with similar words are not chrome", () => {
  for (const n of ["Satellites: OFF", "Bike Share", "Delete account", "Key events", "Road closures", "Directions: OFF", "Close approaches"]) assert.equal(isChrome({ name: n }), false, n);
});

test("D108g: a live number in a button name does not make the waits after a press run to their cap", async () => {
  const app = new PanelApp({ start: ["Alpha", "Bravo", "Charlie"], live: "Aircraft" });
  const t = setupDialog(app);
  let clock = 0;
  const waits: number[] = [];
  let pressing = false;
  app.onAct = (kind) => {
    pressing = kind === "click";
    if (pressing) waits.push(0);
  };
  await exploreObjectives({
    seed: noSeed,
    features: t.features,
    surface: t.surface,
    limitMs: 10_000_000,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
      if (pressing) waits[waits.length - 1]! += ms;
    },
    readyGapMs: 250,
  });
  assert.ok(waits.length >= 3, "the features were pressed");
  assert.ok(Math.max(...waits) < 2000, `ms slept after each press: ${waits.join(", ")}`);
});

function known(app: PanelApp, features: FeatureList, opener: string, inner?: string): void {
  features.pressed(opener, app.url);
  app.panelOpen = true;
  features.add(app.view());
  if (inner) {
    features.pressed(inner, app.url);
    app.innerOpen = true;
    features.add(app.view());
  }
  features.loaded();
  app.panelOpen = app.innerOpen = false;
}

const seedOf = (...names: string[]): SeedList => ({ ...noSeed, items: names.map((name) => ({ name, kind: "read" as const, evidence: [{ source: "route", text: `${name} (route)` }] })) });

test("D108g: a seed-named control found only later does not jump ahead of the start buttons; switches there still come first", async () => {
  const app = new PanelApp({ start: ["Draw", "Search"], opener: "DATA LAYERS", items: [{ name: "Harbour cameras" }, { name: "Rail: OFF" }] });
  const t = setupDialog(app, seedOf("Harbour cameras"));
  const features = new FeatureList(MAP_ORIGIN);
  const first = app.view();
  features.add({ ...first, refs: first.refs.filter((r) => r.name === "DATA LAYERS") });
  features.add(first);
  await exploreObjectives({ seed: seedOf("Harbour cameras"), features, surface: t.surface, limitMs: 600_000, now: Date.now, readyGapMs: 0 });
  const order = firstPresses(app.clicked);
  const at = (n: string): number => order.indexOf(n);
  for (const n of ["Draw", "Search", "Rail", "Harbour cameras"]) assert.ok(at(n) >= 0, `${n} pressed: ${order.join(", ")}`);
  assert.ok(at("Harbour cameras") > Math.max(at("Draw"), at("Search")), order.join(", "));
  assert.ok(at("Rail") < at("Harbour cameras"), order.join(", "));
});

test("D108g: only the first two of a series are tried before the other controls, and all are tried in the end", async () => {
  const numbered = ["View", "Quay", "Point", "Basin", "Steps", "Light", "Bridge", "Ridge"].map((w, i) => `${i + 1}. Harbour ${w}`);
  const jumps = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot"].map((w) => `Jump to ${w}`);
  const others = ["Draw", "Search", "More tools", "Measure distance"];
  const app = new PanelApp({ start: ["Draw", "Search"], opener: "Places", items: [...numbered, ...jumps, "More tools"].map((name) => ({ name })), inner: { opener: "More tools", items: ["Measure distance"] } });
  const t = setupDialog(app);
  known(app, t.features, "Places", "More tools");
  assert.equal(t.features.pending().length, 3 + numbered.length + jumps.length + 2);
  const out = await t.go();
  const order = firstPresses(app.clicked);
  for (const n of [...others, ...numbered, ...jumps]) assert.ok(order.includes(n), `${n} pressed: ${JSON.stringify(out.skipped)}`);
  const lastOther = Math.max(...others.map((n) => order.indexOf(n)));
  for (const series of [numbered, jumps]) {
    const early = series.filter((n) => order.indexOf(n) < lastOther);
    assert.deepEqual(early.filter((n) => !series.slice(0, 2).includes(n)), [], order.join(", "));
  }
});

test("D108g: the seed pass does not press chrome ahead of the ordinary controls", async () => {
  const app = new PanelApp({ start: ["Copy share link", "Draw", "Search"] });
  const t = setupDialog(app, seedOf("Copy share link"));
  await t.go();
  assert.deepEqual(firstPresses(app.clicked), ["Draw", "Search", "Copy share link"]);
});

test("D108g: a missing control costs no retry load; an opener that fails on a reused view gets one", async () => {
  const runOnce = async (names: string[], failSecondOpen = false) => {
    const spec: PanelSpec = { start: ["Draw"], opener: "Places", items: names.map((name) => ({ name })) };
    const app = new PanelApp(spec);
    const t = setupDialog(app);
    known(app, t.features, "Places");
    spec.items = [{ name: "Alpha" }];
    if (failSecondOpen) {
      const act = app.act.bind(app);
      let opens = 0;
      app.act = (a) => (a["kind"] === "click" && a["text"] === "Places" && ++opens === 2 ? { ok: false, summary: "not ready" } : act(a));
    }
    await t.go();
    assert.ok(app.clicked.includes("Alpha"), app.clicked.join(", "));
    return app.loads;
  };
  const base = await runOnce(["Alpha"]);
  assert.equal(await runOnce(["Alpha"], true), base + 1, "one retry load when the opener click fails");
  assert.equal(await runOnce(["Alpha", "Ghost entry"]), base, "no retry load for a control that is not behind its panel");
});

class HashApp extends PanelApp {
  override act(a: Record<string, unknown>): { ok: boolean; summary?: string } {
    const r = super.act(a);
    if (a["kind"] === "navigate") {
      const q = new URLSearchParams(new URL(this.url).hash.slice(1));
      for (const n of (q.get("l") ?? "").split(",").filter(Boolean)) this.on.add(n);
      this.panelOpen = q.get("ui") === "layers";
    } else if (r.ok) {
      const q = new URLSearchParams();
      if (this.on.size > 0) q.set("l", [...this.on].join(","));
      if (this.panelOpen) q.set("ui", "layers");
      this.url = `${MAP_ORIGIN}/${q.size > 0 ? `#${q}` : ""}`;
    }
    return r;
  }
}

test("D108g: every saved screen skill starts on the clean start address, and a hash route is kept", async () => {
  const runOnce = async (app: PanelApp, address: string) => {
    app.url = address;
    const t = setupDialog(app);
    const starts: unknown[] = [];
    const visited: unknown[] = [];
    const save = t.surface.save;
    t.surface.save = async (name, goal) => {
      starts.push((goal as { start?: string } | undefined)?.start);
      return save(name, goal);
    };
    const act = app.act.bind(app);
    app.act = (a) => {
      if (a["kind"] === "navigate") visited.push(a["url"]);
      return act(a);
    };
    const out = await t.go();
    assert.ok(visited.length > 0);
    assert.deepEqual([...new Set(visited)], [address], `loaded: ${visited.join(", ")}`);
    assert.ok(starts.length >= 2, JSON.stringify(out.skipped));
    assert.deepEqual(starts, starts.map(() => address));
    return starts.length;
  };
  const saves = await runOnce(new HashApp({ start: ["Draw", "Search"], opener: "DATA LAYERS", items: [{ name: "Rail: OFF" }, { name: "Bike lanes: OFF" }], panel: "stuck" }), `${MAP_ORIGIN}/`);
  assert.ok(saves >= 4, `${saves} skills`);
  for (const route of [`${MAP_ORIGIN}/#/settings`, `${MAP_ORIGIN}/#!x`]) await runOnce(new PanelApp({ start: ["Draw", "Search"] }), route);
});

test("D108g: a switch that a layer switch reveals has the panel opener as its whole path", async () => {
  const app = new PanelApp({ start: [], opener: "DATA LAYERS", items: [{ name: "Rail: OFF" }], reveals: { by: "Rail: OFF", name: "Stations: OFF" } });
  const t = setupDialog(app);
  await t.go();
  const found = t.features.all().find((f) => f.name.startsWith("Stations"));
  assert.ok(found, "the revealed switch was found");
  assert.deepEqual(found.path, ["DATA LAYERS"]);
});

class SlowSwitchApp extends PanelApp {
  private waiting = 0;
  override refs(): Array<{ ref: string; role: string; name: string; checked?: boolean }> {
    return super.refs().map((r) => (this.waiting > 0 && r.name === "Rail: OFF" ? { ...r, name: "Rail: ENABLING" } : r));
  }
  override view(): ExploreView {
    const v = super.view();
    if (this.waiting > 0 && --this.waiting === 0) this.on.add("Rail: OFF");
    return v;
  }
  override act(a: Record<string, unknown>): { ok: boolean; summary?: string } {
    if (a["kind"] === "navigate") this.waiting = 0;
    if (a["kind"] === "click" && a["text"] === "Rail: ENABLING") return { ok: true };
    if (a["kind"] === "click" && a["text"] === "Rail: OFF" && this.waiting === 0) {
      this.clicked.push("Rail: OFF");
      this.waiting = 3;
      return { ok: true };
    }
    return super.act(a);
  }
}

test("D108g: a layer switch that takes a while is switched off again and the next feature needs no load", async () => {
  const app = new SlowSwitchApp({ start: [], opener: "DATA LAYERS", items: [{ name: "Rail: OFF" }, { name: "Legend" }] });
  const t = setupDialog(app);
  const log: Array<{ what: string; on: number; open: boolean }> = [];
  const act = app.act.bind(app);
  app.act = (a) => {
    log.push({ what: String(a["kind"] === "click" ? a["text"] : a["kind"]), on: app.on.size, open: app.panelOpen });
    return act(a);
  };
  const out = await t.go();
  const from = log.findIndex((x) => x.what === "Rail: OFF");
  const next = log.findIndex((x) => x.what === "Legend");
  const trail = log.map((x) => x.what).join(" / ");
  assert.ok(from >= 0 && next > from, `${trail} ${JSON.stringify(out.skipped)}`);
  const between = log.slice(from + 1, next + 1);
  assert.ok(!between.some((x) => x.what === "navigate"), `no load between the switch and the next feature: ${trail}`);
  assert.ok(between.some((x) => x.what === "DATA LAYERS" && x.on === 0 && !x.open), `layer off and panel closed: ${trail}`);
});

test("D108g: with every look feeding the feature list, what a layer switch reveals still has the panel opener as its path", async () => {
  const app = new PanelApp({ start: [], opener: "DATA LAYERS", items: [{ name: "Rail: OFF" }], reveals: { by: "Rail: OFF", name: "Stations: OFF" } });
  const t = setupDialog(app);
  t.surface.look = async () => {
    const v = app.view();
    t.features.add(v);
    return v;
  };
  await t.go();
  const found = t.features.all().find((f) => f.name.startsWith("Stations"));
  assert.ok(found, "the revealed switch was found");
  assert.deepEqual(found.path, ["DATA LAYERS"]);
});

class TwoPanelApp extends DialogApp {
  private shown: string | null = null;
  private readonly panels: Record<string, string[]>;
  constructor(panels: Record<string, string[]>) {
    super([]);
    this.panels = panels;
  }
  override refs(): Array<{ ref: string; role: string; name: string }> {
    const inside = this.shown === null ? [] : this.panels[this.shown]!.map((n) => (this.on.has(n) ? n.replace(/OFF$/, "ON") : n));
    const names = [...Object.keys(this.panels), ...inside, ...(this.open ? [`${this.open.name} panel text`] : [])];
    return names.map((name, i) => ({ ref: `e${i + 1}`, role: this.open && name === `${this.open.name} panel text` ? "heading" : "button", name }));
  }
  override act(a: Record<string, unknown>): { ok: boolean; summary?: string } {
    if (a["kind"] === "navigate") {
      this.shown = null;
      return super.act(a);
    }
    if (a["kind"] === "key") {
      if (a["key"] === "Escape") {
        if (this.open) this.open = null;
        else this.shown = null;
      }
      return { ok: true };
    }
    if (a["kind"] !== "click") return { ok: true };
    const r = this.refs().find((x) => x.name === a["text"]);
    if (!r) return { ok: false, summary: "not found" };
    if (this.open) return { ok: false, summary: "covered by a dialog" };
    this.clicked.push(r.name);
    const key = r.name.replace(/ON$/, "OFF");
    if (this.panels[r.name]) this.shown = r.name;
    else if (/: (ON|OFF)$/.test(r.name)) {
      if (this.on.has(key)) this.on.delete(key);
      else this.on.add(key);
    } else this.open = { name: r.name, kind: "escape" };
    return { ok: true };
  }
}

test("D108g: panels take turns, so a long switch panel does not keep the other panel waiting", async () => {
  const switches = Array.from({ length: 14 }, (_, i) => `L${String(i + 1).padStart(2, "0")}`);
  const tools = ["Draw", "Import", "Measure"];
  const app = new TwoPanelApp({ Layers: switches.map((n) => `${n}: OFF`), Tools: tools });
  const t = setupDialog(app);
  const out = await t.go();
  const order = firstPresses(app.clicked);
  for (const n of [...switches, ...tools]) assert.ok(order.includes(n), `${n} pressed: ${order.join(", ")} ${JSON.stringify(out.skipped)}`);
  for (const n of tools) assert.ok(order.indexOf(n) < order.indexOf("L07"), `${n} before the 7th switch: ${order.join(", ")}`);
  for (const n of switches.slice(0, 6)) assert.ok(order.indexOf(n) < Math.min(...tools.map((x) => order.indexOf(x))), `${n} before the tools: ${order.join(", ")}`);
});

test("D108g: buttons that make or remove something are tried after everything else, the seed pass included", async () => {
  const runOnce = async (news: string) => {
    const late = ["NEW SCENE", "+ CAPTURE SHOT", "UPDATE SHOT", "DEL"];
    const app = new PanelApp({ start: [...late, "Create route", "Help", news, "Delivery routes"], opener: "DATA LAYERS", items: [{ name: "Ports" }] });
    const t = setupDialog(app, seedOf("NEW SCENE"));
    const out = await t.go();
    const order = firstPresses(app.clicked);
    const others = ["Help", "News", "Delivery routes", "DATA LAYERS", "Ports"];
    for (const n of [...others, ...late]) assert.ok(order.includes(n), `${n} pressed: ${order.join(", ")} ${JSON.stringify(out.skipped)}`);
    const lastOther = Math.max(...others.map((n) => order.indexOf(n)));
    for (const n of [...late, "Create route"].filter((x) => order.includes(x))) assert.ok(order.indexOf(n) > lastOther, `${n} comes last: ${order.join(", ")}`);
  };
  await runOnce("News");
  await runOnce("News: OFF");
});

class DeepPanelApp extends TwoPanelApp {
  private deep = false;
  private readonly sub: { opener: string; items: string[] };
  constructor(panels: Record<string, string[]>, sub: { opener: string; items: string[] }) {
    super(panels);
    this.sub = sub;
  }
  override refs(): Array<{ ref: string; role: string; name: string }> {
    const out = super.refs();
    if (this.deep && out.some((r) => r.name === this.sub.opener)) for (const name of this.sub.items) out.push({ ref: `e${out.length + 1}`, role: "button", name });
    return out;
  }
  override act(a: Record<string, unknown>): { ok: boolean; summary?: string } {
    if (a["kind"] === "navigate" || (a["kind"] === "key" && a["key"] === "Escape" && !this.open)) this.deep = false;
    const r = super.act(a);
    if (r.ok && a["text"] === this.sub.opener) {
      this.open = null;
      this.deep = true;
    }
    return r;
  }
}

test("D108g: everything behind one panel is tried before anything two panels deep", async () => {
  const switches = Array.from({ length: 9 }, (_, i) => `L0${i + 1}`);
  const deep = ["Harbour", "Airport", "Stadium"];
  const app = new DeepPanelApp({ Layers: switches.map((n) => `${n}: OFF`), Tools: ["Draw", "Presets"] }, { opener: "Presets", items: deep });
  const t = setupDialog(app);
  const out = await t.go();
  const order = firstPresses(app.clicked);
  const one = [...switches, "Draw", "Presets"];
  for (const n of [...one, ...deep]) assert.ok(order.includes(n), `${n} pressed: ${order.join(", ")} ${JSON.stringify(out.skipped)}`);
  assert.ok(Math.max(...one.map((n) => order.indexOf(n))) < Math.min(...deep.map((n) => order.indexOf(n))), order.join(", "));
});

test("D108g: after two controls of a panel in a row are not found, the rest of that panel waits", async () => {
  const camera = ["Zoom", "Pan", "Tilt", "Roll"];
  const panels: Record<string, string[]> = { Camera: camera, Other: ORDINARY };
  const app = new TwoPanelApp(panels);
  const t = setupDialog(app);
  for (const opener of ["Camera", "Other"]) {
    t.features.pressed(opener, app.url);
    app.act({ kind: "click", text: opener });
    t.features.add(app.view());
    t.features.loaded();
    app.act({ kind: "key", key: "Escape" });
  }
  app.clicked.length = 0;
  panels["Camera"] = [];
  const visits: string[] = [];
  const mark = t.features.markDone.bind(t.features);
  t.features.markDone = (f) => {
    visits.push(f.name);
    mark(f);
  };
  await t.go();
  for (const n of [...camera, ...ORDINARY]) assert.ok(visits.includes(n), `${n} visited: ${visits.join(", ")}`);
  const later = Math.max(visits.indexOf(ORDINARY[6]!), visits.indexOf(ORDINARY[7]!));
  for (const n of ["Tilt", "Roll"]) assert.ok(visits.indexOf(n) > later, `${n} waits: ${visits.join(", ")}`);
});

test("D108g: the result counts the features pressed, and the ones still waiting when the time was up", async () => {
  const mk = () => new DialogApp(["Alpha", "Bravo", "Charlie", "Delta", "Echo"].map((name, i) => ({ name, kind: (["switch", "escape", "escape", "switch", "escape"] as Kind[])[i]! })));
  const full = mk();
  const t1 = setupDialog(full);
  const out1 = await t1.go();
  assert.equal(out1.tried, 5, JSON.stringify(out1.skipped));
  assert.equal(out1.untried, 0);
  assert.equal(out1.timeUp, false);
  const app = mk();
  const features = new FeatureList(MAP_ORIGIN);
  features.add(app.view());
  let clock = 0;
  let featureClicks = 0;
  const surface: ObjectiveSurface = {
    look: async () => app.view(),
    act: async (req) => {
      const a = req as unknown as Record<string, unknown>;
      if (a["kind"] === "click") {
        clock += 1000;
        if (!/^Close /.test(String(a["text"]))) featureClicks++;
      }
      return app.act(a);
    },
    save: async (name) => ({ name, updated: false }),
    drop: async () => undefined,
  };
  const out = await exploreObjectives({ seed: noSeed, features, surface, limitMs: 2500, now: () => clock, readyGapMs: 0 });
  assert.equal(out.timeUp, true);
  assert.ok(out.tried >= 1 && out.tried < 5, `tried ${out.tried}`);
  assert.ok(out.untried >= 1, `untried ${out.untried}`);
  assert.equal(out.tried + out.untried, 5);
  assert.equal(out.skipped.filter((s) => s.why === "the time was up").length, out.untried);
  assert.ok(out.tried <= featureClicks, `tried ${out.tried} presses, ${featureClicks} clicks on features`);
});

class LateSwitchApp extends DialogApp {
  private late: { name: string; looksLeft: number } | null = null;
  slow = new Set<string>();
  looksAfter = 0;
  override refs() {
    return super.refs();
  }
  override view(): ExploreView {
    if (this.late) {
      this.looksAfter++;
      this.late.looksLeft--;
      if (this.late.looksLeft <= 0) {
        this.on.add(this.late.name);
        this.late = null;
      }
    }
    return super.view();
  }
  override act(a: Record<string, unknown>): { ok: boolean; summary?: string } {
    if (a["kind"] === "click") {
      const m = /^(.*): OFF$/.exec(String(a["text"]));
      if (m && this.slow.has(m[1]!)) {
        this.clicked.push(String(a["text"]));
        if (m[1] === "Satellites") this.late = { name: m[1]!, looksLeft: 2 };
        return { ok: true };
      }
    }
    return super.act(a);
  }
}

test("D108g: a switch that flips on the second look after the press is saved, one that never flips is skipped after three extra looks", async () => {
  const app = new LateSwitchApp([
    { name: "Satellites", kind: "switch" },
    { name: "Rail", kind: "switch" },
  ]);
  app.slow.add("Satellites");
  app.slow.add("Rail");
  const features = new FeatureList(MAP_ORIGIN);
  features.add(app.view());
  app.looksAfter = 0;
  const saves: string[] = [];
  const surface: ObjectiveSurface = {
    look: async () => app.view(),
    act: async (req) => app.act(req as unknown as Record<string, unknown>),
    save: async (name) => {
      saves.push(name);
      return { name, updated: false };
    },
    drop: async () => undefined,
  };
  const out = await exploreObjectives({ seed: noSeed, features, surface, limitMs: 600_000, now: Date.now, readyGapMs: 0 });
  assert.ok(saves.some((n) => /satellites/i.test(n)), `saved ${JSON.stringify(saves)}; skipped ${JSON.stringify(out.skipped)}`);
  assert.ok(out.saved.some((n) => /satellites/i.test(String(n))), JSON.stringify(out.saved));
  const rail = out.skipped.find((s) => /rail/i.test(s.name));
  assert.ok(rail, `skipped ${JSON.stringify(out.skipped)}`);
  assert.match(rail!.why, /changed nothing I could confirm/);
  assert.ok(!saves.some((n) => /rail/i.test(n)));
});

// ---- characterization: pins exploreObjectives as it is, before it is split into modules (N24) ----

/** PanelApp plus a list of items with a card, and controls that change the whole app. Every click moves the clock by one. */
class SnapshotApp extends PanelApp {
  clock = 0;
  acts: string[] = [];
  private selected: string | undefined;
  private dark = false;
  private lang = "English EN";
  constructor() {
    super({
      start: ["Vessels", "Reports", "Weather radar", "Compass", "Planner", "Bridges", "Tides", "Buoys", "Anchors", "Delete account"],
      opener: "Layers",
      items: [{ name: "Rail: OFF" }, { name: "Grid", role: "switch" }],
    });
  }
  override refs(): Array<{ ref: string; role: string; name: string; checked?: boolean; pressed?: boolean; heading?: string }> {
    const out: Array<{ role: string; name: string; checked?: boolean; pressed?: boolean; heading?: string }> = [...super.refs()];
    out.push({ role: "button", name: `Dark mode: ${this.dark ? "ON" : "OFF"}` });
    for (const name of ["English EN", "Deutsch DE", "Français FR"]) out.push({ role: "button", name, pressed: this.lang === name });
    out.push({ role: "button", name: "Metric units" });
    for (const name of ["Alpha", "Bravo"]) out.push({ role: "link", name, heading: "Items in view" });
    if (this.selected) out.push({ role: "heading", name: this.selected }, { role: "button", name: "Follow" });
    return out.map((e, i) => ({ ...e, ref: `e${i + 1}` }));
  }
  override act(a: Record<string, unknown>): { ok: boolean; summary?: string } {
    this.acts.push([a["kind"], a["text"] ?? a["key"] ?? a["url"]].join(" ").replace(MAP_ORIGIN, ""));
    if (a["kind"] === "click") this.clock++;
    if (a["kind"] === "navigate") {
      this.selected = undefined;
      this.dark = false;
      this.lang = "English EN";
    }
    const name = String(a["text"]);
    if (a["kind"] === "click" && !this.open && this.refs().some((r) => r.name === name)) {
      if (name === "Alpha" || name === "Bravo") this.selected = name;
      else if (name === "Follow") this.url = `${MAP_ORIGIN}/map?follow=${this.selected}`;
      else if (name.startsWith("Dark mode: ")) this.dark = !this.dark;
      else if (/^(English EN|Deutsch DE|Français FR)$/.test(name)) this.lang = name;
      else return super.act(a);
      this.clicked.push(name);
      return { ok: true };
    }
    return super.act(a);
  }
}

async function snapshotRun(limitMs: number, updatedName = "Weather radar") {
  const app = new SnapshotApp();
  const features = new FeatureList(MAP_ORIGIN);
  features.add(app.view());
  const saves: string[] = [];
  const tries: string[] = [];
  const route = (name: string): SeedItem => ({ name, kind: "read", evidence: [{ source: "route", text: `${name} (route)` }] });
  const tooled = (name: string, kind: "read" | "change", source: "tool" | "api" = "tool"): SeedItem => ({ name, kind, evidence: [{ source, text: `${name} (${source})` }], ...(source === "tool" ? { tool: { name } as unknown as NonNullable<SeedItem["tool"]> } : {}) });
  const items: SeedItem[] = [
    { name: "Remembered theme", kind: "read", evidence: [{ source: "storage", text: "theme" }] },
    { name: "Look around", kind: "read", evidence: [{ source: "script", text: "look" }] },
    tooled("List vessels", "read"),
    tooled("List ports", "read"),
    tooled("Delete reports", "change"),
    tooled("Count aircraft", "read", "api"),
    tooled("Show depth soundings", "read", "api"),
    route("Weather radar"),
    { name: 'The "basemap" setting in the address', kind: "read", evidence: [{ source: "address", text: "basemap (read from the page address)" }] },
    route("Show timeline"),
    route("Follow aircraft"),
    route("Harbour charts"),
    route("Pilot notes"),
    route("Dock fees"),
    route("Signal flags"),
    route("Compass heading"),
  ];
  const surface: ObjectiveSurface = {
    look: async () => app.view(),
    act: async (req) => app.act(req as unknown as Record<string, unknown>),
    save: async (name, goal) => {
      if (name === "Use Compass" || name === "Compass heading") throw new Error("nothing new was recorded since the last saved skill");
      saves.push(JSON.stringify({ name, goal }));
      return { name, updated: name === updatedName };
    },
    drop: async () => undefined,
    tool: async (i) => (i.kind === "change" ? {} : { way: { via: "mcp", endpoint: "/mcp", steps: [{ tool: i.name, kind: "read" }] } as unknown as ToolWay, data: i.name === "List vessels" ? [{ id: 1, name: "x", token: "t" }] : [] }),
    read: async (i) => (i.name === "Count aircraft" ? { data: { total: 3 } } : i.name === "Show depth soundings" ? { data: [] } : undefined),
    savedState: { keep: async () => true, seal: () => undefined, putBack: async () => false },
  };
  const skips: Record<string, Record<string, unknown>> = {
    "Harbour charts": { action: "skip", skip: "covered" },
    "Pilot notes": { action: "skip", skip: "left_alone", skipWhy: "you told me to leave it" },
    "Dock fees": { action: "skip", skip: "gave_up", skipWhy: "it failed every way twice" },
    "Signal flags": { action: "recheck", recheck: "Raise flags" },
    Bridges: { action: "skip", skip: "covered" },
    Tides: { action: "skip", skip: "left_alone", skipWhy: "you told me to leave it" },
    Buoys: { action: "skip", skip: "gave_up", skipWhy: "it failed every way twice" },
    Anchors: { action: "recheck", recheck: "Drop anchor" },
  };
  const plan = {
    priorityOf: (name: string) => (name === "Signal flags" || name === "Planner" ? 0 : 2),
    decide: (ask: { name: string; ways: string[] }) => ({ ...(skips[ask.name] ?? { action: "try" }), ways: ask.ways, key: ask.name }),
    journal: { items: { "Harbour charts": { skill: "Open harbour charts" } } },
    ctx: {},
  } as unknown as ExplorePlan;
  const known: KnownSkill[] = [
    { name: "Show timeline", status: "working" },
    { name: "Open the route planner", objective: "Open the route planner", status: "working", controls: ["Planner"] },
  ];
  const out = await exploreObjectives({ seed: { ...noSeed, items }, features, surface, limitMs, now: () => app.clock, readyGapMs: 0, plan, known, onTry: (t) => void tries.push(JSON.stringify(t)) });
  // every field of the result, one line per list entry
  const result = Object.fromEntries(Object.entries(out).map(([k, v]) => [k, Array.isArray(v) ? v.map((x) => JSON.stringify(x)) : v]));
  return { result, tries, acts: app.acts, saves };
}

/** The snapshot's one-line JSON rows as values, so the order of keys inside a row is not part of the pin (list order still is). */
const rows = (v: unknown): unknown => JSON.parse(JSON.stringify(v), (_k, x: unknown) => (typeof x === "string" && x.startsWith("{") ? JSON.parse(x) : x));

test("one run through both passes gives the same result (snapshot)", async () => {
  const full = await snapshotRun(1_000_000);
  // With an updated skill in the run, today's card pass misses its own save ("Follow aircraft" stays not reached); without one it marks it.
  const noUpdate = await snapshotRun(1_000_000, "");
  const snapshot = { ...full, short: (await snapshotRun(1)).result, noUpdateCoverage: noUpdate.result["coverage"] };
  assert.deepEqual(rows(snapshot), rows({
    result: {
      saved: [
        '"List vessels"',
        '"Count aircraft"',
        '"Use Layers"',
        '"Turn Rail on"',
        '"Turn Grid on and off"',
        '"Follow [item]"',
      ],
      updated: [
        '"Weather radar"',
      ],
      viaTool: [
        "{\"name\":\"List vessels\",\"words\":\"uses the app's own tool \\\"List vessels\\\" (read): only looks, so it runs without asking\"}",
      ],
      alreadyCovered: [
        '{"name":"Signal flags","skill":"Raise flags"}',
        '{"name":"Show timeline","skill":"Show timeline"}',
        '{"name":"Harbour charts","skill":"Open harbour charts"}',
        '{"name":"Planner","skill":"Open the route planner"}',
        '{"name":"Bridges","skill":"an earlier run"}',
        '{"name":"Anchors","skill":"Drop anchor"}',
      ],
      rechecks: [
        '{"name":"Signal flags","kind":"ability","skill":"Raise flags"}',
        '{"name":"Show timeline","kind":"ability","skill":"Show timeline"}',
        '{"name":"Planner","kind":"feature","skill":"Open the route planner"}',
        '{"name":"Anchors","kind":"feature","skill":"Drop anchor"}',
      ],
      appWide: [
        '{"kind":"theme","name":"Dark mode: OFF","restored":true}',
        '{"kind":"language","name":"Deutsch DE","restored":true}',
      ],
      appChanged: [],
      startViewMissing: [],
      tried: 7,
      untried: 0,
      trail: [
        '{"name":"Signal flags","kind":"ability","outcome":"covered","skipped":"covered","skill":"Raise flags","presses":0,"available":["click"],"text":"Signal flags (route)"}',
        '{"name":"Look around","kind":"ability","outcome":"failed","why":"\\"Look around\\" is too vague to be an objective","presses":0,"available":["click"],"text":"look"}',
        '{"name":"List vessels","kind":"ability","way":"tool","outcome":"covered","skill":"List vessels","presses":0,"available":["tool","read","click"],"text":"List vessels (tool)"}',
        '{"name":"List ports","kind":"ability","way":"click","outcome":"failed","why":"I called its tool read-only and nothing came back, and I found no control on the screen that reaches it","presses":0,"available":["tool","read","click"],"text":"List ports (tool)","earlier":[{"way":"tool","why":"I called its tool read-only and nothing came back"},{"way":"read","why":"it gave no data"}]}',
        "{\"name\":\"Delete reports\",\"kind\":\"ability\",\"way\":\"tool\",\"outcome\":\"left_alone\",\"why\":\"it would change something, so it needs your approval\",\"presses\":0,\"available\":[\"tool\",\"click\"],\"text\":\"Delete reports (tool)\",\"earlier\":[{\"way\":\"tool\",\"why\":\"the app's tool gave no way\"}]}",
        '{"name":"Count aircraft","kind":"ability","way":"read","outcome":"covered","skill":"Count aircraft","presses":0,"available":["read","click"],"text":"Count aircraft (api)"}',
        '{"name":"Show depth soundings","kind":"ability","way":"read","outcome":"failed","why":"I called it read-only and nothing came back","presses":0,"available":["read","click"],"text":"Show depth soundings (api)"}',
        '{"name":"Weather radar","kind":"ability","way":"click","outcome":"covered","skill":"Weather radar","presses":1,"available":["click"],"text":"Weather radar (route)","control":"Weather radar"}',
        '{"name":"The \\"basemap\\" setting in the address","kind":"ability","way":"address","outcome":"left_alone","why":"not a control: a page address setting","presses":0,"available":["address","click"],"text":"basemap (read from the page address)"}',
        '{"name":"Show timeline","kind":"ability","outcome":"covered","skipped":"covered","skill":"Show timeline","presses":0,"available":["click"],"text":"Show timeline (route)"}',
        '{"name":"Follow aircraft","kind":"ability","way":"click","outcome":"not_reached","why":"needs a selection: no control on the main screen, it may appear after selecting an item","presses":0,"available":["click"],"text":"Follow aircraft (route)"}',
        '{"name":"Harbour charts","kind":"ability","outcome":"covered","skipped":"covered","skill":"Open harbour charts","presses":0,"available":["click"],"text":"Harbour charts (route)"}',
        '{"name":"Pilot notes","kind":"ability","outcome":"left_alone","skipped":"left_alone","why":"you told me to leave it","presses":0,"available":["click"],"text":"Pilot notes (route)"}',
        '{"name":"Compass heading","kind":"ability","way":"click","outcome":"failed","why":"pressing it changed nothing I could record","presses":1,"available":["click"],"text":"Compass heading (route)","control":"Compass"}',
        '{"name":"Remembered theme","kind":"ability","outcome":"not_reached","why":"it is a setting the page remembers, not an ability on its own","presses":0,"available":["click"],"text":"theme"}',
        '{"name":"Dock fees","kind":"ability","outcome":"failed","skipped":"gave_up","why":"it failed every way twice","presses":0,"available":["click"],"text":"Dock fees (route)"}',
        '{"name":"Planner","kind":"feature","outcome":"covered","presses":0,"available":["click"],"text":"Planner","skipped":"covered","skill":"Open the route planner"}',
        '{"name":"Bridges","kind":"feature","outcome":"covered","presses":0,"available":["click"],"text":"Bridges","skipped":"covered"}',
        '{"name":"Tides","kind":"feature","outcome":"left_alone","presses":0,"available":["click"],"text":"Tides","skipped":"left_alone","why":"you told me to leave it"}',
        '{"name":"Buoys","kind":"feature","outcome":"failed","presses":0,"available":["click"],"text":"Buoys","skipped":"gave_up","why":"it failed every way twice"}',
        '{"name":"Anchors","kind":"feature","outcome":"covered","presses":0,"available":["click"],"text":"Anchors","skipped":"covered","skill":"Drop anchor"}',
        '{"name":"Layers","kind":"feature","outcome":"covered","presses":1,"available":["click"],"text":"Layers","way":"click","skill":"Use Layers"}',
        '{"name":"Rail","kind":"feature","outcome":"covered","presses":1,"available":["click"],"text":"Rail: OFF","way":"click","skill":"Turn Rail on"}',
        '{"name":"Grid","kind":"feature","outcome":"covered","presses":1,"available":["click"],"text":"Grid","way":"click","skill":"Turn Grid on and off"}',
        '{"name":"Dark mode","kind":"feature","outcome":"left_alone","presses":1,"available":["click"],"text":"Dark mode: OFF","way":"click","why":"I pressed it once to see that it works and put it back; I did not keep a skill for it, because a test run of it would change the whole app again"}',
        '{"name":"English EN","kind":"feature","outcome":"left_alone","presses":0,"available":["click"],"text":"English EN","way":"click","why":"it is the choice the app uses now, so pressing it changes nothing"}',
        '{"name":"Deutsch DE","kind":"feature","outcome":"left_alone","presses":1,"available":["click"],"text":"Deutsch DE","way":"click","why":"I pressed it once to see that it works and put it back; I did not keep a skill for it, because a test run of it would change the whole app again"}',
        '{"name":"Français FR","kind":"feature","outcome":"left_alone","presses":0,"available":["click"],"text":"Français FR","way":"click","why":"it repeats Deutsch DE"}',
        '{"name":"Metric units","kind":"feature","outcome":"left_alone","presses":0,"available":["click"],"text":"Metric units","way":"click","why":"it changes how the whole app looks or reads and I could not tell how to put it back, so I did not press it"}',
      ],
      skipped: [
        '{"name":"Look around","why":"\\"Look around\\" is too vague to be an objective"}',
        '{"name":"List ports","why":"I called its tool read-only and nothing came back, and I found no control on the screen that reaches it"}',
        '{"name":"Delete reports","why":"it would change something, so it needs your approval"}',
        '{"name":"Show depth soundings","why":"I called it read-only and nothing came back"}',
        '{"name":"Follow aircraft","why":"needs a selection: no control on the main screen, it may appear after selecting an item"}',
        '{"name":"Compass heading","why":"pressing it changed nothing I could record"}',
        '{"name":"Remembered theme","why":"it is a setting the page remembers, not an ability on its own"}',
        '{"name":"Dark mode: OFF","why":"I pressed it once to see that it works and put it back; I did not keep a skill for it, because a test run of it would change the whole app again"}',
        '{"name":"English EN","why":"it is the choice the app uses now, so pressing it changes nothing"}',
        '{"name":"Deutsch DE","why":"I pressed it once to see that it works and put it back; I did not keep a skill for it, because a test run of it would change the whole app again"}',
        '{"name":"the other languages (Français FR)","why":"they repeat Deutsch DE, so I did not press each one"}',
        '{"name":"the unit choices (Metric units)","why":"they change how the whole app looks or reads and I could not tell how to put it back, so I did not press them"}',
        "{\"name\":\"the app's saved settings\",\"why\":\"I could not put them back exactly as they were before exploring, so panels or layers may be as I left them; please check the app\"}",
      ],
      timeUp: false,
      coverage: [
        '{"name":"List vessels","skillName":"List vessels","kind":"read","status":"covered","via":"tool","way":"tool","presses":0,"available":["tool","read","click"],"text":"List vessels (tool)"}',
        '{"name":"Count aircraft","skillName":"Count aircraft","kind":"read","status":"covered","via":"read","way":"read","presses":0,"available":["read","click"],"text":"Count aircraft (api)"}',
        '{"name":"Signal flags","skillName":"Raise flags","kind":"read","status":"covered","via":"screen","skipped":"covered","presses":0,"available":["click"],"text":"Signal flags (route)"}',
        '{"name":"Weather radar","skillName":"Weather radar","kind":"read","status":"covered","via":"screen","way":"click","presses":1,"available":["click"],"text":"Weather radar (route)","control":"Weather radar"}',
        '{"name":"Show timeline","skillName":"Show timeline","kind":"read","status":"covered","via":"screen","skipped":"covered","presses":0,"available":["click"],"text":"Show timeline (route)"}',
        '{"name":"Harbour charts","kind":"read","skipped":"covered","skillName":"Open harbour charts","status":"covered","via":"screen","presses":0,"available":["click"],"text":"Harbour charts (route)"}',
        '{"name":"List ports","skillName":"List ports","kind":"read","status":"failed","why":"I called its tool read-only and nothing came back, and I found no control on the screen that reaches it","way":"click","presses":0,"earlier":[{"way":"tool","why":"I called its tool read-only and nothing came back"},{"way":"read","why":"it gave no data"}],"available":["tool","read","click"],"text":"List ports (tool)"}',
        '{"name":"Show depth soundings","skillName":"Show depth soundings","kind":"read","status":"failed","why":"I called it read-only and nothing came back","way":"read","presses":0,"available":["read","click"],"text":"Show depth soundings (api)"}',
        '{"name":"Look around","skillName":"Look around","kind":"read","status":"failed","why":"\\"Look around\\" is too vague to be an objective","presses":0,"available":["click"],"text":"look"}',
        '{"name":"Compass heading","skillName":"Compass heading","kind":"read","status":"failed","why":"pressing it changed nothing I could record","way":"click","presses":1,"available":["click"],"text":"Compass heading (route)","control":"Compass"}',
        '{"name":"Dock fees","kind":"read","skipped":"gave_up","why":"it failed every way twice","status":"failed","presses":0,"available":["click"],"text":"Dock fees (route)"}',
        '{"name":"Follow aircraft","skillName":"Follow aircraft","kind":"read","status":"not_reached","notReached":"needs a selection","why":"needs a selection: no control on the main screen, it may appear after selecting an item","way":"click","presses":0,"available":["click"],"text":"Follow aircraft (route)"}',
        '{"name":"Pilot notes","kind":"read","skipped":"left_alone","why":"you told me to leave it","status":"not_reached","notReached":"refused by the guard","presses":0,"available":["click"],"text":"Pilot notes (route)"}',
        '{"name":"The \\"basemap\\" setting in the address","skillName":"Change the basemap setting","kind":"read","status":"not_reached","notReached":"not a control: a page address setting","why":"not a control: a page address setting","way":"address","presses":0,"available":["address","click"],"text":"basemap (read from the page address)"}',
        '{"name":"Remembered theme","kind":"read","status":"not_reached","notReached":"it is a setting the page remembers, not an ability on its own","why":"it is a setting the page remembers, not an ability on its own","presses":0,"available":["click"],"text":"theme"}',
        "{\"name\":\"Delete reports\",\"skillName\":\"Delete reports\",\"kind\":\"change\",\"status\":\"not_reached\",\"notReached\":\"refused by the guard\",\"why\":\"it would change something, so it needs your approval\",\"way\":\"tool\",\"presses\":0,\"earlier\":[{\"way\":\"tool\",\"why\":\"the app's tool gave no way\"}],\"available\":[\"tool\",\"click\"],\"text\":\"Delete reports (tool)\"}",
      ],
      message: "I saved 6 skills: List vessels, Count aircraft, Use Layers, Turn Rail on, Turn Grid on and off, Follow [item]. I updated one skill I already had (same objective, so no copy): Weather radar. One skill uses the app's own tools, not clicks: List vessels (\"List vessels\" (read): only looks, so it runs without asking). Already covered by a working skill, so I left them alone: Signal flags (by Raise flags); Show timeline (by Show timeline); Harbour charts (by Open harbour charts); Planner (by Open the route planner); Bridges (by an earlier run); Anchors (by Drop anchor). I tried 2 choices that change how the whole app looks or reads, once per kind, and put them back: theme (Dark mode: OFF); language (Deutsch DE). I kept no skill for them, because a test run would change the app again. I skipped Look around (\"Look around\" is too vague to be an objective), List ports (I called its tool read-only and nothing came back, and I found no control on the screen that reaches it), Delete reports (it would change something, so it needs your approval), Show depth soundings (I called it read-only and nothing came back), Follow aircraft (needs a selection: no control on the main screen, it may appear after selecting an item), Compass heading (pressing it changed nothing I could record), Remembered theme (it is a setting the page remembers, not an ability on its own), Dark mode: OFF (I pressed it once to see that it works and put it back; I did not keep a skill for it, because a test run of it would change the whole app again), English EN (it is the choice the app uses now, so pressing it changes nothing), Deutsch DE (I pressed it once to see that it works and put it back; I did not keep a skill for it, because a test run of it would change the whole app again), the other languages (Français FR) (they repeat Deutsch DE, so I did not press each one), the unit choices (Metric units) (they change how the whole app looks or reads and I could not tell how to put it back, so I did not press them), the app's saved settings (I could not put them back exactly as they were before exploring, so panels or layers may be as I left them; please check the app). Ask me to explore again to cover them.",
    },
    tries: [
      '{"item":"Look around","outcome":"failed","presses":0,"ms":0}',
      '{"item":"List vessels","way":"tool","outcome":"covered","presses":0,"ms":0}',
      '{"item":"List ports","way":"click","outcome":"failed","presses":0,"ms":0}',
      '{"item":"Delete reports","way":"tool","outcome":"left_alone","presses":0,"ms":0}',
      '{"item":"Count aircraft","way":"read","outcome":"covered","presses":0,"ms":0}',
      '{"item":"Show depth soundings","way":"read","outcome":"failed","presses":0,"ms":0}',
      '{"item":"Weather radar","way":"click","outcome":"covered","presses":1,"ms":1}',
      '{"item":"The \\"basemap\\" setting in the address","way":"address","outcome":"left_alone","presses":0,"ms":0}',
      '{"item":"Follow aircraft","way":"click","outcome":"not_reached","presses":0,"ms":0}',
      '{"item":"Compass heading","way":"click","outcome":"failed","presses":1,"ms":1}',
      '{"item":"Remembered theme","outcome":"not_reached","presses":0,"ms":0}',
      '{"item":"Layers","way":"click","outcome":"covered","presses":1,"ms":1}',
      '{"item":"Rail","way":"click","outcome":"covered","presses":1,"ms":3}',
      '{"item":"Grid","way":"click","outcome":"covered","presses":1,"ms":5}',
      '{"item":"Dark mode","way":"click","outcome":"left_alone","presses":1,"ms":2}',
      '{"item":"English EN","way":"click","outcome":"left_alone","presses":0,"ms":0}',
      '{"item":"Deutsch DE","way":"click","outcome":"left_alone","presses":1,"ms":2}',
      '{"item":"Français FR","way":"click","outcome":"left_alone","presses":0,"ms":0}',
      '{"item":"Metric units","way":"click","outcome":"left_alone","presses":0,"ms":0}',
    ],
    acts: [
      "navigate /map",
      "click Weather radar",
      "key Escape",
      "click Compass",
      "key Escape",
      "click Layers",
      "key Escape",
      "click Layers",
      "click Rail: OFF",
      "click Rail: ON",
      "key Escape",
      "click Layers",
      "click Grid",
      "click Grid",
      "click Grid",
      "click Layers",
      "key Escape",
      "click Dark mode: OFF",
      "click Dark mode: ON",
      "navigate /map",
      "navigate /map",
      "click Deutsch DE",
      "click English EN",
      "navigate /map",
      "navigate /map",
      "click Alpha",
      "navigate /map",
      "click Alpha",
      "click Follow",
      "navigate /map",
    ],
    saves: [
      '{"name":"List vessels","goal":{"objective":"List vessels","check":{"kind":"data","op":"List vessels","fields":["id","name"]},"tool":{"via":"mcp","endpoint":"/mcp","steps":[{"tool":"List vessels","kind":"read"}],"fields":["id","name"]}}}',
      '{"name":"Count aircraft","goal":{"objective":"Count aircraft","check":{"kind":"data","op":"Count aircraft","fields":["total"]}}}',
      '{"name":"Weather radar","goal":{"objective":"Weather radar","start":"http://map.test:8080/map","check":{"kind":"text","text":"Weather radar panel text"}}}',
      '{"name":"Use Layers","goal":{"objective":"Use Layers","start":"http://map.test:8080/map","check":{"kind":"text","text":"Rail: OFF"}}}',
      '{"name":"Turn Rail on","goal":{"objective":"Turn Rail on","start":"http://map.test:8080/map","check":{"kind":"switch","name":"Rail","state":"on"}}}',
      '{"name":"Turn Grid on and off","goal":{"objective":"Turn Grid on and off","start":"http://map.test:8080/map"}}',
      '{"name":"Follow [item]","goal":{"objective":"Follow [item]","check":{"kind":"address","key":"follow"},"inputs":[{"name":"item","example":"Alpha","source":"item"}]}}',
    ],
    short: {
      saved: [
        '"List vessels"',
        '"Count aircraft"',
      ],
      updated: [
        '"Weather radar"',
      ],
      viaTool: [
        "{\"name\":\"List vessels\",\"words\":\"uses the app's own tool \\\"List vessels\\\" (read): only looks, so it runs without asking\"}",
      ],
      alreadyCovered: [
        '{"name":"Signal flags","skill":"Raise flags"}',
        '{"name":"Show timeline","skill":"Show timeline"}',
        '{"name":"Harbour charts","skill":"Open harbour charts"}',
      ],
      rechecks: [
        '{"name":"Signal flags","kind":"ability","skill":"Raise flags"}',
        '{"name":"Show timeline","kind":"ability","skill":"Show timeline"}',
      ],
      appWide: [],
      appChanged: [],
      startViewMissing: [],
      tried: 1,
      untried: 12,
      trail: [
        '{"name":"Signal flags","kind":"ability","outcome":"covered","skipped":"covered","skill":"Raise flags","presses":0,"available":["click"],"text":"Signal flags (route)"}',
        '{"name":"Look around","kind":"ability","outcome":"failed","why":"\\"Look around\\" is too vague to be an objective","presses":0,"available":["click"],"text":"look"}',
        '{"name":"List vessels","kind":"ability","way":"tool","outcome":"covered","skill":"List vessels","presses":0,"available":["tool","read","click"],"text":"List vessels (tool)"}',
        '{"name":"List ports","kind":"ability","way":"click","outcome":"failed","why":"I called its tool read-only and nothing came back, and I found no control on the screen that reaches it","presses":0,"available":["tool","read","click"],"text":"List ports (tool)","earlier":[{"way":"tool","why":"I called its tool read-only and nothing came back"},{"way":"read","why":"it gave no data"}]}',
        "{\"name\":\"Delete reports\",\"kind\":\"ability\",\"way\":\"tool\",\"outcome\":\"left_alone\",\"why\":\"it would change something, so it needs your approval\",\"presses\":0,\"available\":[\"tool\",\"click\"],\"text\":\"Delete reports (tool)\",\"earlier\":[{\"way\":\"tool\",\"why\":\"the app's tool gave no way\"}]}",
        '{"name":"Count aircraft","kind":"ability","way":"read","outcome":"covered","skill":"Count aircraft","presses":0,"available":["read","click"],"text":"Count aircraft (api)"}',
        '{"name":"Show depth soundings","kind":"ability","way":"read","outcome":"failed","why":"I called it read-only and nothing came back","presses":0,"available":["read","click"],"text":"Show depth soundings (api)"}',
        '{"name":"Weather radar","kind":"ability","way":"click","outcome":"covered","skill":"Weather radar","presses":1,"available":["click"],"text":"Weather radar (route)","control":"Weather radar"}',
        '{"name":"The \\"basemap\\" setting in the address","kind":"ability","outcome":"not_reached","why":"the time was up","presses":0,"available":["address","click"],"text":"basemap (read from the page address)"}',
        '{"name":"Show timeline","kind":"ability","outcome":"covered","skipped":"covered","skill":"Show timeline","presses":0,"available":["click"],"text":"Show timeline (route)"}',
        '{"name":"Follow aircraft","kind":"ability","outcome":"not_reached","why":"the time was up","presses":0,"available":["click"],"text":"Follow aircraft (route)"}',
        '{"name":"Harbour charts","kind":"ability","outcome":"covered","skipped":"covered","skill":"Open harbour charts","presses":0,"available":["click"],"text":"Harbour charts (route)"}',
        '{"name":"Pilot notes","kind":"ability","outcome":"left_alone","skipped":"left_alone","why":"you told me to leave it","presses":0,"available":["click"],"text":"Pilot notes (route)"}',
        '{"name":"Compass heading","kind":"ability","outcome":"not_reached","why":"the time was up","presses":0,"available":["click"],"text":"Compass heading (route)"}',
        '{"name":"Remembered theme","kind":"ability","outcome":"not_reached","why":"it is a setting the page remembers, not an ability on its own","presses":0,"available":["click"],"text":"theme"}',
        '{"name":"Dock fees","kind":"ability","outcome":"failed","skipped":"gave_up","why":"it failed every way twice","presses":0,"available":["click"],"text":"Dock fees (route)"}',
        '{"name":"Compass","kind":"feature","outcome":"not_reached","why":"the time was up","presses":0,"available":["click"],"text":"Compass"}',
        '{"name":"Planner","kind":"feature","outcome":"not_reached","why":"the time was up","presses":0,"available":["click"],"text":"Planner"}',
        '{"name":"Bridges","kind":"feature","outcome":"not_reached","why":"the time was up","presses":0,"available":["click"],"text":"Bridges"}',
        '{"name":"Tides","kind":"feature","outcome":"not_reached","why":"the time was up","presses":0,"available":["click"],"text":"Tides"}',
        '{"name":"Buoys","kind":"feature","outcome":"not_reached","why":"the time was up","presses":0,"available":["click"],"text":"Buoys"}',
        '{"name":"Anchors","kind":"feature","outcome":"not_reached","why":"the time was up","presses":0,"available":["click"],"text":"Anchors"}',
        '{"name":"Layers","kind":"feature","outcome":"not_reached","why":"the time was up","presses":0,"available":["click"],"text":"Layers"}',
        '{"name":"Dark mode","kind":"feature","outcome":"not_reached","why":"the time was up","presses":0,"available":["click"],"text":"Dark mode: OFF"}',
        '{"name":"English EN","kind":"feature","outcome":"not_reached","why":"the time was up","presses":0,"available":["click"],"text":"English EN"}',
        '{"name":"Deutsch DE","kind":"feature","outcome":"not_reached","why":"the time was up","presses":0,"available":["click"],"text":"Deutsch DE"}',
        '{"name":"Français FR","kind":"feature","outcome":"not_reached","why":"the time was up","presses":0,"available":["click"],"text":"Français FR"}',
        '{"name":"Metric units","kind":"feature","outcome":"not_reached","why":"the time was up","presses":0,"available":["click"],"text":"Metric units"}',
      ],
      skipped: [
        '{"name":"Look around","why":"\\"Look around\\" is too vague to be an objective"}',
        '{"name":"List ports","why":"I called its tool read-only and nothing came back, and I found no control on the screen that reaches it"}',
        '{"name":"Delete reports","why":"it would change something, so it needs your approval"}',
        '{"name":"Show depth soundings","why":"I called it read-only and nothing came back"}',
        '{"name":"Change the basemap setting","why":"the time was up"}',
        '{"name":"Follow aircraft","why":"the time was up"}',
        '{"name":"Compass heading","why":"the time was up"}',
        '{"name":"Remembered theme","why":"it is a setting the page remembers, not an ability on its own"}',
        '{"name":"Compass","why":"the time was up"}',
        '{"name":"Planner","why":"the time was up"}',
        '{"name":"Bridges","why":"the time was up"}',
        '{"name":"Tides","why":"the time was up"}',
        '{"name":"Buoys","why":"the time was up"}',
        '{"name":"Anchors","why":"the time was up"}',
        '{"name":"Layers","why":"the time was up"}',
        '{"name":"Dark mode: OFF","why":"the time was up"}',
        '{"name":"English EN","why":"the time was up"}',
        '{"name":"Deutsch DE","why":"the time was up"}',
        '{"name":"Français FR","why":"the time was up"}',
        '{"name":"Metric units","why":"the time was up"}',
        '{"name":"the items under \\"Items in view\\"","why":"the time was up"}',
        "{\"name\":\"the app's saved settings\",\"why\":\"I could not put them back exactly as they were before exploring, so panels or layers may be as I left them; please check the app\"}",
      ],
      timeUp: true,
      coverage: [
        '{"name":"List vessels","skillName":"List vessels","kind":"read","status":"covered","via":"tool","way":"tool","presses":0,"available":["tool","read","click"],"text":"List vessels (tool)"}',
        '{"name":"Count aircraft","skillName":"Count aircraft","kind":"read","status":"covered","via":"read","way":"read","presses":0,"available":["read","click"],"text":"Count aircraft (api)"}',
        '{"name":"Signal flags","skillName":"Raise flags","kind":"read","status":"covered","via":"screen","skipped":"covered","presses":0,"available":["click"],"text":"Signal flags (route)"}',
        '{"name":"Weather radar","skillName":"Weather radar","kind":"read","status":"covered","via":"screen","way":"click","presses":1,"available":["click"],"text":"Weather radar (route)","control":"Weather radar"}',
        '{"name":"Show timeline","skillName":"Show timeline","kind":"read","status":"covered","via":"screen","skipped":"covered","presses":0,"available":["click"],"text":"Show timeline (route)"}',
        '{"name":"Harbour charts","kind":"read","skipped":"covered","skillName":"Open harbour charts","status":"covered","via":"screen","presses":0,"available":["click"],"text":"Harbour charts (route)"}',
        '{"name":"List ports","skillName":"List ports","kind":"read","status":"failed","why":"I called its tool read-only and nothing came back, and I found no control on the screen that reaches it","way":"click","presses":0,"earlier":[{"way":"tool","why":"I called its tool read-only and nothing came back"},{"way":"read","why":"it gave no data"}],"available":["tool","read","click"],"text":"List ports (tool)"}',
        '{"name":"Show depth soundings","skillName":"Show depth soundings","kind":"read","status":"failed","why":"I called it read-only and nothing came back","way":"read","presses":0,"available":["read","click"],"text":"Show depth soundings (api)"}',
        '{"name":"Look around","skillName":"Look around","kind":"read","status":"failed","why":"\\"Look around\\" is too vague to be an objective","presses":0,"available":["click"],"text":"look"}',
        '{"name":"Dock fees","kind":"read","skipped":"gave_up","why":"it failed every way twice","status":"failed","presses":0,"available":["click"],"text":"Dock fees (route)"}',
        '{"name":"Follow aircraft","skillName":"Follow aircraft","kind":"read","status":"not_reached","notReached":"time ran out","why":"the time was up","presses":0,"available":["click"],"text":"Follow aircraft (route)"}',
        '{"name":"Pilot notes","kind":"read","skipped":"left_alone","why":"you told me to leave it","status":"not_reached","notReached":"refused by the guard","presses":0,"available":["click"],"text":"Pilot notes (route)"}',
        '{"name":"Compass heading","skillName":"Compass heading","kind":"read","status":"not_reached","notReached":"time ran out","why":"the time was up","presses":0,"available":["click"],"text":"Compass heading (route)"}',
        '{"name":"The \\"basemap\\" setting in the address","skillName":"Change the basemap setting","kind":"read","status":"not_reached","notReached":"time ran out","why":"the time was up","presses":0,"available":["address","click"],"text":"basemap (read from the page address)"}',
        '{"name":"Remembered theme","kind":"read","status":"not_reached","notReached":"it is a setting the page remembers, not an ability on its own","why":"it is a setting the page remembers, not an ability on its own","presses":0,"available":["click"],"text":"theme"}',
        "{\"name\":\"Delete reports\",\"skillName\":\"Delete reports\",\"kind\":\"change\",\"status\":\"not_reached\",\"notReached\":\"refused by the guard\",\"why\":\"it would change something, so it needs your approval\",\"way\":\"tool\",\"presses\":0,\"earlier\":[{\"way\":\"tool\",\"why\":\"the app's tool gave no way\"}],\"available\":[\"tool\",\"click\"],\"text\":\"Delete reports (tool)\"}",
      ],
      message: "I saved 2 skills: List vessels, Count aircraft. I updated one skill I already had (same objective, so no copy): Weather radar. One skill uses the app's own tools, not clicks: List vessels (\"List vessels\" (read): only looks, so it runs without asking). Already covered by a working skill, so I left them alone: Signal flags (by Raise flags); Show timeline (by Show timeline); Harbour charts (by Open harbour charts). The time was up before 16 features: Change the basemap setting, Follow aircraft, Compass heading, Compass, Planner, Bridges, Tides, Buoys, Anchors, Layers, Dark mode: OFF, English EN, Deutsch DE, Français FR, Metric units, the items under \"Items in view\". I skipped Look around (\"Look around\" is too vague to be an objective), List ports (I called its tool read-only and nothing came back, and I found no control on the screen that reaches it), Delete reports (it would change something, so it needs your approval), Show depth soundings (I called it read-only and nothing came back), Remembered theme (it is a setting the page remembers, not an ability on its own), the app's saved settings (I could not put them back exactly as they were before exploring, so panels or layers may be as I left them; please check the app). Ask me to explore again to cover them.",
    },
    noUpdateCoverage: [
      '{"name":"List vessels","skillName":"List vessels","kind":"read","status":"covered","via":"tool","way":"tool","presses":0,"available":["tool","read","click"],"text":"List vessels (tool)"}',
      '{"name":"Count aircraft","skillName":"Count aircraft","kind":"read","status":"covered","via":"read","way":"read","presses":0,"available":["read","click"],"text":"Count aircraft (api)"}',
      '{"name":"Signal flags","skillName":"Raise flags","kind":"read","status":"covered","via":"screen","skipped":"covered","presses":0,"available":["click"],"text":"Signal flags (route)"}',
      '{"name":"Weather radar","skillName":"Weather radar","kind":"read","status":"covered","via":"screen","way":"click","presses":1,"available":["click"],"text":"Weather radar (route)","control":"Weather radar"}',
      '{"name":"Show timeline","skillName":"Show timeline","kind":"read","status":"covered","via":"screen","skipped":"covered","presses":0,"available":["click"],"text":"Show timeline (route)"}',
      '{"name":"Follow aircraft","skillName":"Follow [item]","kind":"read","status":"covered","way":"click","presses":0,"available":["click"],"text":"Follow aircraft (route)","via":"screen"}',
      '{"name":"Harbour charts","kind":"read","skipped":"covered","skillName":"Open harbour charts","status":"covered","via":"screen","presses":0,"available":["click"],"text":"Harbour charts (route)"}',
      '{"name":"List ports","skillName":"List ports","kind":"read","status":"failed","why":"I called its tool read-only and nothing came back, and I found no control on the screen that reaches it","way":"click","presses":0,"earlier":[{"way":"tool","why":"I called its tool read-only and nothing came back"},{"way":"read","why":"it gave no data"}],"available":["tool","read","click"],"text":"List ports (tool)"}',
      '{"name":"Show depth soundings","skillName":"Show depth soundings","kind":"read","status":"failed","why":"I called it read-only and nothing came back","way":"read","presses":0,"available":["read","click"],"text":"Show depth soundings (api)"}',
      '{"name":"Look around","skillName":"Look around","kind":"read","status":"failed","why":"\\"Look around\\" is too vague to be an objective","presses":0,"available":["click"],"text":"look"}',
      '{"name":"Compass heading","skillName":"Compass heading","kind":"read","status":"failed","why":"pressing it changed nothing I could record","way":"click","presses":1,"available":["click"],"text":"Compass heading (route)","control":"Compass"}',
      '{"name":"Dock fees","kind":"read","skipped":"gave_up","why":"it failed every way twice","status":"failed","presses":0,"available":["click"],"text":"Dock fees (route)"}',
      '{"name":"Pilot notes","kind":"read","skipped":"left_alone","why":"you told me to leave it","status":"not_reached","notReached":"refused by the guard","presses":0,"available":["click"],"text":"Pilot notes (route)"}',
      '{"name":"The \\"basemap\\" setting in the address","skillName":"Change the basemap setting","kind":"read","status":"not_reached","notReached":"not a control: a page address setting","why":"not a control: a page address setting","way":"address","presses":0,"available":["address","click"],"text":"basemap (read from the page address)"}',
      '{"name":"Remembered theme","kind":"read","status":"not_reached","notReached":"it is a setting the page remembers, not an ability on its own","why":"it is a setting the page remembers, not an ability on its own","presses":0,"available":["click"],"text":"theme"}',
      "{\"name\":\"Delete reports\",\"skillName\":\"Delete reports\",\"kind\":\"change\",\"status\":\"not_reached\",\"notReached\":\"refused by the guard\",\"why\":\"it would change something, so it needs your approval\",\"way\":\"tool\",\"presses\":0,\"earlier\":[{\"way\":\"tool\",\"why\":\"the app's tool gave no way\"}],\"available\":[\"tool\",\"click\"],\"text\":\"Delete reports (tool)\"}",
    ],
  }));
});
