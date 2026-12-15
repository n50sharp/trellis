// explore-an-app: the safe-actions guard and the agent-action -> recorder events conversion.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as ext from "../../../browser-ext/src/snapshot.ts";
import * as pane from "../../../pane/src/driver/snapshot.ts";
import { EXPLORE_DEFAULT_MS, EXPLORE_MAX_MS, FeatureList, agentEvents, exploreCheck, exploreLimitMs, exploreViewFromText, sweepFeatures, type ExploreView } from "./explore.ts";
import * as ex from "./explore_skill.ts";
import { ExplorePlan, appBuild, itemKey, journalKey, loadExplore, recordRun, saveRun, type ExploreSkillPort } from "./explore_skill.ts";
import { FixturePane, LAYOUT_A, MemStore } from "./fixture.test-util.ts";
import { buildSkillText, deriveGoal, LearnService, skillId } from "./index.ts";
import { deriveCheck, exploreObjectives, type KnownSkill, type ObjectiveSurface } from "./objective.ts";
import { Recorder } from "./recorder.ts";
import type { SeedItem, SeedList } from "./seed.ts";
import type { LearnedApp, LearnedSkillData, LearnPanePort, LearnStep, LearnTarget, PaneView } from "./types.ts";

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

// ---- the list of clickable features, one skill per feature, until the list is done or the time is up ----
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

// ---- R152: covered items checked against saved skills now (merged from explore_covered_r152.test.ts) ----

const Q_ORIGIN = "http://quake.test";
const Q_APP = { name: "Quake Map", origin: Q_ORIGIN };
const T0 = Date.parse("2026-12-07T10:00:00Z");
const NOW = new Date(T0).toISOString();

const seedItem = (name: string): SeedItem => ({ name, kind: "read", evidence: [{ source: "route", text: `/${name.toLowerCase()}` }] });
const SEED: SeedList = { app: Q_APP.name, origin: Q_ORIGIN, taken_at: "2026-12-07T09:00:00Z", notes: [], looked: { scripts: 0, tool_lists: 0 }, items: [seedItem("Earthquakes"), seedItem("Launches")] };

class MemSkills implements ExploreSkillPort {
  files = new Map<string, string>();
  async read(id: string, file = "SKILL.md"): Promise<string | undefined> {
    return this.files.get(`${id}/${file}`);
  }
  async create(id: string, text: string): Promise<void> {
    this.files.set(`${id}/SKILL.md`, text);
  }
  async patch(id: string, oldText: string, newText: string): Promise<void> {
    this.files.set(`${id}/SKILL.md`, this.files.get(`${id}/SKILL.md`)!.replace(oldText, () => newText));
  }
  async writeFile(id: string, rel: string, content: string): Promise<void> {
    this.files.set(`${id}/${rel}`, content);
  }
}

function fakeQuakeApp() {
  const on = new Set<string>();
  const presses: string[] = [];
  let recorded: string[] = [];
  let clock = T0;
  const view = (): ExploreView => ({
    url: `${Q_ORIGIN}/map`,
    title: "Quake map",
    viewport: { w: 1280, h: 720 },
    refs: [
      { ref: "e1", role: "button", name: "Earthquakes" },
      { ref: "e2", role: "button", name: "Launches" },
      ...[...on].map((n, i) => ({ ref: `e${10 + i}`, role: "heading", name: `${n} shown` })),
    ],
  });
  const surface: ObjectiveSurface = {
    look: async () => view(),
    act: async (req) => {
      clock += 1000;
      if (req["kind"] === "navigate") {
        on.clear();
        return { ok: true };
      }
      const name = String(req["text"] ?? "");
      if (!view().refs.some((r) => r.name === name)) return { ok: false, summary: "I cannot find that on the page as it is now" };
      presses.push(name);
      recorded.push(name);
      on.add(name);
      return { ok: true };
    },
    save: async (name) => {
      if (recorded.length === 0) throw new Error("nothing new was recorded since the last saved skill");
      recorded = [];
      return name;
    },
    drop: async () => {
      recorded = [];
    },
  };
  return { surface, presses, now: () => clock };
}

