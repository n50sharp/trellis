// D108j (Kheira v1.0.7; CHANGELOG row D108): exploring puts back every saved setting it changed. The live explore session (start -> sweep ->
// finish -> verify, wire_learn.ts) over a fake app pane that saves panel and layer state as it is clicked, when it loads and again from memory
// when the page is left. The fake browser is the one of mission/src/learn/site_state.test.ts; the keeper's page scripts are really run (node:vm).
// No real app is named.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import type { SiteCookie } from "../../mission/src/learn/site_state.ts";
import { agentLearn, createLearnWiring, nodeExploreSession, type LearnPaneController } from "./wire_learn.ts";
import { RefStore, renderSnapshot, type SnapshotElementInput } from "../../pane/src/driver/snapshot.ts";

const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));
const APP = "http://map.example.test:8080";
const HOST = "map.example.test";
const OTHER = "http://other.example.test";
const LAYERS = ["Live Flights", "Rivers", "Weather"];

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

const cookie = (name: string, value: string, domain = HOST): SiteCookie => ({ name, value, domain, path: "/", secure: true, httpOnly: false, expires: -1 });

/** One browser tab on a map app that saves what the owner opens and switches on. */
class Browser {
  origin = APP;
  readonly stores = new Map<string, { local: FakeStorage; session: FakeStorage }>();
  cookies: SiteCookie[] = [cookie("seen", "owner"), cookie("theirs", "keep", "other.example.test"), cookie("wide", "keep", ".example.test")];
  panelOpen = false;
  layers = new Set<string>();
  private readonly scripts = new Map<string, string>();
  private seq = 0;
  private loads = 0;
  private old = false;
  constructor() {
    this.store(APP).local.setItem("panel", "closed");
    this.store(APP).local.setItem("layers", "Rivers");
    this.store(APP).session.setItem("tab", "map");
    this.store(OTHER).local.setItem("panel", "theirs");
    this.store(OTHER).session.setItem("tab", "theirs");
    this.read();
  }
  store(o: string): { local: FakeStorage; session: FakeStorage } {
    let s = this.stores.get(o);
    if (!s) this.stores.set(o, (s = { local: new FakeStorage(), session: new FakeStorage() }));
    return s;
  }
  /** What the app's site has saved. */
  saved(): { local: unknown[]; session: unknown[]; cookies: string[] } {
    const s = this.store(APP);
    return { local: [...s.local.m].sort(), session: [...s.session.m].sort(), cookies: this.cookies.filter((c) => c.domain === HOST).map((c) => `${c.name}=${c.value}`).sort() };
  }
  /** Everything that is not this site's to touch. */
  others(): unknown {
    const s = this.store(OTHER);
    return { local: [...s.local.m].sort(), session: [...s.session.m].sort(), cookies: this.cookies.filter((c) => c.domain !== HOST).map((c) => `${c.domain} ${c.name}=${c.value}`).sort() };
  }
  private read(): void {
    const s = this.store(APP).local;
    this.panelOpen = s.getItem("panel") === "open";
    this.layers = new Set((s.getItem("layers") ?? "").split(",").filter(Boolean));
  }
  /** The app writes its state from memory (on every click, and when the page is left). */
  private persist(): void {
    if (this.origin !== APP) return;
    const s = this.store(APP);
    s.local.setItem("panel", this.panelOpen ? "open" : "closed");
    s.local.setItem("layers", [...this.layers].join(","));
  }
  private run(expression: string): unknown {
    const s = this.store(this.origin);
    const window: Record<string, unknown> = this.old ? { __kheiraBeforeReload: true } : {};
    window["top"] = window;
    window["self"] = window;
    const value = vm.runInNewContext(expression, { location: { origin: this.origin }, localStorage: s.local, sessionStorage: s.session, window, document: { readyState: "complete" } });
    if (window["__kheiraBeforeReload"]) this.old = true;
    return value;
  }
  navigate(url: string): void {
    this.persist();
    this.origin = new URL(url).origin;
    this.old = false;
    for (const src of this.scripts.values()) this.run(src);
    this.read();
    // the app also writes while it loads: a copy taken after the first page load would hold this key, the starting one does not
    if (this.origin === APP) this.store(APP).local.setItem("lastLoad", String(++this.loads));
  }
  click(name: string): void {
    if (name === "Layers") this.panelOpen = !this.panelOpen;
    const m = /^(.*): (ON|OFF)$/.exec(name);
    if (m) this.layers.has(m[1]!) ? this.layers.delete(m[1]!) : this.layers.add(m[1]!);
    this.persist();
    const s = this.store(APP);
    s.local.setItem("lastClicked", name);
    s.session.setItem("tab", "layers");
    this.cookies = [...this.cookies.filter((c) => !(c.domain === HOST && (c.name === "seen" || c.name === "added"))), cookie("seen", name), cookie("added", "1")];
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
}

/** The scripts of site_state.ts; every other page script (seed, tools) gets a canned answer. */
const STATE_SCRIPT = /^location\.origin$|__kheiraBeforeReload|session: all\(sessionStorage\)|put\(sessionStorage,/;

function fakePane() {
  const browser = new Browser();
  const scope = { paneId: "p1", leaseId: "l1", frameId: "main", documentGeneration: 1 };
  const store = new RefStore();
  const nodes = (): SnapshotElementInput[] => {
    const names = ["Layers", ...(browser.panelOpen ? LAYERS.map((l) => `${l}: ${browser.layers.has(l) ? "ON" : "OFF"}`) : [])];
    return names.map((name, i): SnapshotElementInput => ({ backendDOMNodeId: name === "Layers" ? 1 : 9 + i, role: "button", name, box: { x: 10, y: 10 + i * 40, w: 160, h: 30 } }));
  };
  /** every act on the app, with what the site had saved just before it */
  const acts: Array<{ kind: string; before: ReturnType<Browser["saved"]> }> = [];
  let refs: ReadonlyArray<{ ref: string; name?: string }> = [];
  const facts = { url: `${APP}/`, scripts: [], inlineScripts: [], addressKeys: [], storageKeys: [], globals: [], routes: [] };
  const page = {
    send: async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
      if (method === "Runtime.evaluate") {
        const e = String(params?.["expression"] ?? "");
        if (e.includes("getEntriesByType")) return { result: { value: JSON.stringify(facts) } };
        if (!STATE_SCRIPT.test(e)) return { result: { value: { status: 404, text: "", headers: {} } } };
      }
      return browser.send(method, params);
    },
    on: (): (() => void) => () => undefined,
  };
  const actor = {
    driver: {
      snapshot: async () => {
        const ns = nodes();
        const minted = store.replace(scope, ns);
        if (!minted.ok) throw new Error("no refs");
        const view = renderSnapshot({ url: `${browser.origin}/map`, title: "Fake Map", viewport: { w: 1280, h: 720 }, nodes: ns, headings: [], text: "" }, minted.refs, scope);
        refs = view.refs;
        return view;
      },
    },
    act: async (req: unknown): Promise<{ ok: boolean; result?: string; summary: string }> => {
      const r = req as Record<string, unknown>;
      const kind = String(r["kind"]);
      if (kind === "navigate") {
        acts.push({ kind, before: browser.saved() });
        browser.navigate(String(r["url"]));
      }
      if (kind === "click") {
        const wanted = typeof r["text"] === "string" ? r["text"] : refs.find((x) => x.ref === r["ref"])?.name;
        const name = nodes().find((n) => n.name === wanted)?.name;
        if (!name) return { ok: false, result: "failed", summary: "not found" };
        acts.push({ kind, before: browser.saved() });
        browser.click(name);
      }
      return { ok: true, result: "ok", summary: "done" };
    },
  };
  const pane = { app: APP, actor, page };
  const ctl: LearnPaneController = {
    list: (agent) => (agent && agent !== "coder" ? [] : [{ pane_id: "p1", title: "Fake Map", app: APP, agent_id: "coder", source: "owner_open_app", in_canvas: "main" }]),
    get: (id) => (id === "p1" ? pane : undefined),
  };
  return { ctl, browser, actor, acts };
}

function setup() {
  delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "learn-d108j-"));
  const pane = fakePane();
  const approvals = createRunApprovals();
  const w = createLearnWiring({ controller: pane.ctl, downloadWaitMs: 5, stateDir, append: async () => {}, settleMs: 0, approvals, mode: () => "advisor", machine: () => "testbox", closePollMs: 20 })!;
  assert.ok(w);
  const port = nodeExploreSession()!;
  const start = async () => {
    const started = port.start({ pane_id: "p1", minutes: 15, agent: "coder" });
    for (let i = 0; i < 100 && approvals.pending().length < 1; i++) await tick();
    assert.ok(approvals.decide(approvals.pending()[0]!.id, "approve", "owner"));
    return started;
  };
  return { pane, w, port, start, approvals, stateDir };
}

