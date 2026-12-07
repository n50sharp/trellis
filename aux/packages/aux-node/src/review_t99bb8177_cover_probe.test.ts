// REVIEW t_99bb8177 re-check (ChiefEngineer, clean context): the R154 page-side hit test COVER_PROBE_FN, run as real source against a
// small fake DOM (elementFromPoint / getComputedStyle / getBoundingClientRect stubbed; no browser in tests). The replay's target name is the
// accessibility name from the pane snapshot (AX tree), so the cases use names a browser computes from placeholder / aria-labelledby.
// Each test states the SAFE behaviour; a failure here is the finding.
// R154 F7 fix: copied from the reviewer's worktree as regression tests. The probe now identifies the target by its NODE (the pane ref's node, passed as
// `this`), so each case hands the probe the target element; a text name is no longer used. Added: contains(), and God's Eye View's welcome layer INSIDE
// the fixed app root (a real cover) and the page-level dialog probe.
import assert from "node:assert/strict";
import { test } from "node:test";
import { COVER_PROBE_FN, PAGE_COVER_FN, parseCover } from "./cover_probe.ts";
import { clearCover } from "../../mission/src/learn/blocker.ts";
import type { CoverProbe, ExecAction, LearnPanePort } from "../../mission/src/learn/types.ts";

type Rect = { x: number; y: number; width: number; height: number };
class El {
  parentElement: El | null = null;
  children: El[] = [];
  shadowRoot = null;
  value = "";
  tagName: string;
  attrs: Record<string, string>;
  own: string;
  position: string;
  rect: Rect;
  constructor(tagName: string, attrs: Record<string, string> = {}, own = "", position = "static", rect: Rect = { x: 0, y: 0, width: 10, height: 10 }) {
    this.tagName = tagName;
    this.attrs = attrs;
    this.own = own;
    this.position = position;
    this.rect = rect;
  }
  add(...c: El[]): this {
    for (const k of c) {
      k.parentElement = this;
      this.children.push(k);
    }
    return this;
  }
  getAttribute(n: string): string | null {
    return n in this.attrs ? this.attrs[n]! : null;
  }
  get innerText(): string {
    if (this.tagName === "INPUT") return "";
    return [this.own, ...this.children.map((c) => c.innerText)].filter((s) => s).join(" ");
  }
  get textContent(): string {
    return this.innerText;
  }
  getBoundingClientRect() {
    return this.rect;
  }
  private all(): El[] {
    return this.children.flatMap((c) => [c, ...c.all()]);
  }
  querySelectorAll(sel: string): El[] {
    return this.all().filter((e) => matches(e, sel));
  }
  querySelector(sel: string): El | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  contains(o: El | null): boolean {
    for (let e: El | null = o; e; e = e.parentElement) if (e === this) return true;
    return false;
  }
  closest(sel: string): El | null {
    for (let e: El | null = this; e; e = e.parentElement) if (matches(e, sel)) return e;
    return null;
  }
}
function matchOne(e: El, s: string): boolean {
  s = s.trim();
  const not = /^(.*):not\(\[tabindex="-1"\]\)$/.exec(s);
  if (not) return matchOne(e, not[1]!) && e.getAttribute("tabindex") !== "-1";
  const m = /^([a-z0-9]*)(?:\[([a-z-]+)(?:=("?)([^"\]]*)\3)?\])?$/i.exec(s);
  if (!m) throw new Error("selector " + s);
  if (m[1] && e.tagName !== m[1].toUpperCase()) return false;
  if (m[2]) {
    const v = e.getAttribute(m[2]);
    if (v === null) return false;
    if (m[4] !== undefined && v !== m[4]) return false;
  }
  return true;
}
const matches = (e: El, sel: string): boolean => sel.split(",").some((s) => matchOne(e, s));

const VW = 1000, VH = 800;
function env(root: El, top: El) {
  const html = new El("HTML");
  const body = new El("BODY");
  html.add(body.add(root));
  const doc = { body, documentElement: html, elementFromPoint: () => top };
  const win = { innerWidth: VW, innerHeight: VH };
  const gcs = (e: El) => ({ position: e.position });
  return { doc, win, gcs };
}
function pageProbe(root: El, top: El): CoverProbe | null {
  const { doc, win, gcs } = env(root, top);
  const fn = new Function("document", "window", "getComputedStyle", `return (${PAGE_COVER_FN});`)(doc, win, gcs);
  return parseCover(fn());
}
function probe(root: El, top: El, x: number, y: number, target: El | null): CoverProbe | null {
  const { doc, win, gcs } = env(root, top);
  const fn = new Function("document", "window", "getComputedStyle", `return (${COVER_PROBE_FN});`)(doc, win, gcs);
  return parseCover(fn.call(target, x, y));
}
const full: Rect = { x: 0, y: 0, width: VW, height: VH };