async function oneRun(skills: MemSkills, when: number, known: readonly KnownSkill[]) {
  const nowIso = new Date(when).toISOString();
  const app = fakeQuakeApp();
  const loaded = await loadExplore(skills, Q_APP, nowIso);
  const build = appBuild(SEED);
  const plan = new ExplorePlan(loaded.journal, loaded.method, { ...(build ? { build } : {}), now: when, known: new Map(known.map((k) => [itemKey(k.name), k.status])) });
  const features = new FeatureList(Q_ORIGIN);
  features.add(await app.surface.look());
  const res = await exploreObjectives({ seed: SEED, features, surface: app.surface, limitMs: 600_000, now: app.now, readyGapMs: 0, known, plan });
  const saved = await saveRun(skills, Q_APP, loaded, { trail: res.trail, build, nowIso });
  return { app, res, saved };
}

const covered = (name: string, skill: string | undefined) =>
  recordRun(ex.parseJournal(undefined, Q_APP.name, NOW), [{ name, kind: "ability", way: "click", outcome: "covered", ...(skill ? { skill } : {}), presses: 1, available: ["click"] }], { nowIso: NOW });
const askOf = (name: string) => ({ name, kind: "ability" as const, ways: ["click" as const] });
const planOf = (j: ex.Journal, known?: ReadonlyMap<string, "working" | "not_working" | "untested">) => new ExplorePlan(j, ex.defaultMethod(), { now: T0, ...(known ? { known } : {}) });

test("R152: a covered item counts only while a saved WORKING skill still covers it (checked now)", () => {
  const j = covered("Earthquakes", "Get earthquakes");
  const key = itemKey("Get earthquakes");
  const gone = planOf(j, new Map()).decide(askOf("Earthquakes"));
  assert.equal(gone.action, "try");
  assert.equal(gone.skip, undefined);
  assert.match(gone.reopened ?? "", /no longer saved/);
  assert.equal(planOf(j, new Map([[itemKey("Show launches"), "working" as const]])).decide(askOf("Earthquakes")).action, "try");
  const ok = planOf(j, new Map([[key, "working" as const]])).decide(askOf("Earthquakes"));
  assert.equal(ok.action, "recheck");
  assert.equal(ok.recheck, "Get earthquakes");
  assert.match(planOf(j, new Map([[key, "not_working" as const]])).decide(askOf("Earthquakes")).reopened ?? "", /test run failed/);
  assert.equal(planOf(j, new Map([[key, "untested" as const]])).decide(askOf("Earthquakes")).action, "try");
  assert.equal(planOf(covered("Earthquakes", "Quake Map: Get earthquakes"), new Map([[key, "working" as const]])).decide(askOf("Earthquakes")).action, "recheck");
});

test("R152: an item whose journal entry names no skill ('by an earlier run') is not trusted once the skills are known", () => {
  const j = covered("Earthquakes", undefined);
  assert.equal(planOf(j, new Map()).decide(askOf("Earthquakes")).action, "try");
  assert.equal(planOf(j, new Map([[itemKey("Get earthquakes"), "working" as const]])).decide(askOf("Earthquakes")).action, "try", "the pass then finds the working skill by its objective");
});

test("R152: after every skill is deleted, a feature the journal said was covered is explored again and not listed as covered", async () => {
  const skills = new MemSkills();
  const r1 = await oneRun(skills, T0, []);
  assert.deepEqual(r1.app.presses.sort(), ["Earthquakes", "Launches"]);
  const j1 = JSON.parse(skills.files.get("explore-quake-map/references/journal.json")!);
  const saved = (["Earthquakes", "Launches"] as const).map((n) => j1.items[journalKey("ability", n)]);
  assert.ok(saved.every((e) => e.last === "covered" && e.skill), "run 1 covered both and named the skill");
  const working: KnownSkill[] = saved.map((e) => ({ name: e.skill as string, status: "working" as const }));

  const r2 = await oneRun(skills, T0 + 86_400_000, working);
  assert.deepEqual(r2.app.presses, []);
  assert.deepEqual(r2.res.rechecks.map((r) => r.skill).sort(), working.map((w) => w.name).sort());
  assert.deepEqual(r2.res.alreadyCovered.map((a) => a.name).sort(), ["Earthquakes", "Launches"]);
  assert.match(r2.res.message, /Already covered by a working skill/);

  const r3 = await oneRun(skills, T0 + 2 * 86_400_000, []);
  assert.deepEqual(r3.app.presses.sort(), ["Earthquakes", "Launches"]);
  assert.deepEqual(r3.res.alreadyCovered, []);
  assert.doesNotMatch(r3.res.message, /Already covered|earlier run/);
  assert.deepEqual(r3.res.saved.sort(), saved.map((e) => e.skill as string).sort(), "the skills are saved again");

  const r4 = await oneRun(skills, T0 + 3 * 86_400_000, [working[0]!]);
  assert.deepEqual(r4.res.alreadyCovered.map((a) => a.skill), [working[0]!.name]);
  assert.equal(r4.app.presses.length, 1);
  assert.notEqual(r4.app.presses[0], r4.res.alreadyCovered[0]!.name);
});

