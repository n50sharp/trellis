// SRC-2: skills made from an app's code folder. A FAKE app, pane, store and page (nothing here names a real app; no network).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { LearnOpsService, type LearnOpsPorts } from "../ops_review.ts";
import type { PageSession } from "../ops_verify.ts";
import { replaySkill } from "../replay.ts";
import { collectSeed, type SeedList, type SeedProbe } from "../seed.ts";
import { appKey, skillUid } from "../share_pack.ts";
import { buildSkillText, parseSkillText } from "../skillfile.ts";
import { runToolWay, toolClient, type ToolFetch } from "../tool_way.ts";
import type { ExecAction, ExecResult, LearnPanePort, LearnStep, LearnStorePort, LearnedApp, LearnedSkillData, PaneView, StoredSkill } from "../types.ts";
import { vocabFileStore } from "../vocab.ts";
import { extractFacts } from "./extract.ts";
import type { IntakeResult, SourceFacts } from "./facts.ts";
import { draftSourceSkills, leftOutLine, saveSourceSkills, type SourceDraft, type SourceMakeDeps, type SourceMakeInput, type SourceRow } from "./make.ts";

const ORIGIN = "https://weather.example.test";
const START = `${ORIGIN}/`;
const APP: LearnedApp = { name: "Weather desk", origin: ORIGIN, mcp_server: "weather" };
const MACHINE = "Test Rig 1";
const FORECAST_ABOUT = "Get the weather forecast for some days";

// ---- the app's source --------------------------------------------------------------------------------------------------------------

const FORECAST_SCHEMA = { type: "object", properties: { days: { type: "integer", example: "3" }, city: { type: "string", example: "ZZARG-oslo" } }, required: ["days", "city"] };
const NO_INPUT = { type: "object", properties: {} };

function toolsSource(forecastAbout: string): string {
  return `
    defineTool({ name: "get_forecast", description: "${forecastAbout}", kind: "query",
      inputSchema: { type: "object", properties: { days: { type: "integer", example: "3" }, city: { type: "string", example: "ZZARG-oslo" } }, required: ["days", "city"] } });
    defineTool({ name: "list_cities", description: "List the known cities", kind: "query", inputSchema: { type: "object", properties: {} } });
    defineTool({ name: "clear_cache", description: "Throw away the cached answers", kind: "action", inputSchema: { type: "object", properties: {} } });
    defineTool({ name: "get_radar", description: "Look at the radar", kind: "query", requires: ["RADAR_API_KEY"], inputSchema: { type: "object", properties: {} } });
    defineTool({ name: "get_empty", description: "Look at the empty shelf", kind: "query", inputSchema: { type: "object", properties: {} } });
    defineTool({ name: "get_satellite", description: "Look at the satellite", kind: "query", requires: ["SAT_API_KEY"] });
    defineTool({ name: "get_legacy", description: "An old look-up", kind: "query" });
  `;
}

const VIEW_SOURCE = `
  const lat = searchParams.get('lat') ?? '51.5';
  const lon = searchParams.get('lon') ?? '-0.1';
  const style = searchParams.get('style') ?? 'light';
  const focus = searchParams.get('focus');
  const URL_TO_STYLE = { light: "style-a", dark: "style-b" };
`;

const SERVER_SOURCE = `
  app.get('/api/flights', handler);
  app.get('/api/flights/:id', handler);
  app.get('/api/reset', handler);
  app.get('/api/auth/token', handler);
  app.get('/mcp', handler);
  fetch('/api/status');
  fetch('/api/flights');
`;

const LIVE_TOOLS = [
  { name: "get_forecast", description: FORECAST_ABOUT, inputSchema: FORECAST_SCHEMA, annotations: { readOnlyHint: true } },
  { name: "list_cities", description: "List the known cities", inputSchema: NO_INPUT },
  { name: "clear_cache", description: "Throw away the cached answers", inputSchema: NO_INPUT, annotations: { destructiveHint: true } },
  { name: "get_radar", description: "Look at the radar", inputSchema: NO_INPUT, annotations: { readOnlyHint: true } },
  { name: "get_empty", description: "Look at the empty shelf", inputSchema: NO_INPUT, annotations: { readOnlyHint: true } },
];