/** The saved state without the key the app writes on each load (the pass loads the start view once more after it puts the state back). */
const noLoadMark = (s: ReturnType<Browser["saved"]>) => ({ ...s, local: s.local.filter((p) => (p as [string, string])[0] !== "lastLoad") });

test("D108j: start -> sweep -> finish -> verify leaves the saved state as the copy taken at the start, and every test run starts from it", async () => {
  const t = setup();
  const b = t.pane.browser;
  const copy = b.saved();
  const others = b.others();
  try {
    const st = await t.start();
    const sw = await t.port.sweep!(st.session_id, 15 * 60_000);
    assert.ok(sw.saved.length >= 2, `the pass saved skills: ${sw.message} ${JSON.stringify(sw.skipped)}`);
    assert.ok(t.pane.acts.some((a) => a.kind === "click" && JSON.stringify(a.before) !== JSON.stringify(copy)), "exploring changed what the site had saved");
    assert.ok(!sw.skipped.some((s) => /saved settings/.test(s.name)), JSON.stringify(sw.skipped));
    assert.deepEqual(noLoadMark(b.saved()), copy, "put back at the end of the pass");

    // something presses once more before the session ends: the end of the session puts it back
    b.click("Layers");
    assert.notDeepEqual(b.saved(), copy);
    await t.port.finish(st.session_id);
    assert.deepEqual(b.saved(), copy, "put back at the end of the session");

    // changed again before the test runs: the first run must not start from it
    b.click("Layers");
    assert.notDeepEqual(b.saved(), copy);
    const from = t.pane.acts.length;
    const runs = await t.port.verify!(st.session_id, 60_000);
    const ran = runs.filter((r) => r.status !== "untested");
    assert.ok(ran.length >= 2, JSON.stringify(runs));
    const during = t.pane.acts.slice(from);
    const starts = during.filter((a) => a.kind === "navigate");
    assert.equal(starts.length, ran.length, "each test run loads its start address once");
    for (const [i, a] of starts.entries()) assert.deepEqual(a.before, copy, `at the start of test run ${i + 1}`);
    assert.ok(during.filter((a) => a.kind === "click").length >= ran.length, "the test runs pressed things");
    assert.ok(!runs.some((r) => /could not put/.test(r.words)), JSON.stringify(runs));

    assert.deepEqual(b.saved(), copy, "put back after the last test run");
    assert.deepEqual(b.others(), others, "another site's storage and cookies are untouched");
    assert.equal(b.pendingScripts, 0, "nothing is left that would rewrite a later load");
  } finally {
    t.w.close();
  }
});

