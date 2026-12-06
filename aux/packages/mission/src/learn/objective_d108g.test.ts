// D108g (Kheira v1.0.7): exploring tries real features first and fast.
//   - the features that do something in the app (layers, search, tools) are tried before app chrome (help, attribution, sign in, share links, language);
//   - no full reload before every press: after a press what it opened is closed again (Escape, the app's own close button, the same toggle again)
//     and the start view is checked; the app is loaded again only when that check fails.
// A fake app (no app is named anywhere): dialogs that Escape closes, dialogs with their own close button, a switch that carries its state in its
// name, and one dialog that nothing can close (only a fresh load does).
import assert from "node:assert/strict";
import { test } from "node:test";
import { FeatureList, type ExploreView } from "./explore.ts";
import { isChrome } from "./appwide.ts";
import { exploreObjectives, type ObjectiveSurface } from "./objective.ts";
import type { SeedList } from "./seed.ts";

const ORIGIN = "http://map.test:8080";

type Kind = "switch" | "escape" | "closebtn" | "stuck";
interface Ctl {
  name: string;
  kind: Kind;
}

class DialogApp {
  url = `${ORIGIN}/map`;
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

const noSeed: SeedList = { app: ORIGIN, origin: ORIGIN, taken_at: "2026-12-05T00:00:00Z", items: [], notes: [], looked: { scripts: 0, tool_lists: 0 } };

function setup(app: DialogApp, seed: SeedList = noSeed) {
  const features = new FeatureList(ORIGIN);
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
  const go = () => exploreObjectives({ seed, features, surface, limitMs: 600_000, now: Date.now, readyGapMs: 0 });
  return { app, features, saves, surface, go };
}

/** The controls pressed, first press of each, in the order they were pressed (put-backs and close buttons left out). */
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
  // what lives behind a chrome panel is chrome too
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
  const t = setup(app);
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
  const seed: SeedList = { ...noSeed, items: [item("Help"), item("Attribution"), item("Search"), item("Satellites"), item("Live Flights")] };
  const t = setup(app, seed);
  await t.go();
  assert.deepEqual(firstPresses(app.clicked), ["Search", "Satellites", "Live Flights", "Help", "Attribution"]);
});

test("D108g: ten presses in a row load the app once when each one is closed again", async () => {
  const names = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel", "India", "Juliet"];
  const kinds: Kind[] = ["switch", "escape", "closebtn", "switch", "escape", "closebtn", "switch", "escape", "closebtn", "switch"];
  const app = new DialogApp(names.map((name, i) => ({ name, kind: kinds[i]! })));
  const t = setup(app);
  const out = await t.go();
  assert.equal(t.saves.length, 10, `${JSON.stringify(out.skipped)}`);
  assert.equal(app.loads, 2, "one load to start from a known page, one at the end for the start-view check, none between presses");
  assert.ok(app.keys.includes("Escape"));
  assert.ok(app.clicked.includes("Close Charlie"), "a dialog with its own close button is closed with it");
  // a layer switched on by a press is switched off again, so the next press starts from the same page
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
  const t = setup(app);
  const out = await t.go();
  assert.equal(t.saves.length, 5, `${JSON.stringify(out.skipped)}`);
  // the first load, the one after Console left a dialog nothing closes, and the one at the end that checks the start view
  assert.equal(app.loads, 3);
  assert.equal(app.open, null);
});

test("D108g: a press that fails to close does not leave a dialog on top of the next feature", async () => {
  const app = new DialogApp([
    { name: "Console", kind: "stuck" },
    { name: "Alpha", kind: "escape" },
  ]);
  const t = setup(app);
  const out = await t.go();
  assert.equal(t.saves.length, 2, JSON.stringify(out.skipped));
  assert.ok(app.loads >= 3);
});

// ---- popups, layer switches, remembered panels, dead paths, chrome words, live numbers ---------------------------------------------

