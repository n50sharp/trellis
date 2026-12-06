// R115 (Kheira v1.0.6): exploring works down the seed list, one objective + done-check per skill (docs 67-68, item 2 and 7).
// A small fake app (no app is named anywhere): buttons that open a list, set an address key, do nothing, or would delete / download.
// The chain under test is the real one: exploreObjectives -> the recorder (agentEvents) -> LearnService.cut -> the D96 test run (verify).
import assert from "node:assert/strict";
import { test } from "node:test";
import { agentEvents, FeatureList, type ExploreView } from "./explore.ts";
import { LearnService } from "./index.ts";
import { MemStore } from "./fixture.test-util.ts";
import { checkWords, dataFields, deriveCheck, evaluateCheck, exploreObjectives, sameObjective, vagueTitle, type DoneCheck, type ObjectiveSurface } from "./objective.ts";
import type { SeedItem, SeedList } from "./seed.ts";
import type { ExecAction, ExecResult, LearnPanePort, PaneRef, PaneView } from "./types.ts";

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

async function setup() {
  const app = new FakeApp();
  const store = new MemStore();
  const svc = new LearnService({ panes: app, store, ...settle, newId: () => "lr-1" });
  const s = await svc.start({ name: "Fake shop", pane_id: "p1" });
  const sid = s.id;
  const look = async (): Promise<ExploreView> => (await app.view()) as ExploreView;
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
  const features = async (): Promise<FeatureList> => {
    const f = new FeatureList(ORIGIN);
    f.add(await look());
    return f;
  };
  return { app, store, svc, sid, surface, features };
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
  // the same words again also update
  const third = await run(t, [ITEMS[0]!], await t.features());
  assert.ok(third.updated.includes("List orders"), third.message);
  assert.deepEqual(third.saved, []);
  assert.equal((await t.svc.listWithData()).length, 2);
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