test("R152: forgetCovered drops the covered items of the journal and keeps the rest of the exploring skill", async () => {
  const skills = new MemSkills();
  await oneRun(skills, T0, []);
  const id = "explore-quake-map";
  const loaded = await loadExplore(skills, Q_APP, NOW);
  const withFail = recordRun(loaded.journal, [{ name: "Tides", kind: "ability", way: "click", outcome: "failed", why: "nothing changed", presses: 1, available: ["click"] }], { nowIso: NOW });
  await skills.writeFile(id, "references/journal.json", JSON.stringify(withFail));
  const method = skills.files.get(`${id}/SKILL.md`);
  const was = Object.values(withFail.items).filter((e) => e.last === "covered").length;
  assert.ok(was >= 2, "both abilities (and the controls they were pressed through) were covered");
  assert.equal(await ex.forgetCovered(skills, Q_APP, NOW), was);
  const after = JSON.parse(skills.files.get(`${id}/references/journal.json`)!);
  assert.deepEqual(Object.keys(after.items), [journalKey("ability", "Tides")]);
  assert.equal(skills.files.get(`${id}/SKILL.md`), method, "the method is untouched");
  assert.equal(await ex.forgetCovered(skills, Q_APP, NOW), 0, "nothing more to forget");
  assert.equal(await ex.forgetCovered(new MemSkills(), Q_APP, NOW), 0, "an app with no exploring skill has nothing to forget");
});

const tgt = (name: string): LearnTarget => ({ role: "button", name, point: { x: 10, y: 10 }, vw: 1280, vh: 720 });
const click1 = (name: string): LearnStep => ({ kind: "click", target: tgt(name) });

test("R152: delete all tells the node which apps lost skills, so their covered items are forgotten (not for a skill that stayed)", async () => {
  const store = new MemStore();
  const A: LearnedApp = { name: "World map", origin: "http://maps.test:8080" };
  const B: LearnedApp = { name: "Other app", origin: "http://other.test" };
  for (const [app, name] of [[A, "show cloud layer"], [B, "show other thing"]] as const) {
    const data: LearnedSkillData = { v: 1, app, name, start_url: `${app.origin}/`, steps: [click1("Layers")], goal: deriveGoal(name, [click1("Layers")]) };
    await store.create(skillId(app, name), buildSkillText(data));
  }
  const told: LearnedApp[][] = [];
  const svc = new LearnService({ panes: new FixturePane(LAYOUT_A), store, settleMs: 0, sleep: async () => {}, backup: async () => "/backup", afterDeleteAll: async (apps) => void told.push(apps) });
  const r = await svc.deleteAll("all");
  assert.equal(r.deleted.length, 2);
  assert.equal(told.length, 1);
  assert.deepEqual(told[0]!.map((a) => a.origin).sort(), [A.origin, B.origin]);

  const store2 = new MemStore();
  const dataA: LearnedSkillData = { v: 1, app: A, name: "show cloud layer", start_url: `${A.origin}/`, steps: [click1("Layers")], goal: deriveGoal("show cloud layer", [click1("Layers")]) };
  const idA = skillId(A, "show cloud layer");
  await store2.create(idA, buildSkillText(dataA));
  store2.archive = async () => {
    throw new Error("locked");
  };
  const told2: LearnedApp[][] = [];
  const svc2 = new LearnService({ panes: new FixturePane(LAYOUT_A), store: store2, settleMs: 0, sleep: async () => {}, backup: async () => "/backup", afterDeleteAll: async (apps) => void told2.push(apps) });
  const r2 = await svc2.deleteAll("here");
  assert.equal(r2.kept.length, 1);
  assert.deepEqual(told2.flat(), []);
});

