// R108 (Kheira v1.0.1) explore-an-app: the safe-actions guard and the agent-action -> recorder events conversion.
import assert from "node:assert/strict";
import { test } from "node:test";
import { EXPLORE_DEFAULT_MS, EXPLORE_MAX_MS, FeatureList, agentEvents, exploreCheck, exploreLimitMs, sweepFeatures, type ExploreView } from "./explore.ts";
import { Recorder } from "./recorder.ts";
import type { LearnPanePort, PaneView } from "./types.ts";

const box = (x: number, y: number) => ({ x, y, w: 80, h: 30 });
const VIEW: ExploreView = {
  url: "http://shop.test:8080/orders",
  title: "Orders",
  viewport: { w: 1280, h: 720 },
  refs: [
    { ref: "e1", role: "menuitem", name: "Reports", box: box(10, 10) },
    { ref: "e2", role: "searchbox", name: "Search orders", box: box(110, 10) },
    { ref: "e3", role: "button", name: "Delete", box: box(210, 10) },
    { ref: "e4", role: "textbox", name: "Password", sensitive: true, box: box(310, 10) },
    { ref: "e5", role: "link", name: "Docs", href: "https://other.example/docs", box: box(410, 10) },
    { ref: "e6", role: "button", name: "Save changes", box: box(510, 10) },
    { ref: "e7", role: "link", name: "Order 1042", href: "/orders/1042", box: box(610, 10) },
    { ref: "e8", role: "textbox", name: "Customer name", box: box(710, 10) },
    { ref: "e9", role: "link", name: "Monthly report (PDF)", href: "/files/report.pdf", box: box(810, 10) },
    { ref: "e10", role: "button", name: "Place order", box: box(910, 10) },
  ],
};
const APP = "http://shop.test:8080";
const check = (req: Record<string, unknown>, view: ExploreView = VIEW) => exploreCheck(req, { view, appOrigin: APP });

test("limit: default 15 minutes, at most 30, never below 1 (R110)", () => {
  assert.equal(EXPLORE_DEFAULT_MS, 15 * 60_000);
  assert.equal(EXPLORE_MAX_MS, 30 * 60_000);
  assert.equal(exploreLimitMs(undefined), 15 * 60_000);
  assert.equal(exploreLimitMs(5), 5 * 60_000);
  assert.equal(exploreLimitMs(20), 20 * 60_000);
  assert.equal(exploreLimitMs(60), 30 * 60_000);
  assert.equal(exploreLimitMs(0), 15 * 60_000);
  assert.equal(exploreLimitMs(Number.NaN), 15 * 60_000);
});

// ---- R110: the list of clickable features, one skill per feature, until the list is done or the time is up ----
const layerView = (n: number): ExploreView => ({
  url: "http://gev.test/map",
  title: "God's Eye View",
  viewport: { w: 1280, h: 720 },
  refs: [
    ...Array.from({ length: n }, (_, i) => ({ ref: `e${i + 1}`, role: i % 2 ? "switch" : "button", name: `Layer ${i + 1}`, box: box(10, 10 + i * 40) })),
    { ref: "d1", role: "button", name: "Delete flight plan", box: box(10, 900) },
    { ref: "d2", role: "link", name: "Docs", href: "https://other.example/docs", box: box(10, 940) },
    { ref: "d3", role: "textbox", name: "Password", sensitive: true, box: box(10, 980) },
    { ref: "d4", role: "button", name: "layer 1", box: box(10, 1020) }, // the same feature again
  ],
});

test("the feature list keeps only safe, named, distinct clickable features", () => {
  const l = new FeatureList("http://gev.test");
  assert.equal(l.add(layerView(12)), 12);
  assert.deepEqual(l.pending().map((f) => f.name).slice(0, 3), ["Layer 1", "Layer 2", "Layer 3"]);
  assert.equal(l.add(layerView(12)), 0, "the same page again adds nothing");
  assert.equal(l.add({ ...layerView(0), refs: [{ ref: "x1", role: "tab", name: "Weather", box: box(1, 1) }] }), 1, "a feature on another screen is added");
  assert.equal(l.total, 13);
});

test("explore with 12 features saves 12 skills, one per feature", async () => {
  const l = new FeatureList("http://gev.test");
  l.add(layerView(12));
  const visited: string[] = [];
  const out = await sweepFeatures(l, { limitMs: 15 * 60_000, now: () => 0, visit: async (f) => { visited.push(f.name); return `Show ${f.name}`; } });
  assert.equal(out.saved.length, 12);
  assert.deepEqual(out.skipped, []);
  assert.deepEqual(visited.length, 12);
  assert.match(out.message, /12 skills/);
  assert.match(out.message, /nothing skipped/i);
});