test("D108j: a session that ends with no sweep puts back what the agent's own presses changed", async () => {
  const t = setup();
  const b = t.pane.browser;
  const copy = b.saved();
  const others = b.others();
  try {
    const st = await t.start();
    const pressed = await (t.pane.actor.act as (r: unknown) => Promise<{ ok: boolean; summary: string }>)({ kind: "click", text: "Layers" });
    assert.equal(pressed.ok, true, pressed.summary);
    assert.notDeepEqual(b.saved(), copy);
    await t.port.finish(st.session_id);
    assert.deepEqual(b.saved(), copy);
    assert.deepEqual(b.others(), others);
    assert.equal(b.pendingScripts, 0);
  } finally {
    t.w.close();
  }
});

// ---- D110a (D108j review note): an explore session the agent starts itself takes the copy too ----
const wl = (h: Record<string, unknown>): string => `wl1:${JSON.stringify(h)}`;

/** The agent's own app_learn start with an explore hint: one approval card, then the session runs. */
async function agentStart(t: ReturnType<typeof setup>, approvals = t.approvals): Promise<Record<string, any>> {
  const started = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: wl({ explore: true }) }) as Promise<Record<string, any>>;
  for (let i = 0; i < 100 && approvals.pending().length < 1; i++) await tick();
  assert.ok(approvals.decide(approvals.pending()[0]!.id, "approve", "owner"));
  return started;
}