// ---- D78: exploreViewFromText (merged from explore_d78.test.ts) ----

const ADDON_TEXT = `Page: God's Eye View
URL: http://127.0.0.1:42003/map
Viewport: 1280x720 CSS px (x and y clicks use these units)

Headings:
## Fleet

Interactive elements:
[e1] link "Machines"
[e2] button "Delete all" (disabled)
[e3] searchbox "Search machines"
[e4] textbox "Sensitive field"
[e5] link "report.pdf"
`;
const ADDON_ORIGIN = "http://127.0.0.1:42003";

test("exploreViewFromText parses page, url, viewport and refs", () => {
  const v = exploreViewFromText(ADDON_TEXT);
  assert.equal(v.url, "http://127.0.0.1:42003/map");
  assert.equal(v.title, "God's Eye View");
  assert.deepEqual(v.viewport, { w: 1280, h: 720 });
  assert.deepEqual(v.refs.map((r) => [r.ref, r.role, r.name]), [
    ["e1", "link", "Machines"],
    ["e2", "button", "Delete all"],
    ["e3", "searchbox", "Search machines"],
    ["e4", "textbox", "Sensitive field"],
    ["e5", "link", "report.pdf"],
  ]);
  assert.equal(v.refs[3]!.sensitive, true);
  assert.ok(!v.refs[0]!.sensitive);
});

test("fallback url/title only fill what the text lacks", () => {
  const full = exploreViewFromText(ADDON_TEXT, { url: "http://other/", title: "Other" });
  assert.equal(full.url, "http://127.0.0.1:42003/map");
  assert.equal(full.title, "God's Eye View");
  const bare = exploreViewFromText('[e1] button "Go"', { url: "http://other/", title: "Other" });
  assert.equal(bare.url, "http://other/");
  assert.equal(bare.title, "Other");
});

test("escaped quotes in names are unescaped", () => {
  const v = exploreViewFromText('[e1] button "Say \\"hi\\""');
  assert.equal(v.refs[0]!.name, 'Say "hi"');
});

test("exploreCheck on the add-on view", () => {
  const view = exploreViewFromText(ADDON_TEXT);
  const ctx = { view, appOrigin: ADDON_ORIGIN };
  assert.deepEqual(exploreCheck({ kind: "click", ref: "e1" }, ctx), { ok: true });
  const del = exploreCheck({ kind: "click", ref: "e2" }, ctx);
  assert.equal(del.ok, false);
  assert.match(del.ok ? "" : del.reason, /delete/i);
  assert.deepEqual(exploreCheck({ kind: "type", ref: "e3", text: "fleet" }, ctx), { ok: true });
  assert.equal(exploreCheck({ kind: "type", ref: "e4", text: "fleet" }, ctx).ok, false);
  const file = exploreCheck({ kind: "click", ref: "e5" }, ctx);
  assert.equal(file.ok, false);
  assert.match(file.ok ? "" : file.reason, /download/i);
  assert.equal(exploreCheck({ kind: "click", ref: "e99" }, ctx).ok, false);
});

// K23: a toggle's aria-pressed (and the other state flags) reaches exploring, so deriveCheck sees it flip.
test("K23: the add-on view keeps the state each line's flags say, and only that", () => {
  const rows: Array<[string, Record<string, unknown>]> = [
    ["(pressed)", { pressed: true }],
    ["(not pressed, focused)", { pressed: false }],
    ["(disabled, pressed)", { pressed: true }],
    ["(checked)", { checked: true }],
    ["(mixed)", { checked: "mixed" }],
    ["(expanded)", { expanded: true }],
    ["(collapsed)", { expanded: false }],
    ["(selected)", { selected: true }],
    ["(focused, has value)", {}],
    ["(disabled)", {}],
    ["", {}],
  ];
  const v = exploreViewFromText(rows.map(([flags], i) => `[e${i + 1}] button "B${i + 1}" ${flags}`.trimEnd()).join("\n"));
  assert.equal(v.refs.length, rows.length);
  const states = v.refs.map((r, i) => [rows[i]![0], Object.fromEntries(Object.entries(r).filter(([k]) => ["pressed", "checked", "expanded", "selected"].includes(k)))]);
  assert.deepEqual(states, rows);
});