interface El {
  name: string;
  role?: string;
  checked?: boolean;
}
interface PanelSpec {
  /** the start controls */
  start: string[];
  /** the control that shows `items` */
  opener?: string;
  items?: El[];
  /** "toggle": the app remembers the panel (fresh loads keep it) and only the opener closes it */
  panel?: "escape" | "toggle" | "stuck";
  /** the opener is no longer there after a load that follows its first press */
  openerVanishes?: boolean;
  /** a one-time popup over the start view */
  popup?: boolean;
  /** a button whose number changes on every look */
  live?: string;
  /** a control inside the panel that shows more of them (closed by Escape or a load) */
  inner?: { opener: string; items: string[] };
  /** a further switch that shows in the open panel while the switch `by` is on */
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
  /** called for every action, before it is done */
  onAct: (kind: string) => void = () => undefined;
  constructor(spec: PanelSpec) {
    super([]);
    this.spec = spec;
    this.popupOpen = spec.popup === true;
  }
  private labelOf(e: El): string {
    return /: OFF$/.test(e.name) && this.on.has(e.name) ? e.name.replace(/OFF$/, "ON") : e.name;
  }
  override refs(): Array<{ ref: string; role: string; name: string; checked?: boolean }> {
    const s = this.spec;
    const out: El[] = s.start.map((name) => ({ name }));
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
  const run = async (n: number) => {
    const names = ORDINARY.slice(0, n);
    const app = new PanelApp({ start: names, popup: true });
    const out = await setup(app).go();
    for (const name of names) assert.ok(app.clicked.includes(name), `${name} pressed: ${JSON.stringify(out.skipped)}`);
    assert.equal(app.popupOpen, false);
    return app.loads;
  };
  const few = await run(3);
  const many = await run(8);
  assert.equal(many, few, `loads grow with the number of features: ${few} for 3, ${many} for 8`);
  assert.ok(many <= 3, `${many} loads`);
});

test("D108g: layer switches are tried before other real buttons, and chrome last", async () => {
  const app = new PanelApp({
    start: ["Help", "Draw", "Search"],
    opener: "DATA LAYERS",
    items: [{ name: "Satellites: OFF" }, { name: "Rail: OFF" }, { name: "Weather overlay", role: "switch" }],
  });
  // the opener is found first, so what it shows is pending together with the other start buttons
  const t = setup(app);
  const features = new FeatureList(ORIGIN);
  const first = app.view();
  features.add({ ...first, refs: first.refs.filter((r) => r.name === "DATA LAYERS") });
  features.add(first);
  await exploreObjectives({ seed: noSeed, features, surface: t.surface, limitMs: 600_000, now: Date.now, readyGapMs: 0 });
  assert.deepEqual(firstPresses(app.clicked), ["DATA LAYERS", "Satellites", "Rail", "Weather overlay", "Draw", "Search", "Help"]);
});

test("D108g: a panel the app remembers as open is not closed by pressing its opener again", async () => {
  const app = new PanelApp({ start: [], opener: "DATA LAYERS", items: [{ name: "Rail: OFF" }], panel: "toggle" });
  const t = setup(app);
  known(app, t.features, "DATA LAYERS");
  t.features.markDone(t.features.all().find((f) => f.name === "DATA LAYERS")!);
  app.panelOpen = true; // open before the run starts, and loads keep it
  const out = await t.go();
  const at = app.clicked.indexOf("Rail: OFF");
  assert.ok(at >= 0, `Rail pressed: ${app.clicked.join(", ")} ${JSON.stringify(out.skipped)}`);
  assert.ok(!app.clicked.slice(0, at).includes("DATA LAYERS"), app.clicked.join(", "));
  assert.equal(t.saves.length, 1, JSON.stringify(out.skipped));
});

test("D108g: a switch skill behind a panel exploring opened has the opener click among its recorded steps", async () => {
  const app = new PanelApp({ start: [], opener: "DATA LAYERS", items: [{ name: "Rail: OFF" }, { name: "Bike lanes: OFF" }], panel: "toggle" });
  const t = setup(app);
  /** the clicks recorded since the last drop or save */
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
  const run = async (n: number) => {
    const app = new PanelApp({ start: [], opener: "More tools", items: ORDINARY.slice(0, n).map((name) => ({ name })), panel: "stuck", openerVanishes: true });
    const out = await setup(app).go();
    for (const name of ORDINARY.slice(0, n)) assert.ok(!app.clicked.includes(name));
    assert.ok(out.skipped.length >= 1);
    return app.loads;
  };
  const few = await run(2);
  const many = await run(7);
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
  const t = setup(app);
  let clock = 0;
  /** ms slept after each press, up to the next action */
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

// ---- order across depths, series, chrome in the seed pass, retry loads ---------------------------------------------------------------

/** Makes what is behind the panel (and its inner panel) known before the run, each with the presses that reveal it; the app is left closed. */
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
  const t = setup(app, seedOf("Harbour cameras"));
  // the opener is found first, so what it shows turns up while the other start buttons are still pending
  const features = new FeatureList(ORIGIN);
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
  const t = setup(app);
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
  const t = setup(app, seedOf("Copy share link"));
  await t.go();
  assert.deepEqual(firstPresses(app.clicked), ["Draw", "Search", "Copy share link"]);
});