test("when the time is up the skipped features are named in the last message", async () => {
  const l = new FeatureList("http://gev.test");
  l.add(layerView(12));
  let t = 0;
  const out = await sweepFeatures(l, { limitMs: 5 * 60_000, now: () => t, visit: async (f) => { t += 60_000; return `Show ${f.name}`; } });
  assert.equal(out.saved.length, 5);
  assert.equal(out.skipped.length, 7);
  assert.equal(out.timeUp, true);
  assert.match(out.message, /time was up/i);
  assert.match(out.message, /Layer 6/);
  assert.match(out.message, /Layer 12/);
});

test("a feature that gave nothing worth keeping is named as skipped with a reason, and the sweep goes on", async () => {
  const l = new FeatureList("http://gev.test");
  l.add(layerView(3));
  const out = await sweepFeatures(l, { limitMs: 60_000, now: () => 0, visit: async (f) => (f.name === "Layer 2" ? { skip: "it did nothing I could see" } : `Show ${f.name}`) });
  assert.deepEqual(out.saved, ["Show Layer 1", "Show Layer 3"]);
  assert.deepEqual(out.skipped.map((s) => [s.name, s.why]), [["Layer 2", "it did nothing I could see"]]);
  assert.match(out.message, /Layer 2/);
});

test("a visit that throws is skipped with its reason, not fatal", async () => {
  const l = new FeatureList("http://gev.test");
  l.add(layerView(2));
  const out = await sweepFeatures(l, { limitMs: 60_000, now: () => 0, visit: async (f) => { if (f.name === "Layer 1") throw new Error("pane is gone"); return "ok"; } });
  assert.equal(out.saved.length, 1);
  assert.match(out.skipped[0]!.why, /pane is gone/);
});

test("guard allows a menu click, a link inside the app, a search, scrolling and moving around inside the site", () => {
  assert.deepEqual(check({ kind: "click", ref: "e1" }), { ok: true });
  assert.deepEqual(check({ kind: "click", ref: "e7" }), { ok: true });
  assert.deepEqual(check({ kind: "click", text: "Reports" }), { ok: true });
  assert.deepEqual(check({ kind: "type", ref: "e2", text: "1042", submit: true }), { ok: true });
  assert.deepEqual(check({ kind: "scroll", dy: 400 }), { ok: true });
  assert.deepEqual(check({ kind: "key", key: "Escape" }), { ok: true });
  assert.deepEqual(check({ kind: "navigate", url: "http://shop.test:8080/reports?month=11" }), { ok: true });
  assert.deepEqual(check({ kind: "batch", actions: [{ kind: "click", ref: "e1" }, { kind: "scroll", dy: 100 }] }), { ok: true });
});

test("guard refuses a Delete button, a Save, a Place order, each with a plain reason", () => {
  for (const ref of ["e3", "e6", "e10"]) {
    const r = check({ kind: "click", ref });
    assert.equal(r.ok, false);
    assert.match((r as { reason: string }).reason, /explor|look|save|send|change/i);
  }
  const d = check({ kind: "click", text: "delete" });
  assert.equal(d.ok, false);
});

test("guard refuses typing into a password field, into a plain form field, and text that looks like a secret", () => {
  const p = check({ kind: "type", ref: "e4", text: "hunter2" });
  assert.equal(p.ok, false);
  assert.match((p as { reason: string }).reason, /password/i);
  const f = check({ kind: "type", ref: "e8", text: "Ann" });
  assert.equal(f.ok, false);
  assert.match((f as { reason: string }).reason, /search/i);
  assert.equal(check({ kind: "type", ref: "e2", text: "sk-abcdefghijklmnopqrstuvwxyz0123" }).ok, false);
});

test("guard refuses an off-site link, an off-site address, a download, and a page that is already off-site", () => {
  const l = check({ kind: "click", ref: "e5" });
  assert.equal(l.ok, false);
  assert.match((l as { reason: string }).reason, /site/i);
  const n = check({ kind: "navigate", url: "https://evil.example/" });
  assert.equal(n.ok, false);
  assert.match((n as { reason: string }).reason, /site/i);
  assert.equal(check({ kind: "navigate", url: "file:///etc/passwd" }).ok, false);
  const dl = check({ kind: "click", ref: "e9" });
  assert.equal(dl.ok, false);
  assert.match((dl as { reason: string }).reason, /download/i);
  const off = check({ kind: "click", ref: "e1" }, { ...VIEW, url: "https://login.other.example/" });
  assert.equal(off.ok, false);
});

test("guard refuses what is not looking: a Delete key, a shortcut, run_skill, and one bad step refuses a whole batch", () => {
  assert.equal(check({ kind: "key", key: "Delete" }).ok, false);
  assert.equal(check({ kind: "key", key: "s", modifiers: ["Control"] }).ok, false);
  assert.equal(check({ kind: "run_skill", name: "x" }).ok, false);
  assert.equal(check({ kind: "batch", actions: [{ kind: "click", ref: "e1" }, { kind: "click", ref: "e3" }] }).ok, false);
});

