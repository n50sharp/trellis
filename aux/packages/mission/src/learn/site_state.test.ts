// D108j (Kheira v1.0.7): after exploring, what the site saved in the browser (local storage, session storage, its cookies) is exactly what it
// was before. A fake app (no real app is named) saves its panel and layer state as it is clicked, and again from memory when the page is left.
// The page scripts are really run (node:vm); the chain under test is exploreObjectives -> savedState (site_state.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { FeatureList, type ExploreView } from "./explore.ts";
import { exploreObjectives, type ObjectiveSurface } from "./objective.ts";
import { siteStateKeeper, type SiteCookie } from "./site_state.ts";

const ORIGIN = "https://map.example.test";
const OTHER = "https://other.example.test";

class FakeStorage {
  readonly m = new Map<string, string>();
  get length(): number {
    return this.m.size;
  }
  key(i: number): string | null {
    return [...this.m.keys()][i] ?? null;
  }
  getItem(k: string): string | null {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.m.set(k, String(v));
  }
  removeItem(k: string): void {
    this.m.delete(k);
  }
}

const cookie = (name: string, value: string, domain = "map.example.test"): SiteCookie => ({ name, value, domain, path: "/", secure: true, httpOnly: false, expires: -1 });

/** One browser tab on a map app that saves what the owner opens and switches on. */
class Browser {
  origin = ORIGIN;
  readonly stores = new Map<string, { local: FakeStorage; session: FakeStorage }>();
  cookies: SiteCookie[] = [cookie("seen", "owner"), cookie("theirs", "keep", "other.example.test"), cookie("wide", "keep", ".example.test")];
  panelOpen = false;
  layers = new Set<string>();
  reloads = 0;
  private readonly scripts = new Map<string, string>();
  private seq = 0;
  private old = false;
  constructor() {
    this.store(ORIGIN).local.setItem("panel", "closed");
    this.store(ORIGIN).local.setItem("layers", "Rivers");
    this.store(ORIGIN).local.setItem("__proto__", "odd key");
    this.store(ORIGIN).session.setItem("tab", "map");
    this.store(OTHER).local.setItem("panel", "theirs");
    this.load();
  }
  store(o: string): { local: FakeStorage; session: FakeStorage } {
    let s = this.stores.get(o);
    if (!s) this.stores.set(o, (s = { local: new FakeStorage(), session: new FakeStorage() }));
    return s;
  }
  snapshot(o = ORIGIN): unknown {
    const s = this.store(o);
    const host = new URL(o).hostname;
    return { local: [...s.local.m].sort(), session: [...s.session.m].sort(), cookies: this.cookies.filter((c) => c.domain === host).map((c) => `${c.name}=${c.value}`).sort() };
  }
  /** The app reads its saved state when it loads. */
  private load(): void {
    const s = this.store(this.origin).local;
    this.panelOpen = s.getItem("panel") === "open";
    this.layers = new Set((s.getItem("layers") ?? "").split(",").filter(Boolean));
  }
  /** The app writes its state from memory (on every click, and when the page is left). */
  private persist(): void {
    if (this.origin !== ORIGIN) return;
    const s = this.store(ORIGIN);
    s.local.setItem("panel", this.panelOpen ? "open" : "closed");
    s.local.setItem("layers", [...this.layers].join(","));
  }
  private run(expression: string): unknown {
    const s = this.store(this.origin);
    const old = this.old;
    const window: Record<string, unknown> = old ? { __kheiraBeforeReload: true } : {};
    window["top"] = window;
    window["self"] = window;
    const box = { location: { origin: this.origin }, localStorage: s.local, sessionStorage: s.session, window, document: { readyState: "complete" } };
    const value = vm.runInNewContext(expression, box);
    if (window["__kheiraBeforeReload"]) this.old = true;
    return value;
  }
  navigate(url: string): void {
    this.persist(); // leaving the page: the app writes what it has in memory
    this.origin = new URL(url).origin;
    this.old = false;
    for (const src of this.scripts.values()) this.run(src);
    this.load();
    this.reloads++;
  }
  click(name: string): void {
    if (name === "Layers") this.panelOpen = !this.panelOpen;
    const m = /^(.*): (ON|OFF)$/.exec(name);
    if (m) this.layers.has(m[1]!) ? this.layers.delete(m[1]!) : this.layers.add(m[1]!);
    this.persist();
    const s = this.store(ORIGIN);
    s.local.setItem("lastClicked", name); // a key added by exploring
    s.session.setItem("tab", "layers");
    this.cookies = [...this.cookies.filter((c) => c.name !== "seen" && c.name !== "added"), cookie("seen", name), cookie("added", "1")];
  }
  async send(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    if (method === "Runtime.evaluate") return { result: { value: this.run(String(params["expression"])) } };
    if (method === "Network.getAllCookies") return { cookies: this.cookies.map((c) => ({ ...c })) };
    if (method === "Network.deleteCookies") this.cookies = this.cookies.filter((c) => !(c.name === params["name"] && c.domain === params["domain"] && c.path === params["path"]));
    if (method === "Network.setCookie") {
      const c = params as unknown as SiteCookie;
      this.cookies = [...this.cookies.filter((x) => !(x.name === c.name && x.domain === c.domain && x.path === c.path)), { ...c }];
      return { success: true };
    }
    if (method === "Page.addScriptToEvaluateOnNewDocument") {
      const identifier = String(++this.seq);
      this.scripts.set(identifier, String(params["source"]));
      return { identifier };
    }
    if (method === "Page.removeScriptToEvaluateOnNewDocument") this.scripts.delete(String(params["identifier"]));
    if (method === "Page.reload") this.navigate(`${this.origin}/map`);
    if (method === "Page.navigate") this.navigate(String(params["url"]));
    return {};
  }
  get pendingScripts(): number {
    return this.scripts.size;
  }
  view(): ExploreView {
    const names = ["Layers", ...(this.panelOpen ? ["Rivers", "Roads"].map((l) => `${l}: ${this.layers.has(l) ? "ON" : "OFF"}`) : [])];
    return { url: `${ORIGIN}/map`, title: "Fake map", refs: names.map((name, i) => ({ ref: `e${i + 1}`, role: "button", name })) } as ExploreView;
  }
}