/** God's Eye View: the whole app is one fixed full-screen layer (map canvas + toolbar + search box + an open flight panel). */
function godsEye() {
  const live = new El("BUTTON", { "aria-label": "Live flights" }, "", "static", { x: 20, y: 20, width: 40, height: 40 });
  const liveIcon = new El("svg");
  live.add(liveIcon);
  const search = new El("INPUT", { placeholder: "Search flights", type: "text" }, "", "static", { x: 100, y: 20, width: 300, height: 36 });
  const close = new El("BUTTON", { "aria-label": "Close panel" }, "×", "static", { x: 960, y: 110, width: 24, height: 24 });
  const panel = new El("ASIDE", {}, "", "absolute", { x: 700, y: 100, width: 300, height: 400 }).add(new El("H2", {}, "Flight SQ12 Singapore to Tokyo"), new El("P", {}, "Altitude 37000 ft, speed 480 kt, ETA 21:40"), close);
  const canvas = new El("CANVAS", {}, "", "absolute", full);
  const app = new El("DIV", { id: "app" }, "", "fixed", full).add(canvas, new El("DIV", {}, "").add(live), new El("DIV", {}, "").add(search), panel, new El("FOOTER", {}, "God's Eye View. Data delayed up to 30 s. Map tiles by OpenStreetMap contributors."));
  return { app, live, liveIcon, search, close, canvas };
}

test("REVIEW R154-probe-a (control): a real Welcome dialog over the target is reported with its Close control", () => {
  const target = new El("BUTTON", {}, "Search", "static", { x: 100, y: 100, width: 80, height: 30 });
  const close = new El("BUTTON", { "aria-label": "Close" }, "×", "static", { x: 600, y: 210, width: 20, height: 20 });
  const dlg = new El("DIV", { role: "dialog", "aria-modal": "true" }, "", "fixed", { x: 300, y: 200, width: 400, height: 300 }).add(new El("H2", {}, "Welcome"), new El("P", {}, "Here is a quick tour."), close);
  // (a short common ancestor whose text holds the target name reads as "the target is on top": the page needs real text around it)
  const long = new El("P", {}, "Changi Airport departures and arrivals board, updated every minute with gate changes and delays.");
  const p = dlg.children[1]!;
  const c2 = probe(new El("MAIN").add(long, target, dlg), p, 140, 115, target);
  assert.ok(c2, "the welcome dialog over the target must be found");
  assert.deepEqual(c2!.controls.map((x) => x.name), ["Close"]);
});

test("REVIEW R154-probe-b: a target in a sticky header (its icon is the top element) is not covered", () => {
  const btn = new El("BUTTON", { "aria-label": "Live flights" }, "", "static", { x: 20, y: 10, width: 40, height: 40 });
  const icon = new El("svg");
  btn.add(icon);
  const header = new El("HEADER", {}, "", "sticky", { x: 0, y: 0, width: VW, height: 60 }).add(new El("SPAN", {}, "Changi"), btn);
  assert.equal(probe(new El("DIV").add(header, new El("MAIN", {}, "lots of page")), icon, 40, 30, btn), null);
});

test("REVIEW R154-probe-c: God's Eye View (app is a full-screen fixed layer): its own aria-labelled toggle is not covered", () => {
  const g = godsEye();
  assert.equal(probe(g.app, g.liveIcon, 40, 40, g.live), null);
});

test("REVIEW R154-probe-d: God's Eye View: typing into its own search box (AX name from the placeholder) is not covered and nothing is pressed", async () => {
  const g = godsEye();
  const c = probe(g.app, g.search, 250, 38, g.search);
  const pressed: string[] = [];
  const port: LearnPanePort = {
    view: async () => ({ url: "http://gev.test/", title: "God's Eye View", viewport: { w: VW, h: VH }, refs: [] }),
    app: () => ({ name: "God's Eye View", origin: "http://gev.test" }),
    covering: async () => c,
    exec: async (_p: string, a: ExecAction) => {
      if (a.kind === "click") pressed.push(`${a.x},${a.y}`);
      return { ok: true };
    },
  };
  const r = await clearCover(port, "p1", { x: 250, y: 38, name: "Search flights" }, { as: "agent", sleep: async () => {}, settle: 0 });
  assert.deepEqual({ cover: c ? { words: c.words, controls: c.controls.map((x) => x.name) } : null, pressed: r.did, stuck: r.stuck?.why ?? null }, { cover: null, pressed: [], stuck: null });
});

