// D108e (Kheira v1.0.7): exploring never leaves the app changed (language, layout, theme, units, panel size): it puts the setting back.
// A fake app (no real app is named) whose language list renames EVERY button and keeps the choice after a reload, like the Ryzen run on 5 Dec
// where one press of "Deutsch DE" made every English button name unfindable for the 24 test runs.
// The chain under test is the real one: exploreObjectives -> the recorder (agentEvents) -> LearnService.cut -> the D96 test run.
import assert from "node:assert/strict";
import { test } from "node:test";
import { agentEvents, FeatureList, type ExploreView } from "./explore.ts";
import { appWideKind } from "./appwide.ts";
import { LearnService } from "./index.ts";
import { MemStore } from "./fixture.test-util.ts";
import { exploreObjectives, type ObjectiveSurface } from "./objective.ts";
import type { SeedList } from "./seed.ts";
import type { ExecAction, ExecResult, LearnPanePort, PaneRef, PaneView } from "./types.ts";

const ORIGIN = "http://map.test:8080";
const LAYERS = ["Live Flights", "Weather"];
const DE: Record<string, string> = { Layers: "Ebenen", "Live Flights": "Live-Fluege", Weather: "Wetter", ON: "AN", OFF: "AUS", "Dark mode": "Dunkler Modus", "Dock to the right": "Rechts andocken", "Minimize panel": "Panel verkleinern", Surprise: "Ueberraschung" };

interface El {
  role: string;
  name: string;
  heading?: string;
  selected?: boolean;
  pressed?: boolean;
  expanded?: boolean;
}

/** A page whose language is a saved setting (it survives a reload) and renames every button but the language list's own (native) names. */
class LangApp implements LearnPanePort {
  url = `${ORIGIN}/map`;
  lang: "en" | "de" | "fr" = "en";
  dark = false;
  panelOpen = false;
  on = new Set<string>();
  clicked: string[] = [];
  private readonly o: { englishVanishes: boolean; surprise: boolean };
  constructor(o: { englishVanishes?: boolean; surprise?: boolean } = {}) {
    this.o = { englishVanishes: o.englishVanishes ?? false, surprise: o.surprise ?? false };
  }
  private tr = (s: string): string => (this.lang === "en" ? s : s.split(" ").map((w) => DE[w] ?? w).join(" ").replace(/^Dark mode$/, "Dunkler Modus"));
  private word = (s: string): string => (this.lang === "en" ? s : (DE[s] ?? s));
  els(): El[] {
    const L = (name: string, code: string, cur: boolean): El => ({ role: "button", name: `${name} ${code}`, heading: "Language", selected: cur });
    const out: El[] = [{ role: "button", name: this.lang === "en" ? "Layers" : DE["Layers"]!, expanded: this.panelOpen }];
    if (!(this.o.englishVanishes && this.lang !== "en")) out.push(L("English", "EN", this.lang === "en"));
    out.push(L("Deutsch", "DE", this.lang === "de"), L("Français", "FR", this.lang === "fr"));
    out.push({ role: "button", name: this.tr("Dark mode"), pressed: this.dark });
    out.push({ role: "button", name: this.tr("Dock to the right") }, { role: "button", name: this.tr("Minimize panel") });
    if (this.o.surprise) out.push({ role: "button", name: this.tr("Surprise") });
    if (this.panelOpen) for (const l of LAYERS) out.push({ role: "button", name: `${this.word(l)}: ${this.word(this.on.has(l) ? "ON" : "OFF")}` });
    return out;
  }
  async view(): Promise<PaneView> {
    const refs: PaneRef[] = this.els().map((e, i) => ({ ref: `e${i + 1}`, role: e.role, name: e.name, ...(e.selected !== undefined ? { selected: e.selected } : {}), ...(e.pressed !== undefined ? { pressed: e.pressed } : {}), ...(e.expanded !== undefined ? { expanded: e.expanded } : {}), ...(e.heading ? { heading: e.heading } : {}), box: { x: 20, y: 20 + i * 40, w: 140, h: 30 } }) as PaneRef);
    return { url: this.url, title: "Fake map", viewport: { w: 1280, h: 720 }, refs };
  }
  app(paneId: string): { name: string; origin: string } | null {
    return paneId === "p1" ? { name: "Fake map", origin: ORIGIN } : null;
  }
  async exec(_paneId: string, a: ExecAction): Promise<ExecResult> {
    if (a.kind === "navigate") {
      this.url = a.url;
      this.panelOpen = false; // the language and theme are saved settings: a reload keeps them
      this.on.clear();
      return { ok: true };
    }
    if (a.kind !== "click") return { ok: true };
    const els = this.els();
    const el = a.text ? els.find((e) => e.name === a.text) : a.ref ? els[Number(a.ref.slice(1)) - 1] : els.find((_, i) => a.y !== undefined && a.y >= 20 + i * 40 && a.y <= 50 + i * 40);
    if (!el) return { ok: false, error: "not found" };
    this.clicked.push(el.name);
    if (el.name === "Layers" || el.name === DE["Layers"]) this.panelOpen = !this.panelOpen;
    if (el.name === "English EN") this.lang = "en";
    if (el.name === "Deutsch DE") this.lang = "de";
    if (el.name === "Français FR") this.lang = "fr";
    if (el.name === this.tr("Dark mode")) this.dark = !this.dark;
    if (el.name === "Surprise") this.lang = "de"; // nothing on the page can undo it
    const m = /^(.*): (ON|OFF|AN|AUS)$/.exec(el.name);
    if (m) {
      const layer = LAYERS.find((l) => this.word(l) === m[1]);
      if (layer) this.on.has(layer) ? this.on.delete(layer) : this.on.add(layer);
    }
    return { ok: true };
  }
}