test("D110a: an explore session the agent starts itself (app_learn start, explore hint) takes the copy and puts it back at the end", async () => {
  const t = setup();
  const b = t.pane.browser;
  const copy = b.saved();
  const others = b.others();
  try {
    const st = await agentStart(t);
    assert.ok(st["watch"]?.["explore"], JSON.stringify(st).slice(0, 200));
    const pressed = await (t.pane.actor.act as (r: unknown) => Promise<{ ok: boolean; summary: string }>)({ kind: "click", text: "Layers" });
    assert.equal(pressed.ok, true, pressed.summary);
    assert.notDeepEqual(b.saved(), copy, "the agent's press changed what the site saved");
    await agentLearn({ action: "stop", agent_id: "coder", pane_id: "p1", app_name: wl({ explore: true }) });
    assert.deepEqual(b.saved(), copy, "put back at the end, though Kheira's chat did not start it");
    assert.deepEqual(b.others(), others);
    assert.equal(b.pendingScripts, 0);
  } finally {
    t.w.close();
  }
});

test("D110a: a copy that could not be taken at the start (the pane is not on the app yet) is tried again right before the first act", async () => {
  const t = setup();
  const b = t.pane.browser;
  b.navigate(`${OTHER}/`); // the pane has not loaded the app yet
  try {
    await agentStart(t);
    b.navigate(`${APP}/map`); // the app arrives; nothing is pressed yet
    const copy = b.saved();
    const pressed = await (t.pane.actor.act as (r: unknown) => Promise<{ ok: boolean; summary: string }>)({ kind: "click", text: "Layers" });
    assert.equal(pressed.ok, true, pressed.summary);
    assert.notDeepEqual(b.saved(), copy);
    // a later press never takes a new copy over what the first one changed
    await (t.pane.actor.act as (r: unknown) => Promise<unknown>)({ kind: "click", text: "Layers" });
    await agentLearn({ action: "stop", agent_id: "coder", pane_id: "p1", app_name: wl({ explore: true }) });
    assert.deepEqual(b.saved(), copy, "the second try took the copy before the first press, the first press was undone at the end");
    assert.equal(b.pendingScripts, 0);
  } finally {
    t.w.close();
  }
});