/** Extra tools for the SRC-5 tests: one needs an input nothing can guess, one fails with a secret-looking message. */
const EXTRA_SOURCE = `
  defineTool({ name: "get_station", description: "Look at one station", kind: "query", inputSchema: { type: "object", properties: { station_ref: { type: "string" } }, required: ["station_ref"] } });
  defineTool({ name: "get_boom", description: "A look-up that breaks", kind: "query", inputSchema: { type: "object", properties: {} } });
`;
const EXTRA_LIVE = [
  { name: "get_station", description: "Look at one station", inputSchema: { type: "object", properties: { station_ref: { type: "string" } }, required: ["station_ref"] }, annotations: { readOnlyHint: true } },
  { name: "get_boom", description: "A look-up that breaks", inputSchema: NO_INPUT, annotations: { readOnlyHint: true } },
];

function makeFacts(forecastAbout = FORECAST_ABOUT, liveTools: string[] | undefined = LIVE_TOOLS.map((t) => t.name), extra = false): SourceFacts {
  const files = [
    { relPath: "src/tools.ts", content: toolsSource(forecastAbout) + (extra ? EXTRA_SOURCE : "") },
    { relPath: "src/view.ts", content: VIEW_SOURCE },
    { relPath: "src/server.ts", content: SERVER_SOURCE },
  ].map((f) => ({ ...f, kind: "code" as const, bytes: Buffer.byteLength(f.content) }));
  const intake: IntakeResult = {
    ok: true,
    root: "/tmp/fake-repo",
    files,
    envKeys: ["RADAR_API_KEY", "SAT_API_KEY"],
    stats: { totalFiles: files.length, totalBytes: 100, skippedDeny: 0, skippedOther: 0, ms: 1 },
  };
  return extractFacts(intake, liveTools ? { liveTools } : {});
}

// ---- fakes -------------------------------------------------------------------------------------------------------------------------

interface Wire {
  fetch: ToolFetch;
  calls: Array<{ name: string; args: Record<string, unknown> }>;
  gets: string[];
}

function fakeApp(extra = false): Wire {
  const calls: Wire["calls"] = [];
  const gets: string[] = [];
  const answer = (id: unknown, result: unknown) => ({ status: 200, text: JSON.stringify({ jsonrpc: "2.0", id, result }) });
  const data = (id: unknown, v: unknown) => answer(id, { content: [{ type: "text", text: JSON.stringify(v) }] });
  const f: ToolFetch = async (url, init) => {
    const p = new URL(url, ORIGIN).pathname;
    if ((init?.method ?? "GET") === "GET") {
      gets.push(p);
      if (p === "/api/flights") return { status: 200, text: JSON.stringify({ data: { flights: [{ number: "ZZVAL-AB1", status: "on time" }] } }) };
      if (p === "/api/status") return { status: 200, text: JSON.stringify({ state: "ZZVAL-up", uptime: 5 }) };
      return { status: 404, text: "" };
    }
    if (p !== "/mcp") return { status: 404, text: "" };
    const b = JSON.parse(init?.body ?? "{}") as { id?: number; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } };
    if (b.method === "tools/list") return answer(b.id, { tools: extra ? [...LIVE_TOOLS, ...EXTRA_LIVE] : LIVE_TOOLS });
    if (b.method !== "tools/call") return answer(b.id, {});
    const name = b.params?.name ?? "?";
    calls.push({ name, args: b.params?.arguments ?? {} });
    if (name === "get_forecast") return data(b.id, [{ temperature: "ZZVAL-warm", day: "ZZVAL-monday" }]);
    if (name === "list_cities") return data(b.id, [{ city: "ZZVAL-Lisbon", country: "ZZVAL-PT" }]);
    if (name === "get_radar") return answer(b.id, { isError: true, content: [{ type: "text", text: "Missing API key: set RADAR_API_KEY" }] });
    if (name === "get_empty") return answer(b.id, { content: [] });
    if (name === "get_boom") return answer(b.id, { isError: true, content: [{ type: "text", text: "kaboom for ZZVAL-secret-token" }] });
    return data(b.id, { ok: true });
  };
  return { fetch: f, calls, gets };
}

class Pane implements LearnPanePort {
  url = START;
  navigated: string[] = [];
  readonly obeys: boolean;
  constructor(obeys = true) {
    this.obeys = obeys;
  }
  async view(): Promise<PaneView> {
    return { url: this.url, title: "", viewport: { w: 800, h: 600 }, refs: [] };
  }
  app() {
    return { name: APP.name, origin: ORIGIN };
  }
  async exec(_p: string, a: ExecAction): Promise<ExecResult> {
    if (a.kind === "navigate") {
      this.navigated.push(a.url);
      if (this.obeys) this.url = a.url;
    }
    return { ok: true };
  }
}