test("agentEvents: a click becomes a tap with the element's own role and name (not looked up again after the page changed)", () => {
  const ev = agentEvents({ kind: "click", ref: "e1" }, VIEW);
  assert.equal(ev.length, 1);
  assert.equal(ev[0]!.type, "tap");
  const t = ev[0] as { x: number; y: number; target?: { role?: string; name?: string }; url?: string };
  assert.deepEqual({ x: t.x, y: t.y }, { x: 50, y: 25 });
  assert.equal(t.target?.name, "Reports");
  assert.equal(t.url, VIEW.url);
});

test("agentEvents: typing is a tap on the field then text (a secret field keeps only its length); scroll and key map to wheel and key events", () => {
  const ty = agentEvents({ kind: "type", ref: "e2", text: "1042", submit: true }, VIEW);
  assert.deepEqual(ty.map((e) => e.type), ["tap", "text", "key_down", "key_up"]);
  const pw = agentEvents({ kind: "type", ref: "e4", text: "hunter2" }, VIEW);
  const text = pw.find((e) => e.type === "text") as { secret?: boolean };
  assert.equal(text.secret, true);
  assert.deepEqual(agentEvents({ kind: "scroll", dy: 300 }, VIEW).map((e) => e.type), ["wheel"]);
  assert.deepEqual(agentEvents({ kind: "key", key: "Escape" }, VIEW).map((e) => e.type), ["key_down", "key_up"]);
  assert.deepEqual(agentEvents({ kind: "batch", actions: [{ kind: "click", ref: "e1" }, { kind: "scroll", dy: 5 }] }, VIEW).map((e) => e.type), ["tap", "wheel"]);
  assert.deepEqual(agentEvents({ kind: "wait", ms: 10 }, VIEW), []);
});

test("agentEvents fed to the Recorder make the same steps as the owner's clicks and typing (click, type, scroll, and a navigate noticed from the page address)", async () => {
  let view: PaneView = { ...VIEW, refs: VIEW.refs.map(({ href: _h, ...r }) => r) };
  const port: LearnPanePort = { view: async () => view, app: () => ({ name: "Shop", origin: APP }), exec: async () => ({ ok: true }) };
  const rec = new Recorder(port, "p1");
  await rec.begin();
  await rec.feed(agentEvents({ kind: "click", ref: "e1" }, VIEW));
  view = { ...view, url: "http://shop.test:8080/reports" }; // the click changed the page; the recorded target must still be "Reports"
  await rec.feed(agentEvents({ kind: "type", ref: "e2", text: "1042" }, view));
  await rec.feed(agentEvents({ kind: "scroll", dy: 200 }, view));
  const steps = await rec.finish();
  assert.deepEqual(steps.map((s) => s.kind), ["select", "click", "type", "scroll"]); // a menu item is a "select" step, like the owner's
  const menu = steps[0] as { target: { name: string; role: string } };
  assert.equal(menu.target.name, "Reports");
  assert.equal((steps[2] as { text?: string }).text, "1042");
});

test("guard refuses a ref from an earlier page or a point with nothing under it (stale refs are never healed into a click)", () => {
  const stale = check({ kind: "click", ref: "e999" });
  assert.equal(stale.ok, false);
  assert.match((stale as { reason: string }).reason, /cannot find that on the page as it is now/);
  const nothing = check({ kind: "click", x: 99999, y: 99999 });
  assert.equal(nothing.ok, false);
  const unknownText = check({ kind: "click", text: "zzz not on this page" });
  assert.equal(unknownText.ok, false);
});

test("R120: guard judges verb + object for reset, clear, delete, and send", () => {
  const labels = [
    "Reset view",
    "Reset the view",
    "Reset camera",
    "Reset zoom",
    "Clear filter",
    "Clear all layers",
    "Reset account",
    "Delete file",
    "Send message",
    "Clear data",
    "Reset order",
    "Reset payment",
    "Reset",
    "Clear",
    "Delete view",
  ];
  const safetyView: ExploreView = {
    url: `${APP}/map`,
    title: "Map",
    viewport: { w: 1280, h: 720 },
    refs: labels.map((name, i) => ({ ref: `s${i + 1}`, role: "button", name, box: box(10, 10 + i * 40) })),
  };
  for (const name of ["Reset view", "Reset the view", "Reset camera", "Reset zoom", "Clear filter", "Clear all layers"]) {
    assert.deepEqual(check({ kind: "click", text: name }, safetyView), { ok: true }, `${name} should be allowed`);
  }
  for (const name of ["Reset account", "Delete file", "Send message", "Clear data", "Reset order", "Reset payment", "Reset", "Clear", "Delete view"]) {
    const r = check({ kind: "click", text: name }, safetyView);
    assert.equal(r.ok, false, `${name} should be refused`);
  }
});