// The OSIRIS view toggle as really captured (probe of the live app): "2D Map" is pressed, aria-pressed swaps on the two buttons.
const OSIRIS_URL = "http://osiris.test/";
const toggle = (backendDOMNodeId: number, name: string, pressed: boolean, focused: boolean) => ({
  backendDOMNodeId,
  role: "button",
  name,
  disabled: false,
  focused,
  editable: false,
  hasValue: false,
  selected: false,
  pressed,
});
const OSIRIS_BEFORE = [toggle(2846, "3D Globe", true, false), toggle(70, "2D Map", false, false)];
const OSIRIS_AFTER = [toggle(2846, "3D Globe", false, false), toggle(70, "2D Map", true, true)];

type ToggleInput = ReturnType<typeof toggle>;
// Each renderer gives the view exploring really gets: the add-on sends text, a plain pane hands over its snapshot object.
const RENDERERS: Array<[string, () => (inputs: ToggleInput[]) => ExploreView]> = [
  [
    "add-on",
    () => {
      const store = new ext.RefStore();
      return (inputs) => {
        const { generation, refs } = store.bind(1, inputs);
        const { text } = ext.renderSnapshot({ url: OSIRIS_URL, title: "OSIRIS", refs, documentGeneration: generation });
        return exploreViewFromText(text, { url: OSIRIS_URL });
      };
    },
  ],
  [
    "pane",
    () => {
      const store = new pane.RefStore();
      const scope = { paneId: "p1", leaseId: "l1", frameId: "main", documentGeneration: 1 };
      return (inputs) => {
        const minted = store.replace(scope, inputs);
        assert.ok(minted.ok);
        return pane.renderSnapshot({ url: OSIRIS_URL, title: "OSIRIS", viewport: { w: 1280, h: 800 }, nodes: inputs, headings: [], text: "" }, minted.refs, scope) as ExploreView;
      };
    },
  ],
];

for (const [label, renderer] of RENDERERS) {
  test(`K23 gate (${label} renderer): the OSIRIS 2D Map toggle press is confirmed as a switch turned on`, () => {
    const view = renderer();
    const before = view(OSIRIS_BEFORE);
    const after = view(OSIRIS_AFTER);
    assert.deepEqual(after.refs.map((r) => r.name), ["3D Globe", "2D Map"]);
    assert.deepEqual(deriveCheck(before, after, { name: "2D Map", role: "button" }), { kind: "switch", name: "2D Map", state: "on" });
  });

  test(`K23 pin (${label} renderer): a press that flips nothing gives no check`, () => {
    const view = renderer();
    const before = view(OSIRIS_BEFORE);
    const after = view([OSIRIS_BEFORE[0]!, { ...OSIRIS_BEFORE[1]!, focused: true }]);
    assert.equal(deriveCheck(before, after, { name: "2D Map", role: "button" }), null);
  });
}

test("K29: exploreViewFromText parses a filled element whose value holds parentheses and commas", () => {
  const v = exploreViewFromText('[e166] combobox "Search places" (expanded, focused, value "Japan (Tokyo, JP)")');
  assert.equal(v.refs.length, 1);
  assert.equal(v.refs[0]!.ref, "e166");
  assert.equal(v.refs[0]!.role, "combobox");
  assert.equal(v.refs[0]!.name, "Search places");
  assert.equal(v.refs[0]!.expanded, true);
});

test("K29: exploreViewFromText is not confused by commas, closing parens, escaped quotes, or fake flag words inside value", () => {
  const v = exploreViewFromText([
    '[e7] button "Filter" (disabled, pressed, value "a, not pressed, ) \\"ok\\"", selected)',
    '[e8] checkbox "Agree" (value "pressed, ) mixed", checked)',
  ].join("\n"));
  assert.equal(v.refs.length, 2);
  assert.equal(v.refs[0]!.ref, "e7");
  assert.equal(v.refs[0]!.pressed, true);
  assert.equal(v.refs[0]!.selected, true);
  assert.equal(v.refs[1]!.ref, "e8");
  assert.equal(v.refs[1]!.checked, true);
  assert.equal(v.refs[1]!.pressed, undefined);
});