class Store implements LearnStorePort {
  skills = new Map<string, string>();
  files = new Map<string, string>();
  writes = 0;
  async create(id: string, text: string): Promise<void> {
    assert.equal(this.skills.has(id), false, `skill ${id} created twice`);
    this.writes++;
    this.skills.set(id, text);
  }
  async list(): Promise<StoredSkill[]> {
    return [...this.skills].map(([id, text]) => ({ id, text }));
  }
  async patch(id: string, oldText: string, newText: string): Promise<void> {
    const t = this.skills.get(id);
    assert.ok(t !== undefined, `no skill ${id}`);
    const i = t.indexOf(oldText);
    assert.ok(i >= 0 && t.indexOf(oldText, i + 1) < 0, `patch of ${id} is not one exact piece`);
    this.writes++;
    this.skills.set(id, t.slice(0, i) + newText + t.slice(i + oldText.length));
  }
  async archive(id: string): Promise<void> {
    this.writes++;
    this.skills.delete(id);
  }
  async writeFile(id: string, relPath: string, content: string): Promise<void> {
    this.writes++;
    this.files.set(`${id}/${relPath}`, content);
  }
  parsed() {
    return [...this.skills].map(([id, text]) => {
      const p = parseSkillText({ id, text });
      assert.ok(p, `skill ${id} does not parse`);
      return { id, text, data: p.data };
    });
  }
  named(name: string) {
    const s = this.parsed().find((x) => x.data.name === name);
    assert.ok(s, `no skill named ${name}: ${this.parsed().map((x) => x.data.name).join(", ")}`);
    return s;
  }
}

/** As in ops_review.test.ts: a page whose fetch() answers by address. */
function fakePage(seen: string[]): PageSession {
  return {
    send: async (_method, params = {}) => {
      const q = JSON.parse(/const q = (\{.*\});/.exec(String(params["expression"] ?? ""))![1]!) as { url: string };
      const p = new URL(q.url).pathname;
      seen.push(p);
      const body = p === "/api/flights" ? { data: { flights: [{ number: "AB1", status: "on time" }] } } : p === "/api/status" ? { state: "up", uptime: 5 } : undefined;
      return { result: { value: { ok: true, status: body ? 200 : 404, type: "application/json", url: q.url, redirected: false, truncated: false, text: body ? JSON.stringify(body) : "" } } };
    },
  };
}

async function world(o: { pane?: Pane | null; facts?: SourceFacts; store?: Store; extra?: boolean } = {}) {
  const wire = fakeApp(o.extra ?? false);
  const probe: SeedProbe = {
    origin: ORIGIN,
    facts: async () => ({ url: START, scripts: [], inlineScripts: [], addressKeys: [], storageKeys: [], globals: [], routes: [] }),
    fetch: wire.fetch,
  };
  const seed: SeedList = await collectSeed(probe);
  const proposed: Array<{ name: string; files: Array<{ path: string; content: string }> }> = [];
  const pageSeen: string[] = [];
  const ports: LearnOpsPorts = {
    page: () => fakePage(pageSeen),
    propose: async (c) => {
      proposed.push({ name: c.name, files: c.files });
      return { ok: true, message: "It goes through the usual change check first.", proposal_id: "pr-1", via: "change_proposal" };
    },
    audit: () => {},
  };
  let reviews = 0;
  const ops = new LearnOpsService({ ports, sleep: async () => {}, newId: () => `rv${++reviews}`, now: () => 1_700_000_100_000 });
  const store = o.store ?? new Store();
  const pane = o.pane === undefined ? new Pane() : o.pane;
  const vocab = vocabFileStore(fs.mkdtempSync(path.join(os.tmpdir(), "src-make-")));
  const client = toolClient(ORIGIN, wire.fetch);
  const progress: string[] = [];
  const input: SourceMakeInput = { app: APP, startUrl: START, facts: o.facts ?? makeFacts(FORECAST_ABOUT, LIVE_TOOLS.map((t) => t.name).concat(o.extra ? EXTRA_LIVE.map((t) => t.name) : []), o.extra ?? false), seed, machine: MACHINE };
  const deps: SourceMakeDeps = {
    store,
    paneId: "p1",
    sessionId: "src-1",
    client,
    ...(pane ? { panes: pane } : {}),
    vocab,
    ops,
    now: () => 1_700_000_100_000,
    sleep: async () => {},
    settleMs: 0,
    checkWaitMs: 0,
    directWaitMs: 0,
    progress: (line) => void progress.push(line),
  };
  return { wire, seed, proposed, pageSeen, store, pane, vocab, client, progress, input, deps };
}

const rowOf = (d: SourceDraft, title: string): SourceRow => {
  const r = d.rows.find((x) => x.title === title);
  assert.ok(r, `no row "${title}": ${d.rows.map((x) => x.title).join(", ")}`);
  return r;
};