test("REVIEW R154-probe-e: a skill typing into the field of the very dialog it opened (field named by aria-labelledby) does not close that dialog", async () => {
  const input = new El("INPUT", { "aria-labelledby": "t" }, "", "static", { x: 320, y: 300, width: 300, height: 30 });
  const close = new El("BUTTON", { "aria-label": "Close" }, "×", "static", { x: 670, y: 210, width: 20, height: 20 });
  const dlg = new El("DIV", { role: "dialog", "aria-modal": "true", "aria-labelledby": "t" }, "", "fixed", { x: 300, y: 200, width: 400, height: 250 }).add(
    new El("H2", { id: "t" }, "Rename file"),
    new El("P", {}, "Enter a new name for report.pdf in the box below; it must be unique within this folder."),
    new El("DIV").add(input),
    new El("BUTTON", {}, "Cancel"),
    new El("BUTTON", {}, "Rename"),
    close,
  );
  const page = new El("MAIN", {}, "Files").add(dlg);
  const c = probe(page, input, 470, 315, input);
  const r = await clearCover(
    { view: async () => ({ url: "", title: "", viewport: { w: VW, h: VH }, refs: [] }), app: () => null, covering: async () => c, exec: async () => ({ ok: true }) },
    "p1",
    { x: 470, y: 315, name: "Rename file" },
    { as: "agent", sleep: async () => {}, settle: 0 },
  );
  assert.deepEqual({ cover: c?.words ?? null, pressed: r.did }, { cover: null, pressed: [] }, "the skill's own dialog was treated as a cover");
});

test("R154 F7: God's Eye View's own welcome layer INSIDE the fixed app root is a real cover over the search box, with only its own controls offered", () => {
  const g = godsEye();
  const nextBtn = new El("BUTTON", {}, "NEXT", "static", { x: 450, y: 600, width: 100, height: 40 });
  const skip = new El("BUTTON", {}, "Skip", "static", { x: 900, y: 40, width: 60, height: 30 });
  const welcome = new El("DIV", {}, "", "fixed", full).add(new El("H2", {}, "Welcome"), new El("P", {}, "Choose your mode"), nextBtn, skip);
  g.app.add(welcome);
  const c = probe(g.app, welcome.children[1]!, 250, 38, g.search);
  assert.ok(c, "the welcome layer over the search box must be found although the whole app is a fixed layer");
  assert.equal(c!.words, "Welcome");
  assert.deepEqual(c!.controls.map((x) => x.name), ["NEXT", "Skip"]);
});

test("R154 F7: a target the probe cannot name is never 'covered' by its own container: the ancestor of the target is the page, not a cover", () => {
  const g = godsEye();
  // top is the flight panel's heading: the target (search box) is outside the panel, the panel is not an overlay, the app root holds the target
  assert.equal(probe(g.app, g.app.children[3]!.children[0]!, 800, 120, g.search), null);
});

test("R154 F7: no target element (the ref could not be resolved) is no cover", () => {
  const g = godsEye();
  assert.equal(probe(g.app, g.search, 250, 38, null), null);
});

test("R154: the page-level probe (the runner, before an agent page step) finds only a real dialog, never the fixed app root", () => {
  const g = godsEye();
  assert.equal(pageProbe(g.app, g.canvas), null);
  const close = new El("BUTTON", { "aria-label": "Close" }, "×", "static", { x: 670, y: 210, width: 20, height: 20 });
  const dlg = new El("DIV", { role: "dialog" }, "", "fixed", { x: 300, y: 200, width: 400, height: 250 }).add(new El("H2", {}, "Tips"), new El("P", {}, "A quick tip."), close);
  g.app.add(dlg);
  const c = pageProbe(g.app, dlg.children[1]!);
  assert.equal(c?.words, "Tips");
  assert.deepEqual(c?.controls.map((x) => x.name), ["Close"]);
});

test("R154 F8: the page-level probe counts the editable fields of a dialog and whether one is filled (a compose box is never closed on a guess)", () => {
  const g = godsEye();
  const close = new El("BUTTON", { "aria-label": "Close" }, "×", "static", { x: 670, y: 210, width: 20, height: 20 });
  const subject = new El("INPUT", { type: "text" }, "", "static", { x: 320, y: 260, width: 300, height: 20 });
  subject.value = "Q3 numbers";
  const send = new El("INPUT", { type: "submit" }, "", "static", { x: 320, y: 400, width: 60, height: 20 });
  const dlg = new El("DIV", { role: "dialog" }, "", "fixed", { x: 300, y: 200, width: 400, height: 250 }).add(new El("H2", {}, "New message"), subject, send, close);
  g.app.add(dlg);
  const c = pageProbe(g.app, dlg.children[0]!);
  assert.equal(c?.fields, 1);
  assert.equal(c?.filled, true);
  const tip = new El("DIV", { role: "dialog" }, "", "fixed", { x: 300, y: 200, width: 400, height: 250 }).add(new El("H2", {}, "Tips"), close);
  const g2 = godsEye();
  g2.app.add(tip);
  assert.equal(pageProbe(g2.app, tip.children[0]!)?.fields, undefined);
});