test("D108g: a missing control costs no retry load; an opener that fails on a reused view gets one", async () => {
  const run = async (names: string[], failSecondOpen = false) => {
    const spec: PanelSpec = { start: ["Draw"], opener: "Places", items: names.map((name) => ({ name })) };
    const app = new PanelApp(spec);
    const t = setup(app);
    known(app, t.features, "Places");
    spec.items = [{ name: "Alpha" }]; // anything else that was known is no longer there
    if (failSecondOpen) {
      const act = app.act.bind(app);
      let opens = 0;
      app.act = (a) => (a["kind"] === "click" && a["text"] === "Places" && ++opens === 2 ? { ok: false, summary: "not ready" } : act(a));
    }
    await t.go();
    assert.ok(app.clicked.includes("Alpha"), app.clicked.join(", "));
    return app.loads;
  };
  const base = await run(["Alpha"]);
  assert.equal(await run(["Alpha"], true), base + 1, "one retry load when the opener click fails");
  assert.equal(await run(["Alpha", "Ghost entry"]), base, "no retry load for a control that is not behind its panel");
});

// ---- the clean start address, and the path of what a switch reveals ------------------------------------------------------------------

/** Writes its state into the address hash after each press; loading an address with such a hash brings that state back. */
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
      this.url = `${ORIGIN}/${q.size > 0 ? `#${q}` : ""}`;
    }
    return r;
  }
}

test("D108g: every saved screen skill starts on the clean start address, and a hash route is kept", async () => {
  const run = async (app: PanelApp, address: string) => {
    app.url = address;
    const t = setup(app);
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
  const saves = await run(new HashApp({ start: ["Draw", "Search"], opener: "DATA LAYERS", items: [{ name: "Rail: OFF" }, { name: "Bike lanes: OFF" }], panel: "stuck" }), `${ORIGIN}/`);
  assert.ok(saves >= 4, `${saves} skills`);
  for (const route of [`${ORIGIN}/#/settings`, `${ORIGIN}/#!x`]) await run(new PanelApp({ start: ["Draw", "Search"] }), route);
});

test("D108g: a switch that a layer switch reveals has the panel opener as its whole path", async () => {
  const app = new PanelApp({ start: [], opener: "DATA LAYERS", items: [{ name: "Rail: OFF" }], reveals: { by: "Rail: OFF", name: "Stations: OFF" } });
  const t = setup(app);
  await t.go();
  const found = t.features.all().find((f) => f.name.startsWith("Stations"));
  assert.ok(found, "the revealed switch was found");
  assert.deepEqual(found.path, ["DATA LAYERS"]);
});

// ---- a switch that takes a while, and the path when every look feeds the feature list ----------------------------------------------

/** "Rail" shows ENABLING for three looks after it is switched on, and takes no click meanwhile. */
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
  const t = setup(app);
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
  // the panel was seen closed with the layer off before it was opened again for the next feature
  assert.ok(between.some((x) => x.what === "DATA LAYERS" && x.on === 0 && !x.open), `layer off and panel closed: ${trail}`);
});