async function run(o: Parameters<typeof world>[0] = {}) {
  const w = await world(o);
  const draft = await draftSourceSkills(w.input, w.deps);
  const saved = await saveSourceSkills(draft, w.deps);
  return { ...w, draft, saved };
}

const click: LearnStep = { kind: "click", target: { role: "button", name: "Cities", point: { x: 10, y: 10 }, vw: 800, vh: 600 } };

async function addSkill(store: Store, id: string, extra: Partial<LearnedSkillData> & { name: string }): Promise<void> {
  const data: LearnedSkillData = { v: 1, app: { name: APP.name, origin: ORIGIN }, start_url: START, steps: [click], goal: { text: extra.name, objective: extra.name }, ...extra };
  await store.create(id, buildSkillText(data, { id }));
}

// ---- tests -------------------------------------------------------------------------------------------------------------------------

test("fake app: read skills work, change skill untested and asking, address skill checked, merge without duplicates", async () => {
  const w = await world();
  const draft = await draftSourceSkills(w.input, w.deps);

  // a draft writes nothing
  assert.equal(w.store.writes, 0);
  assert.equal(w.proposed.length, 0);
  assert.equal(w.vocab.load(ORIGIN), undefined);
  assert.equal(new Set(draft.rows.map((r) => r.id)).size, draft.rows.length, "row ids are unique");

  for (const title of ["Get forecast", "List cities"]) {
    const r = rowOf(draft, title);
    assert.deepEqual([r.kind, r.outcome, r.words, r.keep, r.change], ["command", "works", "works", true, "new"], title);
    assert.equal(r.data.goal?.objective, title);
    assert.equal(r.data.goal?.check?.kind, "data");
    assert.equal(r.data.test?.status, "working");
    assert.equal(r.data.tool?.via, "mcp");
    assert.equal(r.data.tool?.endpoint, "/mcp");
    assert.equal(r.data.tool?.steps[0]?.kind, "read");
    assert.deepEqual(r.data.steps, []);
    assert.equal(r.data.made_by, "source");
    assert.equal(r.data.made_on, MACHINE);
    assert.match(r.data.uid ?? "", /^[0-9a-f]{32}$/);
    assert.equal(r.data.uid, skillUid(appKey(APP.name, APP.mcp_server), r.data));
  }
  const forecastCalls = w.wire.calls.filter((c) => c.name === "get_forecast");
  assert.equal(forecastCalls.length, 1, "a read command is tried once");
  assert.equal(forecastCalls[0]!.args["days"], 3, "the example is sent as the schema's integer");

  const change = rowOf(draft, "Clear cache");
  assert.deepEqual([change.outcome, change.keep], ["asks", true]);
  assert.equal(change.words, "changes something: it asks you before every run");
  assert.equal(change.data.test?.status, "untested");
  assert.equal(change.data.tool?.steps[0]?.kind, "change");
  assert.equal(w.wire.calls.some((c) => c.name === "clear_cache"), false, "a change command is never called");
  const before = w.wire.calls.length;
  const declined = await runToolWay(change.data.tool!, { client: w.client });
  assert.equal(declined.status, "declined");
  assert.equal(w.wire.calls.length, before, "without approval nothing is called");

  const radar = rowOf(draft, "Get radar");
  assert.deepEqual([radar.outcome, radar.keep], ["needs_key", true]);
  assert.equal(radar.data.test?.status, "untested");
  assert.match(radar.words, /^needs the app's radar key$/i);
  const satellite = rowOf(draft, "Get satellite");
  assert.deepEqual([satellite.outcome, satellite.keep], ["needs_key", true]);
  assert.equal(satellite.data.test?.status, "untested");
  const empty = rowOf(draft, "Get empty");
  assert.deepEqual([empty.outcome, empty.keep], ["failed", true]);
  assert.equal(empty.data.test?.status, "not_working");
  assert.match(empty.words, /^failed: \S/);
  const legacy = draft.skipped.find((s) => s.name === "get_legacy");
  assert.ok(legacy && legacy.why.length > 0, "a command that is not live and needs no key is skipped, with why");
  assert.equal(draft.rows.some((r) => r.title === "Get legacy"), false);

  // address settings
  const keys = draft.vocab.map((v) => v.key);
  for (const k of ["lat", "lon", "style", "focus"]) assert.ok(keys.includes(k), `vocab has ${k}`);
  assert.equal(keys.includes("URL_TO_STYLE"), false);
  assert.equal(keys.includes("hash"), false);
  const style = draft.vocab.find((v) => v.key === "style")!;
  assert.equal(style.in, "query");
  assert.deepEqual(Object.keys(style.values).filter((k) => k === "light" || k === "dark").sort(), ["dark", "light"]);
  const place = rowOf(draft, "Go to a place");
  assert.deepEqual([place.kind, place.outcome, place.keep], ["address", "works", true]);
  assert.ok(place.data.direct);
  const placeKeys = [place.data.direct.key, ...(place.data.direct.also ?? []).map((p) => p.key)];
  assert.ok(placeKeys.includes("lat") && placeKeys.includes("lon"));
  assert.equal(place.data.goal?.check?.kind, "address");
  const styleRow = rowOf(draft, "Change the style setting");
  assert.deepEqual([styleRow.kind, styleRow.outcome], ["address", "works"]);
  assert.equal(styleRow.data.direct?.key, "style");
  assert.equal(styleRow.data.direct?.value, "dark", "a value other than the default");
  assert.deepEqual(styleRow.data.goal?.check, { kind: "address", key: "style", value: "dark" });
  assert.equal(draft.rows.some((r) => /focus/i.test(r.title)), false, "a key with no known value is vocabulary only");
  assert.ok(w.pane!.navigated.length > 0, "address ways are tried in the pane");
  assert.equal(w.pane!.url, START, "the pane is put back");

  // GET routes
  assert.deepEqual([...w.wire.gets].filter((p) => p === "/api/flights" || p === "/api/status").sort(), ["/api/flights", "/api/status"]);
  assert.equal([...w.wire.gets, ...w.pageSeen].some((p) => /reset|token|auth|:id|%3Aid/i.test(p)), false);
  assert.ok(draft.review);
  assert.equal(draft.review.ops.length, 2);
  assert.ok(draft.review.ops.every((o) => o.verify.state === "works"), JSON.stringify(draft.review.ops.map((o) => o.verify)));

  assert.ok(w.progress.some((l) => /Found \d+ app commands?, \d+ address settings?, \d+ read routes?/.test(l)), w.progress.join("\n"));
  assert.ok(w.progress.some((l) => /Testing \d+ commands? on the running app/.test(l)), w.progress.join("\n"));

  // save
  const saved = await saveSourceSkills(draft, w.deps);
  const names = ["Change the style setting", "Clear cache", "Get empty", "Get forecast", "Get radar", "Get satellite", "Go to a place", "List cities"];
  assert.deepEqual(w.store.parsed().map((s) => s.data.name).sort(), names);
  assert.deepEqual([...saved.saved].sort(), [...w.store.skills.keys()].sort());
  assert.deepEqual([saved.updated, saved.unchanged], [[], []]);
  assert.equal(saved.ops, 2);
  assert.ok(saved.message.length > 0);
  assert.equal(w.proposed.length, 1);
  assert.equal(w.proposed[0]!.files.filter((f) => f.path.startsWith("ops/")).length, 2);
  const kept = w.vocab.load(ORIGIN);
  assert.ok(kept);
  for (const k of ["lat", "lon", "style"]) assert.ok(kept.keys.some((v) => v.key === k), `saved vocabulary has ${k}`);

  const forecast = w.store.named("Get forecast");
  const from = forecast.text.indexOf(`From the code: ${FORECAST_ABOUT}`);
  assert.ok(from >= 0 && from < forecast.text.indexOf("## Steps"), forecast.text);

  // evidence files hold names only
  for (const id of saved.saved) {
    const raw = w.store.files.get(`${id}/references/test-test-rig-1.json`);
    assert.ok(raw, `evidence for ${id}`);
    assert.equal(/ZZVAL|ZZARG/.test(raw), false, raw);
  }
  const evidence = JSON.parse(w.store.files.get(`${forecast.id}/references/test-test-rig-1.json`)!) as SourceRow["evidence"];
  assert.equal(evidence.machine, MACHINE);
  assert.equal(evidence.way, "tool");
  assert.equal(evidence.tool, "get_forecast");
  assert.equal(evidence.status, "working");
  assert.deepEqual([...evidence.args].sort(), ["city", "days"]);
  assert.deepEqual([...evidence.fields].sort(), ["day", "temperature"]);

  const replay = await replaySkill(w.pane!, "p1", { id: forecast.id, title: `${APP.name}: Get forecast`, data: forecast.data }, { as: "agent", settleMs: 0, sleep: async () => {}, tools: { client: w.client } });
  assert.equal(replay.status, "done", replay.message);
  assert.equal(w.wire.calls.some((c) => c.name === "clear_cache"), false);

  // a second run over the same folder: nothing new, nothing updated
  const texts = new Map(w.store.skills);
  const files = new Map(w.store.files);
  const writes = w.store.writes;
  const draft2 = await draftSourceSkills(w.input, w.deps);
  for (const r of draft2.rows.filter((x) => x.keep)) {
    assert.equal(r.change, "same", r.title);
    assert.ok(r.skill && texts.has(r.skill), r.title);
  }
  const again = await saveSourceSkills(draft2, w.deps);
  assert.deepEqual([again.saved, again.updated], [[], []]);
  assert.equal(again.unchanged.length, names.length);
  assert.equal(w.store.writes, writes, "nothing written");
  assert.deepEqual(w.store.skills, texts);
  assert.deepEqual(w.store.files, files);
});

test("a changed description updates the same skill and keeps the old version", async () => {
  const first = await run();
  const old = first.store.named("Get forecast");
  const count = first.store.skills.size;
  const next = await run({ store: first.store, facts: makeFacts("Get the forecast, now with wind") });
  const row = rowOf(next.draft, "Get forecast");
  assert.deepEqual([row.change, row.skill], ["update", old.id]);
  assert.deepEqual(next.saved.saved, []);
  assert.deepEqual(next.saved.updated, [old.id]);
  assert.equal(first.store.skills.size, count);
  const now = first.store.named("Get forecast");
  assert.equal(now.id, old.id);
  assert.equal(now.data.steps_version, (old.data.steps_version ?? 1) + 1);
  assert.match(now.text, /From the code: Get the forecast, now with wind/);
  assert.ok(first.store.files.has(`${old.id}/references/steps-v${old.data.steps_version ?? 1}.json`));
});

test("an explored skill gains the tool way and keeps its clicks and name; no second skill is made", async () => {
  const store = new Store();
  await addSkill(store, "app-weather-list-cities", { name: "List cities" });
  await addSkill(store, "app-weather-towns", { name: "Show me towns", goal: { text: "Show me towns", objective: "Show me towns" }, tool: { via: "mcp", endpoint: "/mcp", steps: [{ tool: "get_forecast", args: { days: 3, city: "x" }, kind: "read" }] } });
  await addSkill(store, "app-weather-dark", { name: "Dark mode", direct: { in: "query", key: "style", value: "dark" } });
  const r = await run({ store });

  const cities = r.store.named("List cities");
  assert.equal(cities.id, "app-weather-list-cities");
  assert.deepEqual(cities.data.steps, [click]);
  assert.equal(cities.data.tool?.steps[0]?.tool, "list_cities");
  assert.equal(rowOf(r.draft, "List cities").skill, cities.id);

  // matched by its one tool, and by the same direct keys
  assert.equal(r.draft.rows.find((x) => x.data.tool?.steps[0]?.tool === "get_forecast")?.skill, "app-weather-towns");
  assert.equal(r.draft.rows.find((x) => x.data.direct?.key === "style")?.skill, "app-weather-dark");
  const all = r.store.parsed();
  assert.equal(all.filter((s) => s.data.tool?.steps[0]?.tool === "get_forecast").length, 1);
  assert.equal(all.filter((s) => s.data.direct?.key === "style").length, 1);
  assert.ok(r.store.named("Show me towns"));
  // by id: the loader renames a skill saved without blanks ("[style] mode") on first read
  assert.deepEqual(r.store.parsed().find((x) => x.id === "app-weather-dark")?.data.steps, [click]);
});

test("a failed source test never replaces an existing skill", async () => {
  const store = new Store();
  await addSkill(store, "app-weather-empty", { name: "Get empty" });
  const text = store.skills.get("app-weather-empty");
  const r = await run({ store });
  const row = rowOf(r.draft, "Get empty");
  assert.deepEqual([row.outcome, row.change, row.keep, row.skill], ["failed", "same", true, "app-weather-empty"]);
  assert.equal(row.data.test?.status, "not_working");
  assert.deepEqual(r.saved.unchanged.includes("app-weather-empty"), true, "the failed row is reported as unchanged");
  assert.equal(r.saved.updated.includes("app-weather-empty"), false);
  assert.equal(store.skills.get("app-weather-empty"), text, "the existing skill is not touched");
});

test("the owner's choice: only the kept rows are saved, under the new name; no ops when none are chosen", async () => {
  const w = await world();
  const draft = await draftSourceSkills(w.input, w.deps);
  const row = rowOf(draft, "List cities");
  const saved = await saveSourceSkills(draft, w.deps, { keep: [row.id], names: { [row.id]: "Which towns are there" }, keepOps: [] });
  assert.equal(saved.saved.length, 1);
  assert.equal(saved.ops, 0);
  assert.equal(w.proposed.length, 0);
  assert.deepEqual(w.store.parsed().map((s) => s.data.name), ["Which towns are there"]);
});

test("a pane that ignores navigation fails the address rows; without a pane they are unchecked", async () => {
  const stuck = await world({ pane: new Pane(false) });
  const d1 = await draftSourceSkills(stuck.input, stuck.deps);
  for (const title of ["Go to a place", "Change the style setting"]) assert.deepEqual([rowOf(d1, title).outcome, rowOf(d1, title).keep], ["failed", false], title);

  const blind = await world({ pane: null });
  const d2 = await draftSourceSkills(blind.input, blind.deps);
  for (const title of ["Go to a place", "Change the style setting"]) assert.deepEqual([rowOf(d2, title).outcome, rowOf(d2, title).keep], ["unchecked", false], title);
});

test("with no seed and no client every app command is skipped with a plain why", async () => {
  const w = await world({ facts: makeFacts(FORECAST_ABOUT, undefined) });
  const { client: _client, ops: _ops, ...deps } = w.deps;
  const { seed: _seed, ...input } = w.input;
  const draft = await draftSourceSkills(input, deps);
  assert.deepEqual(draft.rows.filter((r) => r.kind === "command"), []);
  for (const t of w.input.facts.tools) assert.ok(draft.skipped.some((s) => s.name === t.name && s.why.length > 0), t.name);
  assert.deepEqual(w.wire.calls, []);
});

// ---- SRC-5: every declared command is saved or left out with a why ----------------------------------------------------------------

test("a command whose required input nothing can guess is saved untested, not skipped", async () => {
  const w = await world({ extra: true });
  const draft = await draftSourceSkills(w.input, w.deps);
  const row = rowOf(draft, "Get station");
  assert.deepEqual([row.outcome, row.keep], ["unchecked", true]);
  assert.equal(row.words, 'not tried: needs "station_ref" and I cannot guess a safe value');
  assert.equal(row.data.test?.status, "untested");
  assert.equal(draft.skipped.some((s) => s.name === "get_station"), false);
  assert.equal(w.wire.calls.some((c) => c.name === "get_station"), false, "it is never called with a made-up value");
  const saved = await saveSourceSkills(draft, w.deps);
  assert.equal(w.store.named("Get station").data.test?.status, "untested");
  assert.ok(saved.saved.includes(w.store.named("Get station").id));
});

test("a failing read is saved as not working with a plain reason, and no value reaches the saved text", async () => {
  const w = await world({ extra: true });
  const draft = await draftSourceSkills(w.input, w.deps);
  const row = rowOf(draft, "Get boom");
  assert.deepEqual([row.outcome, row.keep], ["failed", true]);
  assert.match(row.words, /^failed: \S/);
  assert.equal(row.data.test?.status, "not_working");
  await saveSourceSkills(draft, w.deps);
  const skill = w.store.named("Get boom");
  assert.equal(skill.data.test?.status, "not_working");
  const mine = [skill.text, ...[...w.store.files].filter(([k]) => k.startsWith(`${skill.id}/`)).map(([, v]) => v), row.words].join("\n");
  assert.equal(/ZZVAL|kaboom/.test(mine), false, mine);
});

test("a command that needs an app key is saved untested", async () => {
  const w = await world();
  const draft = await draftSourceSkills(w.input, w.deps);
  const saved = await saveSourceSkills(draft, w.deps);
  for (const t of ["Get radar", "Get satellite"]) {
    const r = rowOf(draft, t);
    assert.equal(r.outcome, "needs_key", t);
    assert.equal(w.store.named(t).data.test?.status, "untested", t);
    assert.ok(saved.saved.includes(w.store.named(t).id), t);
  }
  assert.equal(w.wire.calls.some((c) => c.name === "get_satellite"), false, "a command the app does not list is never called");
});

test("every declared command ends as a saved skill or in skipped with a why", async () => {
  const w = await world({ extra: true });
  const draft = await draftSourceSkills(w.input, w.deps);
  await saveSourceSkills(draft, w.deps);
  const tools = w.input.facts.tools;
  assert.ok(tools.length >= 9, `${tools.length} tools`);
  const rows = draft.rows.filter((r) => r.kind === "command");
  assert.ok(rows.length + draft.skipped.length >= tools.length, `${rows.length} + ${draft.skipped.length} < ${tools.length}`);
  for (const t of tools) {
    const row = rows.find((r) => r.data.tool?.steps[0]?.tool === t.name);
    const skip = draft.skipped.find((s) => s.name === t.name);
    assert.ok(row || skip, `${t.name} is in neither rows nor skipped`);
    if (row) assert.equal(row.keep, true, t.name);
    if (skip) assert.ok(skip.why.length > 0, t.name);
  }
  // the live-list case: everything the app lists is saved
  for (const l of [...LIVE_TOOLS, ...EXTRA_LIVE]) assert.ok(rows.some((r) => r.data.tool?.steps[0]?.tool === l.name), `${l.name} is saved`);
  assert.deepEqual(draft.skipped.map((s) => s.name), ["get_legacy"]);
});

test("leftOutLine names what was left out and why; the progress line is sent once, and not at all when nothing is left out", async () => {
  assert.equal(leftOutLine([]), "");
  assert.equal(leftOutLine([{ name: "a", why: "no" }]), "Left out 1 command, not saved: a (no).");
  assert.equal(leftOutLine([{ name: "a", why: "no" }, { name: "b", why: "x" }]), "Left out 2 commands, not saved: a (no); b (x).");
  const many = Array.from({ length: 15 }, (_, i) => ({ name: `c${i}`, why: "w" }));
  const line = leftOutLine(many);
  assert.match(line, /^Left out 15 commands, not saved: c0 \(w\); /);
  assert.ok(line.includes("c11 (w)") && !line.includes("c12"), line);
  assert.ok(line.endsWith(", and 3 more."), line);

  const w = await world();
  const draft = await draftSourceSkills(w.input, w.deps);
  const lines = w.progress.filter((l) => l.startsWith("Left out"));
  assert.deepEqual(lines, [leftOutLine(draft.skipped)]);
  assert.match(lines[0]!, /get_legacy/);
  assert.equal(/ZZVAL|ZZARG/.test(lines[0]!), false);

  // nothing left out: every declared tool is live
  const all = await world({ facts: makeFacts(FORECAST_ABOUT, LIVE_TOOLS.map((t) => t.name)) });
  const noLegacy = { ...all.input, facts: { ...all.input.facts, tools: all.input.facts.tools.filter((t) => t.name !== "get_legacy") } };
  const d2 = await draftSourceSkills(noLegacy, all.deps);
  assert.deepEqual(d2.skipped, []);
  assert.equal(all.progress.some((l) => l.startsWith("Left out")), false);
});

test("v1.0.12: source-made command declares required/used inputs from tool schema and formats object step text", async () => {
  const w = await world({
    facts: {
      ...makeFacts(FORECAST_ABOUT, []),
      tools: [
        {
          name: "aircraft_in_area",
          title: "Aircraft in area",
          declaredRead: true,
          inputSchema: {
            type: "object",
            required: ["area"],
            properties: {
              area: {
                type: "object",
                required: ["lat", "lon"],
                properties: {
                  lat: { type: "number", example: 37.5013 },
                  lon: { type: "number", example: -94.9984 },
                  radius_km: { type: "number", example: 1000.05 },
                },
              },
              military_only: { type: "boolean" },
            },
          },
        },
      ],
    },
  });
  const seed: SeedList = {
    app: { name: "God's Eye View", origin: ORIGIN },
    items: [
      {
        name: "Aircraft in area",
        kind: "read",
        evidence: [],
        tool: {
          via: "mcp",
          endpoint: "/mcp",
          name: "aircraft_in_area",
          params: [
            {
              name: "area",
              required: true,
              type: "object",
              parts: [
                { name: "lat", required: true, type: "number", example: 37.5013 },
                { name: "lon", required: true, type: "number", example: -94.9984 },
                { name: "radius_km", required: false, type: "number", example: 1000.05 },
              ],
            },
            { name: "military_only", required: false, type: "boolean" },
          ],
        },
      },
    ],
  };
  const draft = await draftSourceSkills(
    { ...w.input, seed },
    { ...w.deps, client: { origin: ORIGIN, call: async (_way, step) => ({ ok: true, data: [{ callsign: "UAL1", area: step.args["area"] }] }) } },
  );
  const row = draft.rows.find((r) => r.id === "command:aircraft_in_area")!;
  assert.ok(row);
  assert.equal(row.data.inputs?.length, 1);
  assert.equal(row.data.inputs?.[0]?.name, "area");
  assert.ok(row.data.inputs?.[0]?.example.includes("37.5013"));
  const text = buildSkillText(row.data);
  assert.match(text, /^description: "Read from the app's code:/m);
  assert.match(text, /^Inputs: area \(example:/m);
  assert.equal(text.includes("[object Object]"), false);
});