const noSeed: SeedList = { app: ORIGIN, origin: ORIGIN, taken_at: "2026-12-05T00:00:00Z", items: [], notes: [], looked: { scripts: 0, tool_lists: 0 } };

async function setup(app: LangApp) {
  const store = new MemStore();
  const svc = new LearnService({ panes: app, store, settleMs: 0, sleep: async () => {}, newId: (() => { let n = 0; return () => `lr-${++n}`; })() });
  const sid = (await svc.start({ name: "Fake map", pane_id: "p1" })).id;
  const look = async (): Promise<ExploreView> => (await app.view()) as ExploreView;
  const features = new FeatureList(ORIGIN);
  features.add(await look());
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
  const go = () => exploreObjectives({ seed: noSeed, features, surface, limitMs: 600_000, now: Date.now, readyGapMs: 0 });
  return { app, svc, go };
}

test("D108e: a language list is tried once, switched back, and every saved skill still passes its test run", async () => {
  const t = await setup(new LangApp());
  const out = await t.go();
  const langPresses = t.app.clicked.filter((n) => /^(Deutsch|Français) /.test(n));
  assert.equal(langPresses.length, 1, `at most one language is pressed: ${t.app.clicked.join(" | ")}`);
  assert.equal(t.app.lang, "en", "the language is back");
  assert.equal(t.app.dark, false, "the theme is back");
  assert.ok(t.app.clicked.indexOf("English EN") > t.app.clicked.indexOf(langPresses[0]!), "the original choice was pressed again, after the other one");
  // a press that changes the whole app is not kept as a skill (replaying it would change the app again)
  assert.ok(!(await t.svc.listWithData()).some((s) => /Deutsch|Français|Dark|Dock|Minimize/.test(s.data.name)), JSON.stringify((await t.svc.listWithData()).map((s) => s.data.name)));
  // no way back is known for these two (no state on them): not pressed, and said so
  assert.ok(!t.app.clicked.includes("Dock to the right") && !t.app.clicked.includes("Minimize panel"), t.app.clicked.join(" | "));
  assert.ok(out.skipped.some((s) => /Dock to the right/.test(s.name) && /put (it )?back/.test(s.why)), JSON.stringify(out.skipped));
  assert.ok(out.skipped.some((s) => /other language/.test(s.name)), JSON.stringify(out.skipped));
  assert.match(out.message, /put (it |them |each )?back/, out.message);
  assert.doesNotMatch(out.message, /no longer shows/, out.message);
  assert.ok(out.skipped.some((x) => /Deutsch DE/.test(x.name) && /put it back/.test(x.why)), "the closing message is built from the skipped list, so the tried choice is named there: " + JSON.stringify(out.skipped));
  // the layer switches were reached in English, after the language press was put back
  const skills = await t.svc.listWithData();
  for (const l of LAYERS) assert.ok(skills.some((s) => s.data.name === `Turn ${l} on`), `${l}: ${out.message}`);
  for (const s of skills) {
    const r = await t.svc.verify(s.info.id, "p1", { limitMs: 20_000 });
    assert.equal(r.status, "working", `${s.data.name}: ${JSON.stringify(r)}`);
  }
});

test("D108e: a language that cannot be put back is said plainly and exploring stops there", async () => {
  const t = await setup(new LangApp({ englishVanishes: true }));
  const out = await t.go();
  assert.equal(t.app.clicked.filter((n) => /^(Deutsch|Français) /.test(n)).length, 1);
  assert.match(out.message, /could not put .*back/, out.message);
  assert.ok(out.appChanged && out.appChanged.length === 1, JSON.stringify(out.appChanged));
});

test("D108e: at the end the start view is checked, and a change nothing could undo is said", async () => {
  const t = await setup(new LangApp({ surprise: true }));
  const out = await t.go();
  assert.equal(t.app.lang, "de");
  assert.ok(out.skipped.some((x) => /start view/.test(x.name) && /no longer shows Layers/.test(x.why)), JSON.stringify(out.skipped));
  assert.match(out.message, /start view/, out.message);
  assert.match(out.message, /Layers/, out.message);
});

test("D108e: which controls change the whole app", () => {
  const k = (name: string, group?: string) => appWideKind({ name, role: "button", ref: "e1", url: ORIGIN, ...(group ? { group } : {}) });
  assert.equal(k("Deutsch DE"), "language");
  assert.equal(k("Deutsch", "Language"), "language");
  assert.equal(k("Hindi"), "language");
  assert.equal(k("Dock to the right"), "layout");
  assert.equal(k("Minimize panel"), "size");
  assert.equal(k("Dark mode"), "theme");
  assert.equal(k("Imperial units"), "units");
  assert.equal(k("Live Flights: OFF"), null);
  assert.equal(k("Open the Settings tab"), null);
  assert.equal(k("Layers"), null);
  assert.equal(k("Theme"), null, "a bare noun opens a list");
  assert.equal(k("Units"), null);
});