const noSleep = async (): Promise<void> => undefined;
const keeperFor = (b: Browser) => siteStateKeeper(() => b, ORIGIN, { sleep: noSleep });

test("D108j: after exploring, the saved panel and layer state is exactly the starting copy, and another site is untouched", async () => {
  const b = new Browser();
  const start = b.snapshot();
  const other = b.snapshot(OTHER);
  const keeper = keeperFor(b);
  const features = new FeatureList(ORIGIN);
  features.add(b.view());
  const pressed: string[] = [];
  const surface: ObjectiveSurface = {
    look: async () => b.view(),
    act: async (req) => {
      if (req["kind"] === "navigate") {
        b.navigate(String(req["url"]));
        return { ok: true };
      }
      const name = b.view().refs.find((r) => r.name === req["text"] || r.ref === req["ref"])?.name;
      if (!name) return { ok: false, summary: "not found" };
      pressed.push(name);
      b.click(name);
      return { ok: true };
    },
    save: async (name) => name,
    savedState: keeper,
  };
  const res = await exploreObjectives({ seed: undefined, features, surface, limitMs: 60_000, now: Date.now, readyGapMs: 0 });
  assert.ok(pressed.length > 0, "exploring pressed something");
  assert.deepEqual(b.snapshot(), start);
  assert.deepEqual(b.snapshot(OTHER), other);
  assert.deepEqual(b.cookies.filter((c) => c.domain !== "map.example.test").map((c) => c.name).sort(), ["theirs", "wide"]);
  assert.equal(b.pendingScripts, 0, "nothing is left that would rewrite a later load");
  assert.ok(!res.skipped.some((s) => /saved settings/.test(s.name)), JSON.stringify(res.skipped));
});

test("D108j: the copy is taken once; putting back works from another site's page without writing there", async () => {
  const b = new Browser();
  const start = b.snapshot();
  const keeper = keeperFor(b);
  assert.equal(await keeper.keep(), true);
  b.click("Layers");
  assert.equal(await keeper.keep(), true); // a second keep does not copy what changed
  b.navigate(`${OTHER}/x`);
  const other = b.snapshot(OTHER);
  assert.equal(await keeper.putBack(), true);
  assert.deepEqual(b.snapshot(), start);
  assert.deepEqual(b.snapshot(OTHER), other);
});

test("D108j: with no copy nothing is cleared, and exploring says the settings were not put back", async () => {
  const b = new Browser();
  const start = b.snapshot();
  const broken = { send: async (m: string, p?: Record<string, unknown>) => (m === "Runtime.evaluate" ? { exceptionDetails: {} } : b.send(m, p)) };
  const keeper = siteStateKeeper(() => broken, ORIGIN, { sleep: noSleep });
  assert.equal(await keeper.keep(), false);
  assert.equal(await keeper.putBack(), false);
  assert.deepEqual(b.snapshot(), start);
  assert.equal(b.reloads, 0);
  const res = await exploreObjectives({ seed: undefined, features: new FeatureList(ORIGIN), surface: { look: async () => b.view(), act: async () => ({ ok: true }), save: async (n) => n, savedState: keeper }, limitMs: 1000, now: Date.now, readyGapMs: 0 });
  assert.ok(res.skipped.some((s) => /saved settings/.test(s.name) && /could not/.test(s.why)));
});