// ---- D110a: the live explore session keeps the app's explore-<app> skill and continues from it ----
test("D110a: a second explore session of the same app starts from the first one's journal: the method is in the start, nothing covered is pressed again, the review patches the skill", async () => {
  const t = setup();
  try {
    const st1 = await t.start();
    assert.equal(st1.method, undefined, "nothing to read on a first run");
    const sw1 = await t.port.sweep!(st1.session_id, 15 * 60_000);
    assert.ok(sw1.saved.length >= 2, sw1.message);
    await t.port.finish(st1.session_id);
    const tests1 = await t.port.verify!(st1.session_id, 60_000);
    const c1 = await t.port.review!(st1.session_id, tests1);
    assert.ok(c1, "the run was reviewed");
    assert.equal(c1!.firstTime, true);
    const skillDir = path.join(path.join(t.stateDir, "skills"), "explore-fake-map");
    const text = fs.readFileSync(path.join(skillDir, "SKILL.md"), "utf8");
    assert.match(text, /^ *explore_method: true$/m); // C3b: under metadata in the Agent Skills form (the default)
    assert.match(text, /## Ways to reach a feature, in this order/);
    const journal = JSON.parse(fs.readFileSync(path.join(skillDir, "references", "journal.json"), "utf8")) as { runs: number; items: Record<string, { last: string }> };
    assert.equal(journal.runs, 1);
    assert.ok(Object.values(journal.items).some((i) => i.last === "covered"));

    // run 2: the method is read at the start; what run 1 covered is left alone (no press)
    const st2 = await t.start();
    assert.match(st2.method ?? "", /Ways to reach a feature/);
    const from = t.pane.acts.length;
    const sw2 = await t.port.sweep!(st2.session_id, 15 * 60_000);
    const pressed2 = t.pane.acts.slice(from).filter((a) => a.kind === "click").length;
    assert.ok(sw2.alreadyCovered && sw2.alreadyCovered.length >= 1, "run 1's skills are left alone");
    assert.ok(sw2.saved.length < sw1.saved.length, `run 2 saved fewer new skills (${sw2.saved.length} < ${sw1.saved.length})`);
    assert.ok(pressed2 <= t.pane.acts.filter((a) => a.kind === "click").length - pressed2, "run 2 pressed no more than run 1");
    await t.port.finish(st2.session_id);
    const tests2 = await t.port.verify!(st2.session_id, 60_000);
    const c2 = await t.port.review!(st2.session_id, tests2);
    assert.equal(c2!.firstTime, false);
    assert.ok(c2!.alreadyKnown >= 1);
    assert.match(fs.readFileSync(path.join(skillDir, "SKILL.md"), "utf8"), /^ *version: 1\.0\.[1-9]/m, "the skill's version went up"); // C3b: metadata.version in the default form
    const usage = JSON.parse(fs.readFileSync(path.join(t.stateDir, "skills.usage.json"), "utf8")) as Record<string, { patches?: number; agent_created?: boolean }>;
    assert.ok((usage["explore-fake-map"] as { count?: number } | undefined)?.count, "reading the skill before exploring is counted as a use in the usage sidecar");
  } finally {
    t.w.close();
  }
});

// ---- a browser add-on tab: its saved state cannot be reached ----
test("D108j: for an add-on tab the first pass says the saved settings were not put back", async () => {
  const url = "https://mail.example/inbox";
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "learn-d108j-ext-"));
  const approvals = createRunApprovals();
  const browserExt = {
    isExtId: (id: string) => id.startsWith("x-"),
    list: () => [{ pane_id: "x-11", title: "Inbox", app: "Inbox", url, in_canvas: "none" }],
    setLearnHandler: () => {},
    startWatchMe: async () => {},
    stopWatchMe: async () => {},
    startNetCapture: async () => {},
    stopNetCapture: async () => ({ seen: 0, dropped: {}, calls: [] }),
    snapshot: async () => ({ text: ["Page: Inbox", `URL: ${url}`, "Viewport: 1280x800 CSS px (x and y clicks use these units)", "", "Interactive elements:", '[e1] button "Compose"'].join("\n"), url, title: "Inbox" }),
    act: async () => ({ ok: true, result: "ok", summary: "done" }),
  };
  const controller: LearnPaneController = { list: () => [], get: () => undefined };
  const w = createLearnWiring({ controller, browserExt: browserExt as never, stateDir, append: async () => {}, settleMs: 0, approvals, mode: () => "advisor", machine: () => "testbox" })!;
  assert.ok(w);
  const port = nodeExploreSession()!;
  try {
    const started = port.start({ pane_id: "x-11", minutes: 10, agent: "coder" });
    for (let i = 0; i < 100 && approvals.pending().length < 1; i++) await tick();
    assert.ok(approvals.decide(approvals.pending()[0]!.id, "approve", "owner"));
    const st = await started;
    const sw = await port.sweep!(st.session_id, 10 * 60_000);
    const told = sw.skipped.filter((s) => s.name === "your tab's saved settings");
    assert.equal(told.length, 1, JSON.stringify(sw.skipped));
    assert.match(told[0]!.why, /browser add-on I cannot read or write/);
    await port.finish(st.session_id);
  } finally {
    w.close();
  }
});