test("D108g: with every look feeding the feature list, what a layer switch reveals still has the panel opener as its path", async () => {
  const app = new PanelApp({ start: [], opener: "DATA LAYERS", items: [{ name: "Rail: OFF" }], reveals: { by: "Rail: OFF", name: "Stations: OFF" } });
  const t = setup(app);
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

// ---- two panels take turns -------------------------------------------------------------------------------------------------------

/** Two start buttons, each showing its own panel (one at a time); Escape or a load closes it. */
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
  const t = setup(app);
  const out = await t.go();
  const order = firstPresses(app.clicked);
  for (const n of [...switches, ...tools]) assert.ok(order.includes(n), `${n} pressed: ${order.join(", ")} ${JSON.stringify(out.skipped)}`);
  for (const n of tools) assert.ok(order.indexOf(n) < order.indexOf("L07"), `${n} before the 7th switch: ${order.join(", ")}`);
  // within the turn the switches still come first
  for (const n of switches.slice(0, 6)) assert.ok(order.indexOf(n) < Math.min(...tools.map((x) => order.indexOf(x))), `${n} before the tools: ${order.join(", ")}`);
});

// ---- buttons that may raise a native browser box ----------------------------------------------------------------------------------

test("D108g: buttons that make or remove something are tried after everything else, the seed pass included", async () => {
  const run = async (news: string) => {
    const late = ["NEW SCENE", "+ CAPTURE SHOT", "UPDATE SHOT", "DEL"];
    const app = new PanelApp({ start: [...late, "Create route", "Help", news, "Delivery routes"], opener: "DATA LAYERS", items: [{ name: "Ports" }] });
    const t = setup(app, seedOf("NEW SCENE"));
    const out = await t.go();
    const order = firstPresses(app.clicked);
    const others = ["Help", "News", "Delivery routes", "DATA LAYERS", "Ports"];
    for (const n of [...others, ...late]) assert.ok(order.includes(n), `${n} pressed: ${order.join(", ")} ${JSON.stringify(out.skipped)}`);
    const lastOther = Math.max(...others.map((n) => order.indexOf(n)));
    // "Create route" may be refused outright; when it is pressed it is late too
    for (const n of [...late, "Create route"].filter((x) => order.includes(x))) assert.ok(order.indexOf(n) > lastOther, `${n} comes last: ${order.join(", ")}`);
  };
  // "News" and "News: OFF" are one feature by name, so each has its own run
  await run("News");
  await run("News: OFF");
});

// ---- depth before turns, and a panel whose controls are gone ----------------------------------------------------------------------

/** A TwoPanelApp where one panel control shows a few more (two panels deep). */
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
      this.open = null; // it is not a dialog: it shows more of the panel
      this.deep = true;
    }
    return r;
  }
}

test("D108g: everything behind one panel is tried before anything two panels deep", async () => {
  const switches = Array.from({ length: 9 }, (_, i) => `L0${i + 1}`);
  const deep = ["Harbour", "Airport", "Stadium"];
  const app = new DeepPanelApp({ Layers: switches.map((n) => `${n}: OFF`), Tools: ["Draw", "Presets"] }, { opener: "Presets", items: deep });
  const t = setup(app);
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
  const t = setup(app);
  for (const opener of ["Camera", "Other"]) {
    t.features.pressed(opener, app.url);
    app.act({ kind: "click", text: opener });
    t.features.add(app.view());
    t.features.loaded();
    app.act({ kind: "key", key: "Escape" });
  }
  app.clicked.length = 0;
  panels["Camera"] = []; // what was known behind it is no longer there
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

// ---- how many features were really pressed, and a switch that flips a moment after the press -------------------------------------

test("D108g: the result counts the features pressed, and the ones still waiting when the time was up", async () => {
  const mk = () => new DialogApp(["Alpha", "Bravo", "Charlie", "Delta", "Echo"].map((name, i) => ({ name, kind: (["switch", "escape", "escape", "switch", "escape"] as Kind[])[i]! })));
  // all pressed: nothing waits
  const full = mk();
  const t1 = setup(full);
  const out1 = await t1.go();
  assert.equal(out1.tried, 5, JSON.stringify(out1.skipped));
  assert.equal(out1.untried, 0);
  assert.equal(out1.timeUp, false);
  // a clock that moves 1 s per click and a limit that runs out part way
  const app = mk();
  const features = new FeatureList(ORIGIN);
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

/** A switch that shows its new state only from the second look after the press (its feed loads late). */
class LateApp extends DialogApp {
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
  const app = new LateApp([
    { name: "Satellites", kind: "switch" },
    { name: "Rail", kind: "switch" },
  ]);
  app.slow.add("Satellites");
  app.slow.add("Rail");
  const features = new FeatureList(ORIGIN);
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
