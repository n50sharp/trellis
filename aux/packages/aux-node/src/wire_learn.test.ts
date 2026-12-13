// R72 wire_learn: the learn service on a real skills store (temp dir) and a fake pane controller.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, describe, it } from "node:test";
import { SkillStore, driversForApp, parseSkillText } from "@trellis/skills";
import http from "node:http";
import net from "node:net";
import { NEEDS_APPRENTICE_MESSAGE } from "../../mission/src/learn/apilearn.ts";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { runApprovalKind, runApprovalMessage, limitRunApprovals } from "../../mission/src/assist/approvals.ts";
import { startPaneSocket, type PaneRpcController } from "./panes.ts";
import { startServices } from "./wire_services.ts";
import { agentLearn, askOwner, createLearnWiring, learnPanePort, nodeLearnHttp, type LearnPaneController, nodeStepPort, toSkillRunResult, nodeLearnAbilities, setCapped, forgetClosedTitles, EXT_TITLES_CAP, ENDED_CAP, RAN_OUT_MESSAGE, apiLearnApprove, decodeLearnHint, nodeLearnSkillCard } from "./wire_learn.ts";
import { originOf, sameOrigin } from "./origin.ts";
import { PaneController } from "../../pane/src/index.ts";
import { RefStore, linkTarget, renderSnapshot, type SnapshotElementInput } from "../../pane/src/driver/snapshot.ts";
import { fakeCore } from "../../pane/src/controller/fake.ts";
import { type ActInterceptor } from "../../pane/src/controller/act.ts";
import { BrowserExtService } from "../../mission/src/browserext/service.ts";
import { looksLikeAddress } from "../../mission/src/learn/app_name.ts";
import type { WsConn } from "../../mission/src/browserext/ws.ts";
import vm from "node:vm";
import type { SiteCookie } from "../../mission/src/learn/site_state.ts";
import type { MissionLedgerEvent, MissionsCorePort } from "./missions.ts";
import { exploreClosing, createExploreChat, type ExplorePaneRow } from "../../mission/src/assist/explore_chat.ts";
import { extActWrapFor, type ExtActCall } from "./browser_ext.ts";
import { Registry } from "../../tools/src/registry.ts";
import { appLearnTools, type AppLearnHost } from "../../tools/src/app_learn.ts";
import { makeCtx, rmrf, tempDir, text } from "../../tools/src/testutil.ts";
import { fakeExt as testutilFakeExt, type FakeExtOptions } from "./testutil.ts";
import { createExplorePort } from "./learn_explore_port.ts";
import { createRepairHooks } from "./learn_repair.ts";
import { createStepLearning } from "./learn_step.ts";
import fsp from "node:fs/promises";
import { buildSkillText, deriveGoal, skillId, type LearnedSkillData, type LearnStep } from "../../mission/src/learn/index.ts";

/** A live add-on's own connection answers (BrowserExtService requires status and isPaired): the learn wiring asks them on its error paths. */
const addonConnected: Pick<BrowserExtService, "status" | "isPaired"> = { status: () => ({ connected: true, current_ext_version: "", tabs: [] }), isPaired: () => true };
/** testutil's add-on double, plus the connection answers every BrowserExtService has. */
const createFakeExt = (o?: FakeExtOptions) => {
  const f = testutilFakeExt(o);
  Object.assign(f.service, addonConnected);
  return f;
};

const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));

// ---- one add-on tab, also in the pane list ----
const URL0 = "https://mail.example/inbox";

const APP = "http://fake.test:8080";

interface Box { x: number; y: number; w: number; h: number }
interface El { ref: string; role: string; name: string; box: Box; sensitive?: boolean }

function fakeController(els: El[]) {
  const cdp: Array<{ method: string; params: Record<string, unknown> }> = [];
  const acts: unknown[] = [];
  let url = "http://maps.test:8080/world";
  const ctl: LearnPaneController = {
    list: () => [{ pane_id: "p1", title: "World map" }],
    get: (id) =>
      id !== "p1"
        ? undefined
        : {
            app: "http://maps.test:8080",
            actor: {
              driver: { snapshot: async () => ({ url, title: "World map", viewport: { w: 1280, h: 720 }, refs: els }) },
              act: async (req) => {
                acts.push(req);
                return { ok: true, result: "ok", summary: "done" };
              },
            },
            page: { send: async (method, params = {}) => void cdp.push({ method, params }) },
          },
  };
  return { ctl, cdp, acts, setUrl: (u: string) => void (url = u) };
}

const ELS: El[] = [
  { ref: "e1", role: "button", name: "Layers", box: { x: 20, y: 20, w: 80, h: 30 } },
  { ref: "e2", role: "textbox", name: "Search places", box: { x: 120, y: 20, w: 200, h: 30 } },
];

function setup() {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-"));
  const ledger: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const f = fakeController(ELS);
  const w = createLearnWiring({ controller: f.ctl, stateDir: state, append: async (e) => void ledger.push(...e), settleMs: 0 })!;
  return { state, ledger, f, w };
}

test("createLearnWiring is null without a pane controller or a state dir", () => {
  assert.equal(createLearnWiring({ controller: null, stateDir: "/x", append: async () => {} }), null);
  assert.equal(createLearnWiring({ controller: fakeController(ELS).ctl, stateDir: undefined, append: async () => {} }), null);
});

test("record -> the skills store holds an app driver skill for the origin (skill file with steps), the ledger saw it, and agents can list it", async () => {
  const { state, ledger, f, w } = setup();
  const s = await w.service.start({ name: "show cloud layer", pane_id: "p1" });
  await w.service.events(s.id, [{ type: "down", x: 50, y: 35, button: "left", clicks: 1 }]);
  await w.service.events(s.id, [{ type: "key_down", key: "x", code: "KeyX", text: "x" }, { type: "key_down", key: "Enter", code: "Enter" }]);
  void f;
  const out = await w.service.stop(s.id);
  assert.equal(out.skill?.title, "World map: show cloud layer");
  const file = path.join(state, "skills", "learned-world-map-show-cloud-layer", "SKILL.md");
  const text = fs.readFileSync(file, "utf8");
  // the real skills loader accepts it (name = directory = frontmatter name)
  const parsed = parseSkillText(text);
  assert.equal(parsed.name, "learned-world-map-show-cloud-layer");
  assert.equal(parsed.frontmatter["learned"], true);
  assert.equal(parsed.frontmatter["spoken_name"], "show cloud layer");
  assert.deepEqual(parsed.frontmatter["app_origins"], ["http://maps.test:8080"]);
  assert.ok(ledger.some((e) => e.kind === "skill_write" && e.payload["skill"] === "learned-world-map-show-cloud-layer" && e.payload["op"] === "create"));
  // E16-S07: an agent working in this app gets it as a driver skill
  const store = new SkillStore({ home: state, append: async () => {} });
  const drivers = driversForApp(await store.list(), "http://maps.test:8080");
  assert.deepEqual(drivers.map((d) => d.name), ["learned-world-map-show-cloud-layer"]);
  assert.equal(driversForApp(await store.list(), "http://other.test").length, 0);
});

test("list, rename (patches through the store), delete (archive) go through the real store; a hand-written skill is not listed", async () => {
  const { state, ledger, f, w } = setup();
  fs.mkdirSync(path.join(state, "skills", "plain"), { recursive: true });
  fs.writeFileSync(path.join(state, "skills", "plain", "SKILL.md"), "---\nname: plain\ndescription: x\n---\nbody\n");
  const s = await w.service.start({ name: "show cloud layer", pane_id: "p1" });
  await w.service.events(s.id, [{ type: "down", x: 50, y: 35, button: "left", clicks: 1 }]);
  await w.service.stop(s.id);
  assert.deepEqual((await w.service.list()).map((x) => x.title), ["World map: show cloud layer"]);
  const info = (await w.service.list())[0]!;
  assert.equal((await w.service.rename(info.id, "turn on clouds")).title, "World map: turn on clouds");
  assert.deepEqual((await w.service.list()).map((x) => x.name), ["turn on clouds"]);
  assert.equal(fs.readFileSync(path.join(state, "skills", info.id, "SKILL.md"), "utf8").includes("show cloud layer"), false);
  assert.ok(ledger.filter((e) => e.kind === "skill_write" && e.payload["op"] === "patch").length >= 3);
  await w.service.remove(info.id);
  assert.deepEqual(await w.service.list(), []);
  assert.ok(ledger.some((e) => e.payload["op"] === "archive"));
  assert.ok(fs.existsSync(path.join(state, "skills", "plain", "SKILL.md")));
  void f;
});

test("owner replay is the owner's own hand (CDP input at the found target); agent replay goes through the pane_act path with the ref", async () => {
  const { f, w } = setup();
  const s = await w.service.start({ name: "open layers", pane_id: "p1" });
  await w.service.events(s.id, [{ type: "down", x: 50, y: 35, button: "left", clicks: 1 }]);
  await w.service.events(s.id, [{ type: "key_down", key: "r", code: "KeyR", text: "r" }, { type: "key_down", key: "Enter", code: "Enter" }]);
  await w.service.stop(s.id);

  const owner = await w.service.replay("open layers", "p1", "owner");
  assert.equal(owner.status, "done", owner.message);
  assert.deepEqual(f.acts, [], "the owner's replay does not go through the agent path");
  const presses = f.cdp.filter((c) => c.method === "Input.dispatchMouseEvent" && c.params["type"] === "mousePressed");
  // the click on Layers, and the click that puts the cursor back in the field before the text goes in
  assert.deepEqual(presses.map((c) => [c.params["x"], c.params["y"]]), [[60, 35], [60, 35]]); // centre of the Layers box (20..100, 20..50)
  assert.ok(f.cdp.some((c) => c.method === "Input.insertText" && c.params["text"] === "r"));
  assert.ok(f.cdp.some((c) => c.method === "Input.dispatchKeyEvent" && c.params["key"] === "Enter"));

  const agent = await w.service.replay("open layers", "p1", "agent");
  assert.equal(agent.status, "done", agent.message);
  const click = f.acts[0] as { kind: string; ref?: string };
  assert.deepEqual([click.kind, click.ref], ["click", "e1"]);
});

test("an agent step the trust mode drafts is reported, not hidden", async () => {
  const { w } = setup();
  const s = await w.service.start({ name: "open layers", pane_id: "p1" });
  await w.service.events(s.id, [{ type: "down", x: 50, y: 35, button: "left", clicks: 1 }]);
  await w.service.stop(s.id);
  const port = learnPanePort({
    list: () => [{ pane_id: "p1", title: "World map" }],
    get: () => ({
      app: "http://maps.test:8080",
      actor: { driver: { snapshot: async () => ({ url: "u", title: "t", viewport: { w: 1, h: 1 }, refs: [] }) }, act: async () => ({ ok: false, result: "drafted", summary: "Apprentice mode drafted this step" }) },
      page: { send: async () => {} },
    }),
  });
  const r = await port.exec("p1", { kind: "click", x: 1, y: 1 }, "agent");
  assert.deepEqual(r, { ok: false, error: "Apprentice mode drafted this step", drafted: true });
});

// ---------------------------------------------------------------------------------------------------------------------
// R75-2 Learn API: the real NetCapture on a fake page that makes XHRs; a run approval decided on this machine; the raw
// capture on disk (7 days); the ledger events; refused outside Apprentice; Stop ends it.

type Handler = (p: Record<string, unknown>) => void;

/** A pane whose page is a scripted browser: Network.* commands answered, events emitted by the "page". */
function xhrPane() {
  const handlers = new Map<string, Set<Handler>>();
  const bodies = new Map<string, string>();
  const sent: string[] = [];
  let seq = 0;
  let open = true;
  const emit = (m: string, p: Record<string, unknown>): void => void handlers.get(m)?.forEach((h) => h(p));
  const page = {
    send: async (m: string, p: Record<string, unknown> = {}): Promise<unknown> => {
      sent.push(m);
      if (m === "Network.getResponseBody") return { body: bodies.get(String(p["requestId"])) ?? "", base64Encoded: false };
      return {};
    },
    on: (m: string, h: Handler): (() => void) => {
      if (!handlers.has(m)) handlers.set(m, new Set());
      handlers.get(m)!.add(h);
      return () => void handlers.get(m)?.delete(h);
    },
  };
  const request = (o: { type: string; url: string; mime?: string; body: string; headers?: Record<string, string> }): void => {
    const id = `r${++seq}`;
    bodies.set(id, o.body);
    emit("Network.requestWillBeSent", { requestId: id, type: o.type, request: { url: o.url, method: "GET", headers: o.headers ?? {} } });
    emit("Network.responseReceived", { requestId: id, response: { status: 200, mimeType: o.mime ?? "application/json", headers: {} } });
    emit("Network.loadingFinished", { requestId: id, encodedDataLength: o.body.length });
  };
  const ctl: LearnPaneController = {
    list: () => (open ? [{ pane_id: "p1", title: "World map" }] : []),
    get: (id) =>
      id !== "p1" || !open
        ? undefined
        : {
            app: "http://maps.test:8080",
            actor: {
              driver: { snapshot: async () => ({ url: "http://maps.test:8080/world", title: "World map", viewport: { w: 1280, h: 720 }, refs: ELS }) },
              act: async () => ({ ok: true, result: "ok", summary: "done" }),
            },
            page,
          },
  };
  return { ctl, request, sent, close: () => void (open = false), handlers };
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 40));

function apiSetup(o: { mode?: string | undefined; blob?: Array<{ bytes: Uint8Array; contentType: string }> } = {}) {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-api-"));
  const ledger: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const pane = xhrPane();
  const approvals = createRunApprovals();
  let stopHook: (() => void) | undefined;
  let mode: string | undefined = "mode" in o ? o.mode : "advisor";
  // the agent "coder" owns pane p1 (list(agent) answers only that agent's panes)
  const ctl: LearnPaneController = { ...pane.ctl, list: (agent) => (agent && agent !== "coder" ? [] : pane.ctl.list()) };
  const w = createLearnWiring({
    controller: ctl,
    stateDir: state,
    append: async (e) => void ledger.push(...e),
    settleMs: 0,
    ...(o.blob ? { blobPut: async (bytes: Uint8Array, contentType: string) => (o.blob!.push({ bytes, contentType }), "ab".repeat(32)) } : {}),
    approvals,
    mode: () => mode,
    machine: () => "effibit01",
    closePollMs: 20,
    onStop: (fn) => {
      stopHook = fn;
      return () => void (stopHook = undefined);
    },
  })!;
  return { state, ledger, pane, approvals, w, stop: () => stopHook?.(), setMode: (m: string) => void (mode = m) };
}

const decide = async (approvals: ReturnType<typeof createRunApprovals>, d: "approve" | "deny"): Promise<string> => {
  for (let i = 0; i < 50 && approvals.pending().length === 0; i++) await new Promise((r) => setTimeout(r, 5));
  const p = approvals.pending()[0]!;
  assert.ok(approvals.decide(p.id, d, "owner"));
  return p.what;
};

test("Learn API: refused outside Apprentice (no card, no capture); in Apprentice one card, 3 XHR captured, assets dropped, Stop ends it", async () => {
  const t = apiSetup({ mode: "operator" });
  await assert.rejects(t.w.api.start({ pane_id: "p1" }), (e: { code?: string; message?: string }) => e.code === "E_NEEDS_APPRENTICE" && /Apprentice mode/.test(e.message ?? ""));
  assert.equal(t.approvals.pending().length, 0);
  assert.ok(!t.pane.sent.includes("Network.enable"));

  t.setMode("advisor");
  const starting = t.w.api.start({ pane_id: "p1" });
  const what = await decide(t.approvals, "approve");
  assert.equal(what, "Record this app's data calls on World map, effibit01, for up to 15 minutes. Records the request addresses, their shape and sample answers, with secrets removed. Stop any time.");
  const s = await starting;
  assert.equal(s.state, "learning");
  assert.ok(t.pane.sent.includes("Network.enable"));

  const base = "http://maps.test:8080";
  t.pane.request({ type: "Script", url: `${base}/app.js`, mime: "application/javascript", body: "var a" });
  t.pane.request({ type: "Image", url: `${base}/tile.png`, mime: "image/png", body: "x" });
  t.pane.request({ type: "XHR", url: "https://www.google-analytics.com/collect", mime: "image/gif", body: "" });
  t.pane.request({ type: "XHR", url: `${base}/api/layers?kind=cloud`, headers: { Cookie: "sid=s3cret" }, body: JSON.stringify({ layers: [{ id: "cloud", on: true }] }) });
  t.pane.request({ type: "Fetch", url: `${base}/api/layers?kind=traffic`, body: JSON.stringify({ layers: [{ id: "traffic", on: false }] }) });
  t.pane.request({ type: "XHR", url: `${base}/api/places?q=oslo&access_token=abcd1234`, body: JSON.stringify({ places: [{ name: "Oslo", api_key: "sk_live_abcdefghijklmnop" }] }) });
  await settle();
  const st = t.w.api.status();
  assert.equal(st.learning, true);
  assert.equal(st.sessions[0]!.calls, 3);
  assert.equal(st.sessions[0]!.dropped["asset"], 2);
  assert.equal(st.sessions[0]!.dropped["analytics"], 1);

  const out = await t.w.api.stop();
  assert.equal(out.session.state, "stopped");
  assert.equal(out.session.calls, 3);
  assert.ok(t.pane.sent.includes("Network.disable"));
  assert.equal(t.w.api.status().learning, false);

  // the raw masked capture is on disk for 7 days, with no secret in it
  assert.match(out.capture!.ref, /^file:learn-api\/la-.*\.json$/);
  const file = path.join(t.state, "learn-api", path.basename(out.capture!.ref));
  const raw = fs.readFileSync(file, "utf8");
  const doc = JSON.parse(raw) as { calls: unknown[]; expires_at: string };
  assert.equal(doc.calls.length, 3);
  assert.ok(!raw.includes("s3cret") && !raw.includes("abcd1234") && !raw.includes("sk_live_abcdefghijklmnop"));
  assert.ok(Date.parse(doc.expires_at) - Date.now() > 6.9 * 24 * 3600 * 1000);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  // ledger events: counts and hashes, no bodies and no addresses
  assert.deepEqual(t.ledger.map((e) => e.kind), ["learn_api_started", "learn_api_capture", "learn_api_stopped"]);
  const text = JSON.stringify(t.ledger);
  assert.ok(!text.includes("oslo") && !text.includes("layers") && !text.includes("Oslo"));
  assert.equal(t.ledger[2]!.payload["calls"], 3);
  assert.ok(!fs.existsSync(path.join(t.state, "learn-api", "events.jsonl")), "the ledger is the record: no local events mirror");

  // after Stop nothing more is listened to
  t.pane.request({ type: "XHR", url: `${base}/api/late`, body: "{}" });
  await settle();
  assert.equal(t.w.api.status().learning, false);
  t.w.close();
});

test("Learn API: a denied card records nothing; the node Stop and a closed pane end a session; calls link to Watch-me steps", async () => {
  const d = apiSetup();
  const denied = d.w.api.start({ pane_id: "p1" });
  await decide(d.approvals, "deny");
  await assert.rejects(denied, (e: { code?: string }) => e.code === "E_DENIED");
  assert.ok(!d.pane.sent.includes("Network.enable"));
  assert.equal(d.ledger.length, 0);

  const t = apiSetup();
  // Watch me (R72) is recording on the same pane; its click is step 0
  const watch = await t.w.service.start({ name: "show cloud layer", pane_id: "p1" });
  await new Promise((r) => setTimeout(r, 5));
  const starting = t.w.api.start({ pane_id: "p1" });
  await decide(t.approvals, "approve");
  await starting;
  await new Promise((r) => setTimeout(r, 5));
  await t.w.service.events(watch.id, [{ type: "down", x: 50, y: 35, button: "left", clicks: 1 }]);
  await new Promise((r) => setTimeout(r, 5));
  t.pane.request({ type: "XHR", url: "http://maps.test:8080/api/layers", body: "{\"layers\":[]}" });
  await settle();
  t.stop(); // the node's / fleet's Stop
  await settle();
  assert.equal(t.w.api.status().learning, false);
  const stopped = t.ledger.find((e) => e.kind === "learn_api_stopped")!;
  assert.equal(stopped.payload["reason"], "node_stop");
  assert.equal(stopped.payload["linked"], 1);
  const file = fs.readdirSync(path.join(t.state, "learn-api")).find((n) => n.endsWith(".json"))!;
  const doc = JSON.parse(fs.readFileSync(path.join(t.state, "learn-api", file), "utf8")) as { calls: Array<{ step: { index: number; kind: string } | null }> };
  assert.equal(doc.calls[0]!.step?.kind, "click");
  assert.equal(doc.calls[0]!.step?.index, 0);
  await t.w.service.stop(watch.id, false);

  const c = apiSetup();
  const go = c.w.api.start({ pane_id: "p1" });
  await decide(c.approvals, "approve");
  await go;
  c.pane.close();
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(c.w.api.status().learning, false);
  assert.equal(c.ledger.find((e) => e.kind === "learn_api_stopped")!.payload["reason"], "pane_closed");
  for (const x of [d, t, c]) x.w.close();
});

test("Learn API over HTTP: 403 with the plain answer outside Apprentice; start / status / stop in Apprentice", async () => {
  const t = apiSetup({ mode: "supervisor" });
  const server = http.createServer((req, res) => {
    void t.w.http.handle(req, res).then((handled) => {
      if (!handled) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const call = async (method: string, p: string, body?: unknown): Promise<{ status: number; json: any }> => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
    return { status: r.status, json: await r.json() };
  };
  try {
    const no = await call("POST", "/mission/api/learn/api/start", { pane_id: "p1" });
    assert.equal(no.status, 403);
    assert.equal(no.json.error.code, "E_NEEDS_APPRENTICE");
    assert.equal(no.json.error.message, NEEDS_APPRENTICE_MESSAGE);

    t.setMode("advisor");
    const pending = call("POST", "/mission/api/learn/api/start", { pane_id: "p1" });
    await decide(t.approvals, "approve");
    const ok = await pending;
    assert.equal(ok.status, 200);
    assert.equal(ok.json.session.state, "learning");
    assert.equal((await call("GET", "/mission/api/learn/api/status")).json.learning, true);
    const done = await call("POST", "/mission/api/learn/api/stop", {});
    assert.equal(done.status, 200);
    assert.equal(done.json.session.state, "stopped");
    assert.equal((await call("GET", "/mission/api/learn/api/status")).json.learning, false);
    assert.equal((await call("POST", "/mission/api/learn/api/stop", {})).status, 404);
  } finally {
    server.close();
    t.w.close();
  }
});

test("Learn API: the raw capture goes to the blob store (ref in the ledger), the card names this machine; a refusing blob store falls back to a file", async () => {
  const blob: Array<{ bytes: Uint8Array; contentType: string }> = [];
  const t = apiSetup({ blob });
  const go = t.w.api.start({ pane_id: "p1" });
  const what = await decide(t.approvals, "approve");
  assert.match(what, /on World map, effibit01, for up to 15 minutes/);
  await go;
  t.pane.request({ type: "XHR", url: "http://maps.test:8080/api/layers", headers: { Authorization: "Bearer s3cret-token" }, body: JSON.stringify({ layers: [] }) });
  await settle();
  const out = await t.w.api.stop();
  assert.equal(out.capture!.ref, `sha256:${"ab".repeat(32)}`);
  assert.equal(blob.length, 1);
  assert.equal(blob[0]!.contentType, "application/json");
  assert.ok(!Buffer.from(blob[0]!.bytes).toString("utf8").includes("s3cret-token"));
  assert.ok(!fs.existsSync(path.join(t.state, "learn-api")) || fs.readdirSync(path.join(t.state, "learn-api")).length === 0, "nothing written to disk when the blob store took it");
  assert.equal((t.ledger.find((e) => e.kind === "learn_api_stopped")!.payload as Record<string, unknown>)["capture_ref"], out.capture!.ref);
  t.w.close();

  const f = apiSetup();
  const failing = createLearnWiring({ controller: f.pane.ctl, stateDir: f.state, append: async () => {}, approvals: f.approvals, mode: () => "advisor", blobPut: async () => { throw new Error("too big"); }, settleMs: 0 })!;
  const run = failing.api.start({ pane_id: "p1" });
  await decide(f.approvals, "approve");
  await run;
  const res = await failing.api.stop();
  assert.match(res.capture!.ref, /^file:learn-api\//);
  failing.close();
  f.w.close();
});

test("Learn API for an agent (app_learn): refused outside Apprentice, its own panes only, start / status / stop, gone after close", async () => {
  const t = apiSetup({ mode: "operator" });
  await assert.rejects(agentLearn({ action: "start", agent_id: "coder", pane_id: "p1" }), (e: { code?: string; message?: string }) => e.code === "E_NEEDS_APPRENTICE" && /Apprentice mode/.test(e.message ?? ""));
  assert.equal(t.approvals.pending().length, 0);
  t.setMode("advisor");
  await assert.rejects(agentLearn({ action: "start", agent_id: "other", pane_id: "p1" }), (e: { code?: string }) => e.code === "E_NOT_FOUND");
  await assert.rejects(agentLearn({ action: "start", agent_id: "coder" }), (e: { code?: string }) => e.code === "E_BAD_REQUEST");
  assert.equal(t.approvals.pending().length, 0);

  const go = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1" });
  await decide(t.approvals, "approve");
  const s = (await go) as { state: string; pane_id: string };
  assert.equal(s.state, "learning");
  t.pane.request({ type: "XHR", url: "http://maps.test:8080/api/layers", body: "{\"layers\":[]}" });
  await settle();
  const st = (await agentLearn({ action: "status", agent_id: "coder", pane_id: "*" })) as { learning: boolean; sessions: Array<{ calls: number }> };
  assert.equal(st.learning, true);
  assert.equal(st.sessions[0]!.calls, 1);
  assert.equal(((await agentLearn({ action: "status", agent_id: "other" })) as { learning: boolean }).learning, false);
  await assert.rejects(agentLearn({ action: "stop", agent_id: "other" }), (e: { code?: string }) => e.code === "E_NOT_FOUND");
  const out = (await agentLearn({ action: "stop", agent_id: "coder", pane_id: "*" })) as { session: { state: string; calls: number } };
  assert.equal(out.session.state, "stopped");
  assert.equal(out.session.calls, 1);
  t.w.close();
  await assert.rejects(agentLearn({ action: "status", agent_id: "coder" }), (e: { code?: string }) => e.code === "E_UNAVAILABLE");
});

/** One newline-JSON-RPC call on the pane socket (what the core's pane.act proxy sends). */
function paneRpc(sock: string, method: string, params: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(sock);
    let buf = "";
    c.setEncoding("utf8");
    c.on("data", (d: string) => {
      buf += d;
      if (buf.includes("\n")) {
        c.end();
        resolve(JSON.parse(buf));
      }
    });
    c.on("error", reject);
    c.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })}\n`);
  });
}

test("Learn API on the pane socket: pane.act {kind:'app_learn'} reaches the learn service, not the pane actor; the refusal keeps its code", async () => {
  const t = apiSetup({ mode: "operator" });
  const acts: unknown[] = [];
  const sockDir = fs.mkdtempSync(path.join(os.tmpdir(), "learn-sock-"));
  const sock = path.join(sockDir, "pane.sock");
  const handle = await startPaneSocket({ act: async (...a: unknown[]) => void acts.push(a) } as unknown as PaneRpcController, sock);
  try {
    const no = await paneRpc(sock, "pane.act", { agent_id: "coder", pane_id: "p1", request: { kind: "app_learn", action: "start" } });
    assert.equal(no.error.data.code, "E_NEEDS_APPRENTICE");
    assert.match(no.error.data.message, /Apprentice mode/);
    const bad = await paneRpc(sock, "pane.act", { agent_id: "coder", pane_id: "p1", request: { kind: "app_learn", action: "dance" } });
    assert.equal(bad.error.data.code, "E_BAD_REQUEST");
    t.setMode("advisor");
    const pending = paneRpc(sock, "pane.act", { agent_id: "coder", pane_id: "p1", request: { kind: "app_learn", action: "start" } });
    await decide(t.approvals, "approve");
    assert.equal((await pending).result.state, "learning");
    const st = await paneRpc(sock, "pane.act", { agent_id: "coder", pane_id: "*", request: { kind: "app_learn", action: "status" } });
    assert.equal(st.result.learning, true);
    const stop = await paneRpc(sock, "pane.act", { agent_id: "coder", pane_id: "*", request: { kind: "app_learn", action: "stop" } });
    assert.equal(stop.result.session.state, "stopped");
    assert.deepEqual(acts, [], "the pane actor never saw an app_learn request");
  } finally {
    await handle.close();
    t.w.close();
  }
});

test("startServices binds the Learn API: capture in the core blob store, ledger events, machine name on the card, the node's Stop ends the session", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "learn-svc-"));
  const pane = xhrPane();
  const { runApprovals } = await import("../../mission/src/trust/run_approvals.ts");
  runApprovals.setMissionMode("m-learn", "advisor"); // the node's own run approvals carry the mode (R73)
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const ledger: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  let stopped = false;
  const core = {
    ledgerAppend: async (e: Array<{ kind: string; payload: Record<string, unknown> }>) => void ledger.push(...e),
    invoke: async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params });
      if (method === "stop.status") return { local: stopped, fleet: false };
      if (method === "blob.put") return { sha256: "cd".repeat(32), size: 1 };
      throw new Error(`unexpected ${method}`);
    },
  };
  const { createAuxTurns } = await import("./wire_turns.ts");
  const services = await startServices({
    core: core as never,
    stateDir: path.join(dir, "state"),
    paneController: pane.ctl as never,
    machine: () => "effibit01",
    stopPollMs: 20,
    connectTurns: () => createAuxTurns({ call: async () => ({}), onNotification: () => {} } as never),
  });
  try {
    const go = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1" });
    const what = await decide(runApprovals, "approve");
    assert.match(what, /on World map, effibit01, for up to 15 minutes/);
    assert.equal(((await go) as { state: string }).state, "learning");
    pane.request({ type: "XHR", url: "http://maps.test:8080/api/layers", body: "{\"layers\":[]}" });
    await settle();
    stopped = true; // the node's / fleet's Stop (core stop.status)
    for (let i = 0; i < 100 && ((await agentLearn({ action: "status", agent_id: "coder" })) as { learning: boolean }).learning; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(((await agentLearn({ action: "status", agent_id: "coder" })) as { learning: boolean }).learning, false);
    const stoppedEv = ledger.find((e) => e.kind === "learn_api_stopped")!;
    assert.equal(stoppedEv.payload["reason"], "node_stop");
    assert.equal(stoppedEv.payload["capture_ref"], `sha256:${"cd".repeat(32)}`);
    assert.deepEqual(ledger.map((e) => e.kind), ["learn_api_started", "learn_api_capture", "learn_api_stopped"]);
    assert.ok(calls.some((c) => c.method === "blob.put" && c.params["encoding"] === "base64" && c.params["content_type"] === "application/json"));
    assert.ok(!fs.existsSync(path.join(dir, "state", "learn-api")), "the blob store took the capture: no file");
  } finally {
    await services.close();
  }
  await assert.rejects(agentLearn({ action: "status", agent_id: "coder" }), (e: { code?: string }) => e.code === "E_UNAVAILABLE");
});

test("D41: the owner's replay is ledgered as pane_action per step (human actor, skill and step, never the typed text); the agent's is not (the actor ledgers it)", async () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-"));
  const f = fakeController(ELS);
  const owned: Array<Record<string, unknown>> = [];
  const base = f.ctl.get("p1")!;
  const ctl: LearnPaneController = {
    list: f.ctl.list,
    get: (id) => (id === "p1" ? { ...base, actor: { ...base.actor, recordOwnerStep: async (r) => void owned.push(r as never) } } : undefined),
  };
  const w = createLearnWiring({ controller: ctl, stateDir: state, append: async () => {}, settleMs: 0, login: () => "heng" })!;
  const s = await w.service.start({ name: "open layers", pane_id: "p1" });
  await w.service.events(s.id, [{ type: "down", x: 50, y: 35, button: "left", clicks: 1 }]);
  await w.service.events(s.id, [{ type: "key_down", key: "r", code: "KeyR", text: "r" }, { type: "key_down", key: "Enter", code: "Enter" }]);
  await w.service.stop(s.id);

  const r = await w.service.replay("open layers", "p1", "owner");
  assert.equal(r.status, "done", r.message);
  assert.equal(owned.length, 3, "click, type, Enter");
  assert.deepEqual(owned.map((x) => x.kind), ["click", "type", "key"]);
  assert.ok(owned.every((x) => x.actor === "human:heng" && x.ok === true));
  assert.match(String(owned[0]!.summary), /^Replayed World map: open layers \(step 1 of 3\): click Layers/);
  assert.deepEqual(owned[0]!.point, { x: 60, y: 35 });
  assert.equal(owned[1]!.chars, 1);
  assert.equal(JSON.stringify(owned).includes('"r"'), false, "the typed text is never in the ledger record");
  assert.deepEqual(owned[2]!.extra, { via: "learned_skill", skill: "learned-world-map-open-layers", skill_step: 3, skill_steps: 3 });

  owned.length = 0;
  await w.service.replay("open layers", "p1", "agent");
  assert.equal(owned.length, 0, "an agent's steps are ledgered by the pane actor itself");
});

test("D41: a step that did not run is ledgered as failed", async () => {
  const f = fakeController(ELS);
  const owned: Array<Record<string, unknown>> = [];
  const base = f.ctl.get("p1")!;
  const port = learnPanePort({
    list: f.ctl.list,
    get: () => ({ ...base, page: { send: async () => { throw new Error("target closed"); } }, actor: { ...base.actor, recordOwnerStep: async (r) => void owned.push(r as never) } }),
  });
  const res = await port.exec("p1", { kind: "click", x: 5, y: 6, text: "Layers" }, "owner", { skill: "learned-x", title: "World map: x", step: 0, steps: 1 });
  assert.equal(res.ok, false);
  assert.equal(owned[0]!.ok, false);
  assert.equal(owned[0]!.actor, "human:owner");
  assert.match(String(owned[0]!.summary), /did not run \(target closed\)/);
});

test("D41: run_skill reaches the learn service through the pane actor: an agent runs a learned skill by name in ONE act, every step through the actor's own step path", async () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-"));
  const core = fakeCore({ decision: "approve" });
  const real = new PaneController({ api: core.api } as never);
  const open = await real.open({ agentId: "agent-a", sessionId: "s-1", url: "https://shop.example/orders" });
  const paneId = open.pane.pane_id;
  const actor = real.get(paneId)!.actor;
  // a learned skill for the shop app, recorded by hand: click "View order"
  const w = createLearnWiring({
    controller: { list: () => [{ pane_id: paneId, title: "Shop" }], get: (id) => (id === paneId ? (real.get(id) as never) : undefined) },
    stateDir: state,
    append: async () => {},
    settleMs: 0,
  })!;
  assert.ok(nodeLearnHttp(), "the node's learn routes are available to the minion page");
  const view = await actor.driver.snapshot();
  const el = view.refs.find((r) => r.name === "View order")!;
  const c = el.point ?? { x: el.box!.x + el.box!.w / 2, y: el.box!.y + el.box!.h / 2 };
  const s = await w.service.start({ name: "open order", pane_id: paneId });
  await w.service.events(s.id, [{ type: "down", x: c.x, y: c.y, button: "left", clicks: 1 }]);
  await w.service.stop(s.id);

  const before = core.sink.events.filter((e) => e.kind === "pane_action").length;
  const out = await real.act(paneId, "agent-a", { kind: "run_skill", name: "open order" } as never);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.kind, "run_skill");
  assert.equal(out.steps?.length, 1);
  assert.match(out.summary, /Ran 1 step of Shop: open order/);
  const actions = core.sink.events.filter((e) => e.kind === "pane_action").slice(before);
  assert.ok(actions.length >= 1 && actions.every((e) => e.payload["actor"] === "agent"), "the agent's pane_action ledger rows, with trust mode and approvals on the same path as pane_act");
  assert.ok(core.sink.log.includes("cdp:Input.dispatchMouseEvent:mousePressed"));

  const unknown = await real.act(paneId, "agent-a", { kind: "run_skill", name: "no such skill" } as never);
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error?.code, "E_NOT_FOUND");
});

test("R106: Watch/Learn on a browser_ext tab asks for ONE approval, not two, and approve/deny applies to both rec and api", async () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-r106-"));
  const approvals = createRunApprovals();
  type Handler = {
    status(paneId: string): Promise<Record<string, unknown>> | Record<string, unknown>;
    startApi(paneId: string, appName?: string): Promise<Record<string, unknown>>;
    stopApi(paneId: string): Promise<Record<string, unknown>>;
    startRec(paneId: string, name: string, appName?: string): Promise<Record<string, unknown>>;
    stopRec(paneId: string, save?: boolean): Promise<Record<string, unknown>>;
    decideApproval(id: string, decision: "approve" | "deny"): boolean;
  };
  const ext = createFakeExt({
    tabs: [{ pane_id: "x-11", title: "Inbox", app: "Inbox", url: "https://mail.example/inbox" }],
  });

  const w = createLearnWiring({
    controller: null,
    browserExt: ext.service as never,
    stateDir: state,
    append: async () => {},
    settleMs: 0,
    approvals,
    mode: () => "advisor",
    machine: () => "ryzen",
  })!;
  assert.ok(w);
  const h = ext.handler<Handler>();
  assert.ok(h, "setLearnHandler was called");

  const waitForPending = async () => {
    for (let i = 0; i < 50 && approvals.pending().length === 0; i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    await new Promise((r) => setTimeout(r, 10));
  };

  try {
    // 1. Concurrent startRec + startApi -> exactly ONE pending approval -> approve starts both
    const recP = h.startRec("x-11", "Check inbox", "Inbox");
    const apiP = h.startApi("x-11", "Inbox");
    await waitForPending();

    const pending1 = approvals.pending();
    assert.equal(pending1.length, 1, "exactly one pending approval");
    const st1 = (await h.status("x-11")) as {
      rec: { recording: boolean };
      api: { learning: boolean };
      approvals: Array<{ id: string; what: string }>;
    };
    assert.equal(st1.approvals.length, 1, "status shows exactly one pending approval");
    const ap1 = pending1[0]!;
    assert.match(ap1.what, /Watch your steps and record this app's data calls on Inbox, ryzen, for up to 15 minutes/);
    assert.ok(ap1.task_id.startsWith("learn-rec:x-11:"), `expected task_id to start with learn-rec:x-11:, got ${ap1.task_id}`);
    assert.equal(runApprovalKind(ap1.task_id), "learn_api");
    assert.ok(runApprovalMessage(ap1).text.includes("15 minutes")); // R113k: the old text said it waits until you answer, with no limit

    assert.equal(h.decideApproval(ap1.id, "approve"), true);
    await Promise.all([recP, apiP]);

    const stActive = (await h.status("x-11")) as { rec: { recording: boolean }; api: { learning: boolean } };
    assert.equal(stActive.rec.recording, true);
    assert.equal(stActive.api.learning, true);

    await h.stopRec("x-11", false);
    await h.stopApi("x-11");
    const stStopped = (await h.status("x-11")) as { rec: { recording: boolean }; api: { learning: boolean } };
    assert.equal(stStopped.rec.recording, false);
    assert.equal(stStopped.api.learning, false);

    // 2. Later separate startApi asks for approval AGAIN
    const sepApiP = h.startApi("x-11", "Inbox");
    await waitForPending();
    const pendingSep = approvals.pending();
    assert.equal(pendingSep.length, 1);
    assert.match(pendingSep[0]!.what, /Record this app's data calls/);
    assert.equal(h.decideApproval(pendingSep[0]!.id, "approve"), true);
    await sepApiP;
    await h.stopApi("x-11");

    // 3. Concurrent startRec + startApi -> DENY -> rejects both with E_DENIED, neither runs
    const recDenyP = h.startRec("x-11", "Check inbox", "Inbox");
    const apiDenyP = h.startApi("x-11", "Inbox");
    await waitForPending();
    const pending2 = approvals.pending();
    assert.equal(pending2.length, 1);
    assert.equal(h.decideApproval(pending2[0]!.id, "deny"), true);

    await assert.rejects(recDenyP, (e: { code?: string; message?: string }) => e.code === "E_DENIED" && /did not approve/i.test(e.message ?? ""));
    await assert.rejects(apiDenyP, (e: { code?: string; message?: string }) => e.code === "E_DENIED" && /did not approve/i.test(e.message ?? ""));

    const stDenied = (await h.status("x-11")) as { rec: { recording: boolean }; api: { learning: boolean } };
    assert.equal(stDenied.rec.recording, false);
    assert.equal(stDenied.api.learning, false);

    // 4. Later separate startApi still asks for approval again
    const sepApiAfterDenyP = h.startApi("x-11", "Inbox");
    await waitForPending();
    const pendingAfterDeny = approvals.pending();
    assert.equal(pendingAfterDeny.length, 1);
    assert.match(pendingAfterDeny[0]!.what, /Record this app's data calls/);
    assert.equal(h.decideApproval(pendingAfterDeny[0]!.id, "deny"), true);
    await assert.rejects(sepApiAfterDenyP, (e: { code?: string }) => e.code === "E_DENIED");
  } finally {
    w.close();
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// R108 (Kheira v1.0.1) explore-an-app: the agent starts a full Watch/Learn (steps + data calls, ONE approval) on its own pane,
// its own clicks and typing are recorded as steps, the exploring guard holds, skills are saved by name, the time limit saves.

const hint = (h: Record<string, unknown>): string => `wl1:${JSON.stringify(h)}`;

/**
 * An app pane the agent drives: a menu, a search box, a Delete button, a password box, links (to another site, to a PDF, to a
 * page that answers with a file) and one with no known address that leaves the site. The snapshot is the REAL pane driver
 * output shape (RefStore + renderSnapshot), so a link only has an address here when the driver gives it one.
 */
function exploringPane(o: { noDownloadBlock?: boolean } = {}) {
  const handlers = new Map<string, Set<Handler>>();
  const bodies = new Map<string, string>();
  const acts: unknown[] = [];
  const sent: Array<{ m: string; p: Record<string, unknown> }> = [];
  let seq = 0;
  let url = "http://shop.test:8080/orders";
  const scope = { paneId: "p1", leaseId: "l1", frameId: "main", documentGeneration: 1 };
  const store = new RefStore();
  const box = (x: number): { x: number; y: number; w: number; h: number } => ({ x, y: 10, w: 60, h: 30 });
  const nodes: SnapshotElementInput[] = [
    { backendDOMNodeId: 1, role: "menuitem", name: "Reports", box: box(10), point: { x: 40, y: 25 } },
    { backendDOMNodeId: 2, role: "searchbox", name: "Search orders", box: box(110) },
    { backendDOMNodeId: 3, role: "button", name: "Delete", box: box(330) },
    { backendDOMNodeId: 4, role: "textbox", name: "Password", inputType: "password", tagName: "input", box: box(410) },
    { backendDOMNodeId: 5, role: "link", name: "Docs", tagName: "a", href: linkTarget("https://other.example/docs", url), box: box(530) },
    { backendDOMNodeId: 6, role: "link", name: "Elsewhere", tagName: "a", box: box(610) },
    { backendDOMNodeId: 7, role: "link", name: "Monthly report (PDF)", tagName: "a", href: linkTarget("/files/report.pdf", url), box: box(690) },
    { backendDOMNodeId: 8, role: "link", name: "Quarterly numbers", tagName: "a", href: linkTarget("/reports/q3", url), box: box(770) },
  ];
  const refOf = (n: number): string => `e${n}`;
  let pressedName: string | undefined;
  const emit = (m: string, p: Record<string, unknown>): void => void handlers.get(m)?.forEach((h) => h(p));
  const page = {
    send: async (m: string, p: Record<string, unknown> = {}): Promise<unknown> => {
      sent.push({ m, p });
      if (o.noDownloadBlock && /setDownloadBehavior$/.test(m)) throw new Error("unsupported");
      return m === "Network.getResponseBody" ? { body: bodies.get(String(p["requestId"])) ?? "", base64Encoded: false } : {};
    },
    on: (m: string, h: Handler): (() => void) => {
      if (!handlers.has(m)) handlers.set(m, new Set());
      handlers.get(m)!.add(h);
      return () => void handlers.get(m)?.delete(h);
    },
  };
  const actor = {
    driver: {
      snapshot: async () => {
        // R115: a press has to show something new or exploring keeps no skill for it: the pressed feature shows "<name> details"
        const shown: SnapshotElementInput[] = pressedName ? [...nodes, { backendDOMNodeId: 90, role: "heading", name: `${pressedName} details`, box: box(850) }] : nodes;
        const minted = store.replace(scope, shown);
        if (!minted.ok) throw new Error("no refs");
        return renderSnapshot({ url, title: "Orders", viewport: { w: 1280, h: 720 }, nodes: shown, headings: [], text: "" }, minted.refs, scope);
      },
    },
    act: async (req: unknown): Promise<{ ok: boolean; result?: string; summary: string; error?: { code: string; message: string } }> => {
      acts.push(req);
      const rq = req as { kind?: string; ref?: string; text?: string };
      if (rq.kind === "navigate") pressedName = undefined;
      if (rq.kind === "click") pressedName = rq.text ?? (rq.ref ? nodes[Number(rq.ref.slice(1)) - 1]?.name : undefined);
      if ((req as { kind?: string }).kind === "navigate") url = (req as { url: string }).url.endsWith("/sso") ? "https://sso.example/login" : (req as { url: string }).url; // /sso redirects to another site
      if ((req as { ref?: string }).ref === refOf(6)) url = "https://elsewhere.example/home"; // a link with no known address that leaves the site
      if ((req as { ref?: string }).ref === refOf(8)) emit("Page.downloadWillBegin", { url: "http://shop.test:8080/reports/q3", suggestedFilename: "q3.csv" }); // answers with a file
      return { ok: true, result: "ok", summary: "done" };
    },
  };
  const pane = { app: "http://shop.test:8080", actor, page };
  const ctl: LearnPaneController = { list: (agent) => (agent && agent !== "coder" ? [] : [{ pane_id: "p1", title: "Shop", app: "http://shop.test:8080", agent_id: "coder", source: "owner_open_app", in_canvas: "main" }]), get: (id) => (id === "p1" ? pane : undefined) };
  const xhr = (u: string): void => {
    const id = `r${++seq}`;
    bodies.set(id, "{\"orders\":[]}");
    emit("Network.requestWillBeSent", { requestId: id, type: "XHR", request: { url: u, method: "GET", headers: {} } });
    emit("Network.responseReceived", { requestId: id, response: { status: 200, mimeType: "application/json", headers: {} } });
    emit("Network.loadingFinished", { requestId: id, encodedDataLength: 12 });
  };
  return { ctl, actor, original: actor.act, acts, sent, xhr, setUrl: (u: string) => void (url = u) };
}

function exploreSetup(o: { capMs?: number; noDownloadBlock?: boolean } = {}) {
  delete process.env["TRELLIS_SHARED_SKILLS_DIR"]; // an earlier test's startServices may have left it: this one reads its own state dir only
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-explore-"));
  const ledger: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const pane = exploringPane({ ...(o.noDownloadBlock ? { noDownloadBlock: true } : {}) });
  const approvals = createRunApprovals();
  const w = createLearnWiring({
    controller: pane.ctl,
    downloadWaitMs: 20,
    stateDir: state,
    append: async (e) => void ledger.push(...e),
    settleMs: 0,
    approvals,
    mode: () => "advisor",
    machine: () => "effibit01",
    closePollMs: 20,
    ...(o.capMs !== undefined ? { capMs: o.capMs } : {}),
  })!;
  return { state, ledger, pane, approvals, w };
}

test("R108: the agent starts a full Watch/Learn with ONE approval card, its own clicks and typing are recorded as steps, and stop saves a skill by name", async () => {
  const t = exploreSetup();
  const go = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({ explore: true, minutes: 5 }) });
  const what = await decide(t.approvals, "approve");
  assert.match(what, /Explore Shop on effibit01/);
  assert.match(what, /never saves, sends, buys or deletes/);
  assert.match(what, /up to 5 minutes/);
  const s = (await go) as { state: string; watch: { explore: boolean; ends_at: string } };
  assert.equal(s.state, "learning"); // the data-call side runs too
  assert.equal(s.watch.explore, true);
  assert.equal(t.approvals.pending().length, 0, "one card only");

  await t.pane.actor.act({ kind: "click", ref: "e1" });
  t.pane.xhr("http://shop.test:8080/api/reports");
  await t.pane.actor.act({ kind: "type", ref: "e2", text: "1042" });
  await settle();
  const st = (await agentLearn({ action: "status", agent_id: "coder", pane_id: "*" })) as { learning: boolean; sessions: Array<{ calls: number; watch?: { steps: number } }> };
  assert.equal(st.learning, true);
  assert.equal(st.sessions[0]!.calls, 1);
  assert.equal(st.sessions[0]!.watch?.steps, 3, "select (menu), click (search box), type");

  const out = (await agentLearn({ action: "stop", agent_id: "coder", pane_id: "*", app_name: hint({ skill: "Find an order by number" }) })) as { session: { state: string; calls: number }; watch: { saved: Array<{ title: string; steps: number }> } };
  assert.equal(out.session.state, "stopped");
  assert.equal(out.session.calls, 1);
  assert.equal(out.watch.saved.length, 1);
  assert.equal(out.watch.saved[0]!.title, "Shop: Find an order by number");
  assert.equal(out.watch.saved[0]!.steps, 3);
  // the same Learned skills list Watch/Learn shows, and the pane's own act is back to normal
  assert.deepEqual((await t.w.service.list()).map((x) => x.title), ["Shop: Find an order by number"]);
  assert.equal(t.pane.actor.act, t.pane.original);
  t.w.close();
});

test("R108 + D73: a denied card records nothing and the pane's actions are not watched; exploring works in every mode, plain Watch/Learn still needs Apprentice", async () => {
  const t = exploreSetup();
  const go = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({ explore: true }) });
  await decide(t.approvals, "deny");
  await assert.rejects(go, (e: { code?: string }) => e.code === "E_DENIED");
  assert.equal(t.pane.actor.act, t.pane.original);
  assert.equal((await agentLearn({ action: "status", agent_id: "coder" }) as { learning: boolean }).learning, false);
  t.w.close();
  const o = fs.mkdtempSync(path.join(os.tmpdir(), "learn-explore-"));
  const approvals = createRunApprovals();
  const w = createLearnWiring({ controller: exploringPane().ctl, stateDir: o, append: async () => {}, settleMs: 0, approvals, mode: () => "operator", machine: () => "effibit01" })!;
  // plain Watch/Learn (not exploring) keeps its Apprentice-only rule: no card
  await assert.rejects(agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({}) }), (e: { code?: string }) => e.code === "E_NEEDS_APPRENTICE");
  assert.equal(approvals.pending().length, 0);
  // D73: exploring is allowed in operator mode: the owner asked and approves, and the guard allows only looking around
  const go2 = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({ explore: true }) });
  assert.match(await decide(approvals, "approve"), /Explore Shop on effibit01/);
  assert.equal(((await go2) as { watch: { explore: boolean } }).watch.explore, true);
  await agentLearn({ action: "stop", agent_id: "coder", app_name: hint({ save: false }) });
  w.close();
});

test("N16b: an exploring session's hook on the pane goes with it: a refused step answers in the same words, and the pane's own act and snapshot are back after stop", async () => {
  const t = exploreSetup();
  const ownSnapshot = t.pane.actor.driver.snapshot;
  const go = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({ explore: true }) });
  await decide(t.approvals, "approve");
  await go;
  assert.notEqual(t.pane.actor.act, t.pane.original, "the session follows the pane's acts");
  const before = t.pane.acts.length;
  const del = await t.pane.actor.act({ kind: "click", ref: "e3" });
  assert.deepEqual(Object.keys(del).sort(), ["error", "ok", "result", "summary"]);
  assert.equal(del.result, "refused");
  assert.equal(del.error?.message, `${del.summary}. This is exploring: it only looks around the app.`);
  assert.equal(t.pane.acts.length, before, "a refused step never reaches the pane");
  // every look at the page while exploring joins the feature list; the look itself is the page's
  const look = await t.pane.actor.driver.snapshot();
  assert.match(String((look as { url?: string }).url), /shop\.test/);
  await agentLearn({ action: "stop", agent_id: "coder", pane_id: "*", app_name: hint({ save: false }) });
  assert.equal(t.pane.actor.act, t.pane.original, "the pane's own act is back");
  assert.equal(t.pane.actor.driver.snapshot, ownSnapshot, "the pane's own snapshot is back");
  t.w.close();
});

test("R108: while exploring, a Delete click, a password field and an off-site link are refused with a plain reason and never reach the page; a menu click and a search go through", async () => {
  const t = exploreSetup();
  const go = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({ explore: true }) });
  await decide(t.approvals, "approve");
  await go;
  const del = await t.pane.actor.act({ kind: "click", ref: "e3" });
  assert.equal(del.ok, false);
  assert.equal(del.error?.code, "E_EXPLORE_REFUSED");
  assert.match(del.summary, /Delete/);
  const pw = await t.pane.actor.act({ kind: "type", ref: "e4", text: "hunter2" });
  assert.equal(pw.ok, false);
  assert.match(pw.summary, /password/i);
  const off = await t.pane.actor.act({ kind: "click", ref: "e5" });
  assert.equal(off.ok, false);
  assert.match(off.summary, /site/);
  const nav = await t.pane.actor.act({ kind: "navigate", url: "https://evil.example/" });
  assert.equal(nav.ok, false);
  assert.deepEqual(t.pane.acts, [], "nothing refused reached the page");
  assert.equal((await t.pane.actor.act({ kind: "click", ref: "e1" })).ok, true);
  assert.equal((await t.pane.actor.act({ kind: "type", ref: "e2", text: "1042" })).ok, true);
  assert.equal(t.pane.acts.length, 2);
  // a refused step is not a recorded step
  const st = (await agentLearn({ action: "status", agent_id: "coder" })) as { sessions: Array<{ watch?: { steps: number; refused: number } }> };
  assert.equal(st.sessions[0]!.watch?.steps, 3);
  assert.equal(st.sessions[0]!.watch?.refused, 4);
  await agentLearn({ action: "stop", agent_id: "coder", app_name: hint({ skill: "Find an order" }) });
  t.w.close();
});

test("R108: a link that turns out to leave the site is undone (the pane goes back) and the step is not recorded", async () => {
  const t = exploreSetup();
  const go = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({ explore: true }) });
  await decide(t.approvals, "approve");
  await go;
  const r = await t.pane.actor.act({ kind: "click", ref: "e6" });
  assert.equal(r.ok, false);
  assert.match(r.summary, /site/);
  assert.deepEqual(t.pane.acts.at(-1), { kind: "navigate", url: "http://shop.test:8080/orders" });
  const st = (await agentLearn({ action: "status", agent_id: "coder" })) as { sessions: Array<{ watch?: { steps: number } }> };
  assert.equal(st.sessions[0]!.watch?.steps, 0);
  await agentLearn({ action: "stop", agent_id: "coder", app_name: hint({}) }).catch(() => {});
  t.w.close();
});

test("R108: a same-site link to a file is refused from the address the pane driver gives; the browser itself refuses a download the page only starts at click time, and that step is not recorded", async () => {
  const t = exploreSetup();
  const go = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({ explore: true }) });
  await decide(t.approvals, "approve");
  await go;
  // the browser stops downloads for the whole session
  assert.ok(t.pane.sent.some((x) => x.m === "Page.setDownloadBehavior" && x.p["behavior"] === "deny"));
  const pdf = await t.pane.actor.act({ kind: "click", ref: "e7" });
  assert.equal(pdf.ok, false);
  assert.match(pdf.summary, /download/i);
  assert.deepEqual(t.pane.acts, [], "the PDF link never reached the page");
  // a link whose address looks like a page but answers with a file: the browser blocks it and the agent is told, plainly
  const q3 = await t.pane.actor.act({ kind: "click", ref: "e8" });
  assert.equal(q3.ok, false);
  assert.equal(q3.error?.code, "E_EXPLORE_REFUSED");
  assert.match(q3.summary, /download/i);
  const st = (await agentLearn({ action: "status", agent_id: "coder" })) as { sessions: Array<{ watch?: { steps: number; refused: number } }> };
  assert.equal(st.sessions[0]!.watch?.steps, 0, "a blocked download is not a recorded step");
  assert.equal(st.sessions[0]!.watch?.refused, 2);
  // ending the session puts the browser's own download behavior back
  await agentLearn({ action: "stop", agent_id: "coder", app_name: hint({}) }).catch(() => {});
  assert.ok(t.pane.sent.some((x) => x.m === "Page.setDownloadBehavior" && x.p["behavior"] === "default"));
  t.w.close();
});

test("R108: the off-site undo also covers a navigate that ends on another site (a redirect): the pane goes back to the app page it came from", async () => {
  const t = exploreSetup();
  const go = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({ explore: true }) });
  await decide(t.approvals, "approve");
  await go;
  const r = await t.pane.actor.act({ kind: "navigate", url: "http://shop.test:8080/sso" }); // same site, so allowed; the app then redirects to a sign-in elsewhere
  assert.equal(r.ok, false);
  assert.match(r.summary, /site/);
  assert.deepEqual(t.pane.acts.at(-1), { kind: "navigate", url: "http://shop.test:8080/orders" });
  const st = (await agentLearn({ action: "status", agent_id: "coder" })) as { sessions: Array<{ watch?: { steps: number } }> };
  assert.equal(st.sessions[0]!.watch?.steps, 0);
  await agentLearn({ action: "stop", agent_id: "coder", app_name: hint({}) }).catch(() => {});
  t.w.close();
});

test("R108: when the browser cannot block downloads, exploring does not start (nothing is recorded, the pane's act is untouched)", async () => {
  const t = exploreSetup({ noDownloadBlock: true });
  const go = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({ explore: true }) });
  await decide(t.approvals, "approve");
  await assert.rejects(go, (e: { code?: string; message?: string }) => e.code === "E_UNAVAILABLE" && /download/i.test(e.message ?? ""));
  assert.equal(t.pane.actor.act, t.pane.original);
  assert.equal((await agentLearn({ action: "status", agent_id: "coder" }) as { learning: boolean }).learning, false);
  t.w.close();
});

test("R108: one session saves one skill per path (save keeps going), a taken name is refused before anything changes", async () => {
  const t = exploreSetup();
  const go = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({ explore: true }) });
  await decide(t.approvals, "approve");
  await go;
  await t.pane.actor.act({ kind: "click", ref: "e1" });
  const a = (await agentLearn({ action: "stop", agent_id: "coder", app_name: hint({ keep: true, skill: "Open the monthly report" }) })) as { watch: { saved: Array<{ name: string }>; running: boolean } };
  assert.equal(a.watch.running, true);
  assert.equal(a.watch.saved[0]!.name, "Open the monthly report");
  await assert.rejects(agentLearn({ action: "stop", agent_id: "coder", app_name: hint({ keep: true }) }), (e: { code?: string }) => e.code === "E_BAD_REQUEST");
  await t.pane.actor.act({ kind: "type", ref: "e2", text: "7" });
  await assert.rejects(agentLearn({ action: "stop", agent_id: "coder", app_name: hint({ skill: "Open the monthly report" }) }), (e: { code?: string }) => e.code === "E_CONFLICT");
  assert.equal((await agentLearn({ action: "status", agent_id: "coder" }) as { learning: boolean }).learning, true, "still running after the refused name");
  const out = (await agentLearn({ action: "stop", agent_id: "coder", app_name: hint({ skill: "Find an order by number" }) })) as { watch: { saved: Array<{ name: string }> } };
  assert.equal(out.watch.saved[0]!.name, "Find an order by number");
  assert.equal((await t.w.service.list()).length, 2);
  t.w.close();
});

test("R108: the time limit stops the session by itself and saves what it recorded; status then tells the agent what was saved", async () => {
  const t = exploreSetup({ capMs: 120 });
  const go = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({ explore: true, minutes: 15 }) });
  await decide(t.approvals, "approve");
  await go;
  await t.pane.actor.act({ kind: "click", ref: "e1" });
  // wait for the 120 ms limit to end the session (up to 5 s; a fixed 400 ms flaked on a busy box)
  type St = { learning: boolean; finished?: { reason: string; saved: Array<{ name: string }> } };
  let st = (await agentLearn({ action: "status", agent_id: "coder" })) as St;
  for (let i = 0; i < 100 && (st.learning || !st.finished); i++) {
    await new Promise((r) => setTimeout(r, 50));
    st = (await agentLearn({ action: "status", agent_id: "coder" })) as St;
  }
  assert.equal(st.learning, false);
  assert.equal(st.finished?.reason, "time_limit");
  assert.equal(st.finished?.saved.length, 1);
  assert.equal((await t.w.service.list()).length, 1);
  assert.equal(t.pane.actor.act, t.pane.original);
  t.w.close();
});

test("R108: a plain (not exploring) agent Watch/Learn records the agent's actions but does not hold it back from a Save button", async () => {
  const t = exploreSetup();
  const go = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({}) });
  const what = await decide(t.approvals, "approve");
  assert.match(what, /Watch your steps and record this app's data calls on Shop, effibit01/);
  await go;
  assert.equal((await t.pane.actor.act({ kind: "click", ref: "e3" })).ok, true);
  await agentLearn({ action: "stop", agent_id: "coder", app_name: hint({ skill: "Delete one" }) });
  t.w.close();
});

test("R108: the starter skill explore-an-app ships, loads, and tells the agent the whole way (pane_list, one approval, safe actions only, one skill per path, never passwords)", async () => {
  const { starterSkillsSource } = await import("./skills_home.ts");
  const { loadSkills } = await import("@trellis/skills");
  const src = starterSkillsSource();
  assert.ok(src);
  const all = await loadSkills(src!);
  assert.equal(all.invalid.length, 0);
  const s = all.skills.find((x) => x.name === "explore-an-app");
  assert.ok(s, "explore-an-app is a starter skill");
  const body = fs.readFileSync(path.join(src!, "explore-an-app", "SKILL.md"), "utf8");
  for (const word of ["pane_list", "app_learn", "explore", "one skill per", "Learned skills", "password", "sign"]) assert.match(body, new RegExp(word, "i"), word);
});

// D73 (Kheira v1.0.2): Kheira starts the exploring session herself (nodeExploreSession), in any mode, one approval, guard on from the
// first click; the agent saves with app_learn save; Kheira ends it and saves what is left as a skill named after the app.

import { nodeExploreSession } from "./wire_learn.ts";

test("D73: Kheira starts exploring in operator mode with ONE card; the guard is on before the first click; the agent's save and Kheira's last save both land in Learned skills", async () => {
  const t = exploreSetup();
  const s = nodeExploreSession()!;
  assert.ok(s);
  assert.deepEqual(s.panes().map((p) => [p.pane_id, p.owner_opened, p.in_canvas]), [["p1", true, true]]);
  const go = s.start({ pane_id: "p1", minutes: 5 });
  assert.match(await decide(t.approvals, "approve"), /Explore Shop on effibit01 by itself for up to 5 minutes/);
  const st = await go;
  assert.equal(st.pane_id, "p1");
  assert.equal(t.approvals.pending().length, 0, "one card only");
  assert.deepEqual(s.status(st.session_id), { active: true, steps: 0 });
  // the guard is already on: a Delete click is refused, a menu click goes through
  assert.equal((await t.pane.actor.act({ kind: "click", ref: "e3" })).error?.code, "E_EXPLORE_REFUSED");
  assert.equal((await t.pane.actor.act({ kind: "click", ref: "e1" })).ok, true);
  // the agent (which owns the pane) saves one path by name with app_learn save
  const kept = (await agentLearn({ action: "stop", agent_id: "coder", pane_id: "p1", app_name: hint({ keep: true, skill: "Open the reports" }) })) as { saved: { title: string } };
  assert.equal(kept.saved.title, "Shop: Open the reports");
  await t.pane.actor.act({ kind: "type", ref: "e2", text: "1042" });
  await settle();
  // Kheira ends it. v1.0.12 (card t_13f3b8df item 6): what was left has no goal, so it is NOT saved as a skill named after the app
  const end = await s.finish(st.session_id);
  assert.equal(end.refused, 1);
  assert.deepEqual(end.saved.map((x) => x.title).sort(), ["Shop: Open the reports"]);
  assert.deepEqual((await t.w.service.list()).map((x) => x.title).sort(), ["Shop: Open the reports"]);
  assert.deepEqual(s.status(st.session_id).active, false);
  assert.equal(t.pane.actor.act, t.pane.original);
  t.w.close();
  assert.equal(nodeExploreSession(), null);
});

test("D73: denied -> E_DENIED, nothing recorded, the pane's act is untouched; finish after the time limit still reports what the limit saved", async () => {
  // 1 s, not 150 ms: on a busy box the approval round trip alone took longer than 150 ms, so the limit ended before the click
  // and nothing was saved (flaked on Ryzen 5 Dec, saved [] instead of ["Shop: Shop"])
  const t = exploreSetup({ capMs: 1000 });
  const s = nodeExploreSession()!;
  const no = s.start({ pane_id: "p1", minutes: 5 });
  await decide(t.approvals, "deny");
  await assert.rejects(no, (e: { code?: string }) => e.code === "E_DENIED");
  assert.equal(t.pane.actor.act, t.pane.original);
  const go = s.start({ pane_id: "p1", minutes: 5 });
  await decide(t.approvals, "approve");
  const st = await go;
  await t.pane.actor.act({ kind: "click", ref: "e1" });
  // the 1 s limit ends and saves it by itself; wait for that (up to 8 s) instead of a fixed wait, which flaked on a busy box
  for (let i = 0; i < 160 && s.status(st.session_id).active; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(s.status(st.session_id).active, false);
  const end = await s.finish(st.session_id);
  // v1.0.12 (item 6): the limit ended it; the click left over has no goal, so no "Shop: Shop" skill is saved
  assert.deepEqual(end.saved.map((x) => x.title), []);
  assert.deepEqual((await t.w.service.list()).map((x) => x.title), []);
  t.w.close();
});

// D73: the minion's Agent Chat. The overlord's agent_turn arrives with "explore this app for 5 minutes": Kheira starts the exploring
// session on THIS machine first (one card, approved here), and only then the agent's turns run; the closing message names the Learned skills.
import { wireUiMinion } from "./wire_ui_minion.ts";
import type { FleetCorePort, FleetDelivery } from "./fleet.ts";

test("D73: minion chat 'explore this app': ONE card, session + guard are on BEFORE the first agent turn, no tool cap needed, Learned skill named in the reply; denied -> no turn", async () => {
  const t = exploreSetup({ capMs: 5_000 });
  const handlers: Array<(d: FleetDelivery) => void> = [];
  const sent: Array<{ kind: string; payload: any }> = [];
  const port = {
    call: async (method: string, params: any) => { if (method === "fleet.send") sent.push(params); return {}; },
    subscribe: (_k: string[], cb: (d: FleetDelivery) => void) => { handlers.push(cb); return () => {}; },
  } as unknown as FleetCorePort;
  const turns: Array<{ prompt: string; active: boolean; refused?: string }> = [];
  const un = wireUiMinion({
    port, agent: async () => "coder", onError: (e) => { throw e; },
    chatTurn: async (r) => {
      const sess = [...(await agentLearn({ action: "status", agent_id: "coder" }) as { sessions: Array<{ watch?: { id: string } }> }).sessions][0]?.watch?.id ?? "";
      const row = { prompt: r.prompt, active: nodeExploreSession()!.status(sess).active } as { prompt: string; active: boolean; refused?: string };
      if (turns.length === 0) {
        row.refused = (await t.pane.actor.act({ kind: "click", ref: "e3" })).error?.code; // a Delete button, refused by the guard from the very first action
        await t.pane.actor.act({ kind: "click", ref: "e1" });
      }
      turns.push(row);
      return "I looked at the menu.";
    },
  });
  const send = (id: string, prompt: string): void => { for (const h of handlers) h({ from: "overlord", envelope: { kind: "terminal.run", payload: { request_id: id, command: "agent_turn", approved_by: "human:owner", agent_turn: { prompt, session_id: `chat-${id}` } } } }); };

  send("d1", "explore this app for 5 minutes\n[canvas-pane: p1]");
  const card = await decide(t.approvals, "deny");
  assert.match(card, /Explore Shop on effibit01 by itself for up to \d+ minutes/);
  await settle();
  await settle();
  assert.equal(turns.length, 0, "denied: no agent turn at all");
  const denied = sent.find((s) => s.kind === "terminal.out" && s.payload.request_id === "d1");
  assert.match(denied.payload.agent_turn_result.text, /did not approve/i);

  send("d2", "explore this app for 5 minutes\n[canvas-pane: p1]");
  await decide(t.approvals, "approve");
  for (let i = 0; i < 60 && !sent.some((s) => s.payload?.request_id === "d2"); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(turns.length >= 1);
  assert.equal(turns[0]!.active, true, "the session was running when the agent's first turn began");
  assert.match(turns[0]!.prompt, /\[kheira-explore \S+ until=\d+\]/);
  assert.match(turns[0]!.prompt, /Do NOT call app_learn start/);
  assert.equal(turns[0]!.refused, "E_EXPLORE_REFUSED");
  assert.ok(turns.slice(1).every((r) => /Keep exploring, \d+ minutes? left/.test(r.prompt)), "follow-up turns keep the agent going");
  const out = sent.find((s) => s.payload?.request_id === "d2")!;
  assert.match(out.payload.agent_turn_result.text, /Learned skills/);
  // R110b: after the agent's turns Kheira sweeps the features it saw (one skill each): the Reports menu, the quarterly link, the link that stays on the site
  const titles = (await t.w.service.list()).map((x) => x.title).sort();
  assert.ok(!titles.includes("Shop: Shop"), `v1.0.12 item 6: no goal-less leftover named after the app: ${titles.join(" | ")}`);
  assert.ok(titles.includes("Shop: Use Reports") && titles.includes("Shop: Use Quarterly numbers"), titles.join(" | "));
  assert.ok(!titles.some((x) => /Delete/.test(x)), "the Delete button is never swept");
  assert.match(out.payload.agent_turn_result.text, /Shop: Use Reports/);
  await un();
  t.w.close();
});

// v1.0.12 (card t_f0c00ad9, stop x2): the overlord forwards a typed "stop" to the minion that explores for that chat. The minion's
// exploring session ends AND its agent turn is cancelled: startFleet gives wireUiMinion a chatCancel that calls agents.cancelTurn.
import { startFleet, type FleetHandle } from "./fleet.ts";

test("v1.0.12 stop: a forwarded 'stop' to a minion that explores cancels the minion's agent turn (startFleet wires chatCancel to agents.cancelTurn)", async () => {
  const t = exploreSetup();
  const subs: Array<(d: FleetDelivery) => void> = [];
  const sent: Array<{ kind: string; payload: any }> = [];
  const core = {
    hello: async () => ({ role: "minion" }),
    call: async (method: string, params: any) => {
      if (method === "fleet.status") return {};
      if (method === "fleet.send") { sent.push(params); return { msg_id: "m" }; }
      if (method === "ledger.read") return { events: [] };
      throw new Error(`unexpected ${method}`);
    },
    subscribe: (_k: string[], cb: (d: FleetDelivery) => void) => { subs.push(cb); return () => {}; },
    ledgerAppend: async (events: Array<{ kind: string }>) => events.map((_e, i) => ({ event_id: `ev-${i}`, seq: i + 1, hash: "h" })),
    reply: async () => {},
  } as unknown as FleetCorePort;
  const turns: string[] = [];
  const cancels: string[] = [];
  let release: (() => void) | undefined;
  const agents = {
    listAgents: async () => [{ agent: "coder" }],
    // the agent's exploring turn runs until it is cancelled
    runTurn: (req: { session_id: string }) => {
      turns.push(req.session_id);
      return new Promise((resolve) => { release = () => resolve({ stop_reason: "cancelled", text: "" }); });
    },
    cancelTurn: async (agent: string, session_id: string) => { cancels.push(`${agent} ${session_id}`); release?.(); },
  };
  const h = (await startFleet({ core: null, fleetCore: core, agents })) as FleetHandle;
  const send = (id: string, prompt: string): void => { for (const cb of subs) cb({ from: "overlord", envelope: { kind: "terminal.run", payload: { request_id: id, command: "agent_turn", approved_by: "human:owner", agent_turn: { prompt, session_id: "chat-sx" } } } } as never); };
  try {
    send("x1", "explore this app for 5 minutes\n[canvas-pane: p1]");
    await decide(t.approvals, "approve");
    for (let i = 0; i < 100 && !turns.includes("chat-sx"); i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(turns.includes("chat-sx"), `the exploring turn ran: ${JSON.stringify(turns)}`);
    assert.deepEqual(cancels, [], "nothing cancelled yet");
    send("x2", "stop");
    for (let i = 0; i < 100 && cancels.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(cancels, ["coder chat-sx"], "the forwarded stop cancelled the minion agent's turn for that chat");
  } finally {
    await h.close();
    t.w.close();
  }
});

// ---- merged from wire_learn_d104.test.ts ----------------------------------------------------------
// D104 (Kheira v1.0.4, B8/B5), real add-on wiring: the REAL BrowserExtService over a fake socket that answers like the add-on.
// A tab attached while its title was still its address ('127.0.0.1:47811/late-title') must give its skills the page's real title
// when it arrives later, and never a bare address or URL when it never does.
{
  const URL0 = "http://127.0.0.1:47811/late-title";

  const ADDRESS_TITLE = "127.0.0.1:47811/late-title";

  async function rig(pageTitle: { now: string }) {
    const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-d104-"));
    const ext = new BrowserExtService({ nodeId: "node-1" });
    const { ticket } = ext.issueTicket();
    const { session_token } = ext.pair(ticket);
    let onMsg: (text: string) => void = () => {};
    let closed = false;
    const reply = (m: Record<string, unknown>): void => {
      const base = { req_id: m["req_id"], tab_id: m["tab_id"], ok: true };
      setImmediate(() => {
        switch (m["type"]) {
          case "snapshot":
            return onMsg(JSON.stringify({ ...base, type: "snapshot_result", result: { text: `Page: ${pageTitle.now}\nURL: ${URL0}\nViewport: 1280x800 CSS px (x and y clicks use these units)\n\nInteractive elements:\n[e1] button "Save note"`, url: URL0, title: pageTitle.now } }));
          case "act":
            return onMsg(JSON.stringify({ ...base, type: "act_result", result: "ok" }));
          case "learn_rec_start":
            return onMsg(JSON.stringify({ ...base, type: "learn_rec_start_result" }));
          case "learn_rec_stop":
            return onMsg(JSON.stringify({ ...base, type: "learn_rec_stop_result" }));
        }
      });
    };
    const ws: WsConn = {
      send(text: string) {
        if (closed) return false;
        reply(JSON.parse(text) as Record<string, unknown>);
        return true;
      },
      close() {
        closed = true;
      },
      get closed() {
        return closed;
      },
      onMessage(fn) {
        onMsg = fn;
      },
      onClose() {},
    };
    ext.connect(session_token, ws);
    const fromAddOn = (m: Record<string, unknown>): void => onMsg(JSON.stringify(m));
    fromAddOn({ type: "hello", ext_version: "1.0.4", browser: "edge", caps: ["shot", "learn"] });
    fromAddOn({ type: "tab_attached", tab: { tab_id: 7, title: ADDRESS_TITLE, url: URL0 } });
    const paneId = ext.list()[0]!.pane_id;
    const approvals = createRunApprovals();
    const w = createLearnWiring({ controller: null, browserExt: ext, stateDir: state, append: async () => {}, settleMs: 0, approvals, mode: () => "advisor", machine: () => "effibit01" })!;
    const watch = async (skillName: string, afterStart?: () => void): Promise<{ skill?: { title: string; app: { name: string; origin: string }; name: string } }> => {
      const h = ext.learnHandler()!;
      const rec = h.startRec(paneId, skillName);
      for (let i = 0; i < 100 && approvals.pending().length < 1; i++) await tick();
      assert.ok(approvals.decide(approvals.pending()[0]!.id, "approve", "owner"));
      await rec;
      afterStart?.();
      fromAddOn({ type: "learn_rec_event", tab_id: 7, event: { type: "down", x: 40, y: 20, button: "left", clicks: 1, vw: 1280, vh: 800, url: URL0, target: { role: "button", name: "Save note" } } });
      await tick(20);
      return (await h.stopRec(paneId, true)) as never;
    };
    return { ext, w, paneId, fromAddOn, watch };
  }

  test("D104 (B8): the page title arrives after the tab was attached -> the app name and the saved skill follow the real title", async () => {
    const page = { now: ADDRESS_TITLE };
    const r = await rig(page);
    try {
      assert.equal(r.ext.list()[0]!.title, ADDRESS_TITLE, "attached while the title was still the address");
      const res = await r.watch("Save a note", () => {
        page.now = "Kheira Late Title Notes";
        r.fromAddOn({ type: "tab_attached", tab: { tab_id: 7, title: page.now, url: URL0 } });
      });
      assert.equal(r.ext.list()[0]!.title, "Kheira Late Title Notes");
      assert.equal(res.skill?.app.name, "Kheira Late Title Notes", JSON.stringify(res.skill));
      assert.match(res.skill?.title ?? "", /^Kheira Late Title Notes: /);
      assert.ok(!/127\.0\.0\.1/.test(res.skill?.title ?? ""), "no address in the skill's title");
    } finally {
      r.w.close();
    }
  });

  test("D104 (B8/B5): a title that never arrives -> the app is named in words (never an address or URL)", async () => {
    const page = { now: ADDRESS_TITLE };
    const r = await rig(page);
    try {
      const res = await r.watch("Save a note");
      const name = res.skill?.app.name ?? "";
      assert.equal(name, "Local app on port 47811", JSON.stringify(res.skill));
      assert.equal(looksLikeAddress(name), false);
      assert.ok(!/^https?:/i.test(name) && !/127\.0\.0\.1/.test(res.skill?.title ?? ""), res.skill?.title);
    } finally {
      r.w.close();
    }
  });
}

/** An approved-explore rig on a fake pane: the learn wiring in advisor mode, its explore port, and the owner's "approve". */
function sweepSetup<P extends { ctl: LearnPaneController }>(prefix: string, pane: P) {
  delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const approvals = createRunApprovals();
  const w = createLearnWiring({ controller: pane.ctl, downloadWaitMs: 5, stateDir, append: async () => {}, settleMs: 0, approvals, mode: () => "advisor", machine: () => "effibit01", closePollMs: 20 })!;
  assert.ok(w);
  const port = nodeExploreSession()!;
  const approve = async (): Promise<void> => {
    for (let i = 0; i < 100 && approvals.pending().length < 1; i++) await tick();
    assert.ok(approvals.decide(approvals.pending()[0]!.id, "approve", "owner"));
  };
  return { pane, w, port, approve, stateDir };
}

// ---- merged group: wire_learn_d108.test.ts, wire_learn_d108d.test.ts (they shared one rig) ----------
{
  const APP = "http://map.test:8080";

  /** A map page with a collapsible Layers panel of "<layer>: OFF" switches; a navigate (a fresh load) closes it. Controls draw after `lateLooks` looks. */
  function layersPane(layers: string[], o: { lateLooks: number; startOpen?: boolean; rowUrl?: string }) {
    const scope = { paneId: "p1", leaseId: "l1", frameId: "main", documentGeneration: 1 };
    const store = new RefStore();
    let looks = 0;
    let panelOpen = o.startOpen ?? false;
    const on = new Set<string>();
    const navigated: string[] = [];
    const trace: string[] = [];
    const nodes = (): SnapshotElementInput[] => {
      if (looks <= o.lateLooks) return [];
      const out: SnapshotElementInput[] = [{ backendDOMNodeId: 1, role: "button", name: "Layers", box: { x: 10, y: 10, w: 80, h: 30 } }];
      if (panelOpen) layers.forEach((l, i) => out.push({ backendDOMNodeId: 10 + i, role: "button", name: `${l}: ${on.has(l) ? "ON" : "OFF"}`, box: { x: 10, y: 50 + i * 40, w: 160, h: 30 } }));
      return out;
    };
    const facts = { url: `${APP}/`, scripts: [], inlineScripts: [], addressKeys: [], storageKeys: [], globals: [], routes: [] };
    const page = {
      send: async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
        if (method !== "Runtime.evaluate") return {};
        const e = String(params?.["expression"] ?? "");
        if (e.includes("getEntriesByType")) return { result: { value: JSON.stringify(facts) } };
        return { result: { value: { status: 404, text: "", headers: {} } } };
      },
      on: (): (() => void) => () => undefined,
    };
    const clicked: string[] = [];
    const actor = {
      driver: {
        snapshot: async () => {
          looks++;
          const ns = nodes();
          trace.push(`snap:${panelOpen ? "open" : "closed"}:${ns.length}`);
          const minted = store.replace(scope, ns);
          if (!minted.ok) throw new Error("no refs");
          return renderSnapshot({ url: `${APP}/map`, title: "Fake Map", viewport: { w: 1280, h: 720 }, nodes: ns, headings: [], text: "" }, minted.refs, scope);
        },
      },
      act: async (req: unknown): Promise<{ ok: boolean; result?: string; summary: string }> => {
        const r = req as Record<string, unknown>;
        if (r["kind"] === "navigate") {
          navigated.push(String(r["url"]));
          trace.push("nav");
          looks = 0;
          panelOpen = false;
          on.clear();
          return { ok: true, result: "ok", summary: "done" };
        }
        if (r["kind"] === "click") {
          // by ref (the agent) or by words (the pass): the controls as they are drawn now
          const ns = nodes();
          const hit = typeof r["text"] === "string" ? ns.find((n) => n.name === r["text"]) : undefined;
          const name = hit?.name ?? "";
          if (name === "") return { ok: false, result: "failed", summary: "not found" };
          clicked.push(name);
          if (name === "Layers") panelOpen = !panelOpen;
          const m = /^(.*): (ON|OFF)$/.exec(name);
          if (m) (on.has(m[1]!) ? on.delete(m[1]!) : on.add(m[1]!));
        }
        return { ok: true, result: "ok", summary: "done" };
      },
    };
    const pane = { app: APP, actor, page };
    const ctl: LearnPaneController = {
      list: (agent) => (agent && agent !== "coder" ? [] : [{ pane_id: "p1", title: "Fake Map", app: APP, ...(o.rowUrl ? { url: o.rowUrl } : {}), agent_id: "coder", source: "owner_open_app", in_canvas: "main" }]),
      get: (id) => (id === "p1" ? pane : undefined),
    };
    return { ctl, clicked, navigated, trace, isOpen: () => panelOpen };
  }

  // ---- merged from wire_learn_d108.test.ts ----------------------------------------------------------
  // D108 (Kheira v1.0.7): approved exploring always explores. A fake app pane (the REAL pane snapshot shape) that
  //   - draws its controls late after every fresh load,
  //   - keeps its "<Layer>: OFF" switches inside a collapsed panel (a fresh load closes it),
  //   - changes only the switch's own name when pressed ("Weather: OFF" -> "Weather: ON").
  // The agent calls stop in its very first turn (it "remembered" the app): Kheira's own pass still saves one skill per switch, each with the
  // panel path (the skill starts with opening the panel) and the state check.
  {
    const LAYERS = ["Live Flights", "Weather", "Aircraft Labels"];

    const fakePane = () => layersPane(LAYERS, { lateLooks: 3 });

    const setup = () => sweepSetup("learn-d108-", fakePane());

    test("D108: the agent stops at once; Kheira's pass still saves one skill per 'Layer: OFF' switch, from the panel path, with the state check", async () => {
      const t = setup();
      try {
        const started = t.port.start({ pane_id: "p1", minutes: 15, agent: "coder" });
        await t.approve();
        const st = await started;
        // the agent "remembers" the app and stops in its first turn, before it has pressed or even looked at anything
        const stopped = (await agentLearn({ action: "stop", agent_id: "coder", pane_id: "p1" })) as { stopped?: boolean };
        assert.equal(stopped.stopped, true);
        assert.equal(t.port.status(st.session_id).active, false, "the agent is done");
        // Kheira's own pass goes on regardless
        const out = await t.port.sweep!(st.session_id, 15 * 60_000);
        for (const l of LAYERS) assert.ok(out.saved.includes(`Turn ${l} on`), `${l}: ${out.message} ${JSON.stringify(out.skipped)}`);
        assert.ok(!out.skipped.some((s) => /could not find it again/.test(s.why)), JSON.stringify(out.skipped));
        const end = await t.port.finish(st.session_id);
        const all = await t.w.service.listWithData();
        for (const l of LAYERS) {
          const sk = all.find((x) => x.data.name === `Turn ${l} on`);
          assert.ok(sk, `${l} was saved: ${end.saved.map((x) => x.title).join(", ")}`);
          // the skill starts by opening the panel, then presses the switch
          assert.deepEqual(sk.data.steps.flatMap((s) => (s.kind === "click" ? [s.target.name] : [])), ["Layers", `${l}: OFF`]);
          // the state check: it ends on "<Layer>: ON"
          assert.equal(sk.data.goal?.end?.label, `${l}: ON`);
          assert.equal(sk.data.goal?.end?.state, "on");
        }
      } finally {
        t.w.close();
      }
    });
  }

  // ---- merged from wire_learn_d108d.test.ts ---------------------------------------------------------
  // D108d: an approved explore starts from the app's START VIEW (the address loaded fresh through the guarded act), and an add-on tab is listed
  // and approved once even when the pane list also holds a row for it.
  {
    const LAYERS = ["Live Flights", "Weather"];

    /** A map page left on an open Layers panel; a navigate closes it (a fresh load). */
    /** A map page left on an open Layers panel: the tab was left on the overlay. */

    const setup = (rowUrl?: string) => sweepSetup("learn-d108d-", layersPane(LAYERS, { lateLooks: 1, startOpen: true, ...(rowUrl ? { rowUrl } : {}) }));

    test("D108d: a tab left on an overlay: start loads the app's start address once (origin + '/'), the overlay is closed, the pass finds the controls from the start view", async () => {
      const t = setup();
      try {
        const started = t.port.start({ pane_id: "p1", minutes: 15, agent: "coder" });
        await t.approve();
        const st = await started;
        assert.deepEqual(t.pane.navigated, [`${APP}/`]);
        assert.equal(t.pane.isOpen(), false, "the overlay is closed after start");
        const out = await t.port.sweep!(st.session_id, 15 * 60_000);
        for (const l of LAYERS) assert.ok(out.saved.includes(`Turn ${l} on`), `${l}: ${out.message} ${JSON.stringify(out.skipped)}`);
        await t.port.finish(st.session_id);
        const all = await t.w.service.listWithData();
        for (const l of LAYERS) {
          const sk = all.find((x) => x.data.name === `Turn ${l} on`);
          assert.ok(sk, `${l} was saved`);
          // reached through the Layers button, not from the leftover overlay
          assert.deepEqual(sk.data.steps.flatMap((s) => (s.kind === "click" ? [s.target.name] : [])), ["Layers", `${l}: OFF`]);
        }
      } finally {
        t.w.close();
      }
    });

    test("D108d: the pane's own address (hash dropped) is the start address when it is on the app's site", async () => {
      const t = setup(`${APP}/map#overlay`);
      try {
        const started = t.port.start({ pane_id: "p1", minutes: 15, agent: "coder" });
        await t.approve();
        await started;
        assert.deepEqual(t.pane.navigated, [`${APP}/map`]);
        assert.equal(t.pane.isOpen(), false);
      } finally {
        t.w.close();
      }
    });

    test("D108d: an address on another site starts from the app's home", async () => {
      const t = setup("http://elsewhere.test/x#h");
      try {
        const started = t.port.start({ pane_id: "p1", minutes: 15, agent: "coder" });
        await t.approve();
        await started;
        assert.deepEqual(t.pane.navigated, [`${APP}/`]);
      } finally {
        t.w.close();
      }
    });

    function extSetup() {
      const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-d108d-ext-"));
      const approvals = createRunApprovals();
      const ext = createFakeExt({
        tabs: [{ pane_id: "x-11", title: "Inbox", app: "Inbox", url: URL0, in_canvas: "none" }],
        snapshot: async () => ({ text: ["Page: Inbox", `URL: ${URL0}`, "Viewport: 1280x800 CSS px (x and y clicks use these units)", "", "Interactive elements:", '[e1] button "Compose"'].join("\n"), url: URL0, title: "Inbox" }),
      });
      const acts = ext.acts;
      // the pane list ALSO returns the add-on tab
      const controller: LearnPaneController = {
        list: () => [{ pane_id: "x-11", title: "Inbox", app: "https://mail.example", url: URL0, agent_id: "coder", source: "owner_open_app", in_canvas: "none" }],
        get: () => undefined,
      };
      const w = createLearnWiring({ controller, browserExt: ext.service as never, stateDir: state, append: async () => {}, settleMs: 0, approvals, mode: () => "advisor", machine: () => "ryzen" })!;
      assert.ok(w);
      return { w, approvals, acts, port: nodeExploreSession()! };
    }

    test("D108d: an add-on tab also in the pane list is listed once (via_addon) and one explore needs exactly one approval", async () => {
      const t = extSetup();
      try {
        const rows = t.port.panes("coder").filter((r) => r.pane_id === "x-11");
        assert.equal(rows.length, 1, JSON.stringify(rows));
        assert.equal(rows[0]!.via_addon, true);
        assert.equal(t.port.panes().filter((r) => r.pane_id === "x-11").length, 1);
        const started = t.port.start({ pane_id: "x-11", minutes: 10, agent: "coder" });
        for (let i = 0; i < 100 && t.approvals.pending().length < 1; i++) await tick();
        assert.equal(t.approvals.pending().length, 1);
        await tick(30);
        assert.equal(t.approvals.pending().length, 1, "still one approval, not two");
        assert.ok(t.approvals.decide(t.approvals.pending()[0]!.id, "approve", "owner"));
        const st = await started;
        assert.equal(st.pane_id, "x-11");
        // the start view was loaded through the add-on's act
        const nav = t.acts.filter((a) => a["kind"] === "navigate");
        assert.equal(nav.length, 1);
        assert.equal(nav[0]!["url"], URL0);
      } finally {
        t.w.close();
      }
    });
  }
}

// ---- merged from wire_learn_d108j.test.ts ---------------------------------------------------------
// D108j (Kheira v1.0.7; CHANGELOG row D108): exploring puts back every saved setting it changed. The live explore session (start -> sweep ->
// finish -> verify, wire_learn.ts) over a fake app pane that saves panel and layer state as it is clicked, when it loads and again from memory
// when the page is left. The fake browser is the one of mission/src/learn/site_state.test.ts; the keeper's page scripts are really run (node:vm).
// No real app is named.
{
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
      ...addonConnected,
      isExtId: (id: string) => id.startsWith("x-"),
      list: () => [{ pane_id: "x-11", title: "Inbox", app: "Inbox", url, in_canvas: "none" }],
      setLearnHandler: () => {},
      startWatchMe: async () => {},
      stopWatchMe: async () => {},
      startNetCapture: async () => {},
      stopNetCapture: async () => ({ seen: 0, dropped: {}, calls: [] }),
      snapshot: async () => ({ text: ["Page: Inbox", `URL: ${url}`, "Viewport: 1280x800 CSS px (x and y clicks use these units)", "", "Interactive elements:", '[e1] button "Compose"'].join("\n"), url, title: "Inbox" }),
      act: async () => ({ ok: true, result: "ok", summary: "done" }),
    } satisfies Pick<BrowserExtService, "status" | "isPaired" | "isExtId" | "snapshot">;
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
}

// ---- merged from wire_learn_d109e.test.ts ---------------------------------------------------------
// card D109e: the live node's step port gives a stuck mission step the recommendation lines posted for its mission since the step
// began (StepPort.advice, mission/src/runner/steps.ts), read from this node's ledger: own events and minions' replicated ones.
// Pure reads: a fake ledger that honours from_seq and limit; any write or call throws.

type Ledger = Pick<MissionsCorePort, "ledgerRead" | "ledgerReadImported">;

const SINCE = Date.parse("2026-12-06T10:00:00.000Z");

const at = (offset_s: number): string => new Date(SINCE + offset_s * 1000).toISOString();

/** One event before it has a seq. */
type Line = { kind: string; ts: string; payload: Record<string, unknown> };

const rec = (offset_s: number, text: string, mission_id = "mis-1"): Line => ({
  kind: "mission_recommendation",
  ts: at(offset_s),
  payload: { rec_id: `rec-${text.slice(0, 20)}-${offset_s}`, mission_id, minion: "m1", text, source: "pane" },
});

function fakeLedger(own: Line[], imported?: Line[]): { port: Ledger; writes: string[] } {
  const writes: string[] = [];
  const events = (lines: Line[], isImported: boolean): MissionLedgerEvent[] =>
    lines.map((l, i) => ({ ...l, seq: i + 1, event_id: `${isImported ? "imp" : "own"}-${i + 1}`, ...(isImported ? { imported: 1, import_seq: i + 1, node_id: "n-2" } : {}) }));
  const mine = events(own, false);
  const theirs = imported ? events(imported, true) : undefined;
  const refuse = (what: string) => async (): Promise<never> => {
    writes.push(what);
    throw new Error(`advice must only read, it called ${what}`);
  };
  const port = {
    ledgerRead: async (from_seq: number, limit: number) => mine.filter((e) => e.seq >= from_seq).slice(0, limit),
    ...(theirs ? { ledgerReadImported: async (from_import_seq: number, limit: number) => theirs.filter((e) => e.import_seq! >= from_import_seq).slice(0, limit) } : {}),
    ledgerAppend: refuse("ledgerAppend"),
    call: refuse("call"),
  };
  return { port, writes };
}

async function advise(port: Ledger): Promise<string[]> {
  const step = nodeStepPort(port);
  assert.equal(typeof step.advice, "function", "nodeStepPort(ledger) has no advice()");
  return step.advice!({ mission_id: "mis-1", task_id: "t1", since_ms: SINCE });
}

const filler = (n: number): Line[] => Array.from({ length: n }, (_v, i) => ({ kind: "task_progress", ts: at(1), payload: { mission_id: "mis-1", text: `progress ${i}` } }));

describe("the live node's step port gives the mission's recommendation lines (D109e)", () => {
  it("returns exactly the recommendations of this mission since the step began, newest last, and writes nothing", async () => {
    const l = fakeLedger([
      rec(-30, "old line from before the step"),
      rec(0, "use the Search box"),
      rec(2, "a line of another mission", "mis-2"),
      { kind: "mission_recommendation_done", ts: at(3), payload: { rec_id: "r", mission_id: "mis-1", text: "not a recommendation", outcome: "done" } },
      { kind: "task_progress", ts: at(4), payload: { mission_id: "mis-1", text: "progress, not advice" } },
      rec(5, "zoom out first"),
    ]);
    assert.deepEqual(await advise(l.port), ["use the Search box", "zoom out first"]);
    assert.deepEqual(l.writes, []);
  });

  it("returns [] when there is no recommendation", async () => {
    assert.deepEqual(await advise(fakeLedger([], []).port), []);
    assert.deepEqual(await advise(fakeLedger([rec(-1, "too old")], [rec(5, "other mission", "mis-2")]).port), []);
  });

  it("merges a minion's imported lines with its own, by time", async () => {
    const l = fakeLedger([rec(2, "own second"), rec(6, "own fourth")], [rec(-5, "imported old"), rec(1, "imported first"), rec(4, "imported third")]);
    assert.deepEqual(await advise(l.port), ["imported first", "own second", "imported third", "own fourth"]);
    assert.deepEqual(l.writes, []);
  });

  it("keeps the newest 5 of more, across own and imported", async () => {
    const l = fakeLedger([rec(1, "line 1"), rec(3, "line 3"), rec(5, "line 5"), rec(7, "line 7")], [rec(2, "line 2"), rec(4, "line 4"), rec(6, "line 6")]);
    assert.deepEqual(await advise(l.port), ["line 3", "line 4", "line 5", "line 6", "line 7"]);
  });

  it("cuts a long line to at most 300 characters", async () => {
    const long = `Press the layers button. ${"x".repeat(900)}`;
    const got = await advise(fakeLedger([rec(1, long)]).port);
    assert.equal(got.length, 1);
    assert.ok(got[0]!.length <= 300, `length ${got[0]!.length}`);
    assert.ok(got[0]!.startsWith("Press the layers button. xxxx"), got[0]);
  });

  it("reads a ledger longer than one read batch (500) to the end, own and imported", async () => {
    const l = fakeLedger([...filler(1200), rec(10, "own line far down")], [...filler(700), rec(11, "imported line far down")]);
    assert.deepEqual(await advise(l.port), ["own line far down", "imported line far down"]);
    assert.deepEqual(l.writes, []);
  });

  it("has no advice without a ledger", () => {
    assert.equal(nodeStepPort().advice, undefined);
  });
});

// ---- merged from wire_learn_d78.test.ts -----------------------------------------------------------
// D77/D78/D74 (Kheira v1.0.3): exploring asks the owner once (the agent's own start joins Kheira's), a card nobody answers is withdrawn,
// exploring runs on the add-on tab the owner sees (guard + steps through the pane_act wrap), the agent cannot open a hidden pane while
// exploring, and the skill is filed under the app's real name. Real LearnService + skills store in temp dirs, real run approvals.
{
  /** An app pane with the REAL pane driver snapshot shape (RefStore + renderSnapshot), owned by "coder". */
  function appPane(o: { listTitle?: string; pageTitle?: string; app?: string } = {}) {
    const handlers = new Map<string, Set<Handler>>();
    const app = o.app ?? "http://shop.test:8080";
    let url = `${app}/orders`;
    const scope = { paneId: "p1", leaseId: "l1", frameId: "main", documentGeneration: 1 };
    const store = new RefStore();
    const box = (x: number) => ({ x, y: 10, w: 60, h: 30 });
    const nodes: SnapshotElementInput[] = [
      { backendDOMNodeId: 1, role: "menuitem", name: "Reports", box: box(10), point: { x: 40, y: 25 } },
      { backendDOMNodeId: 2, role: "searchbox", name: "Search orders", box: box(110) },
      { backendDOMNodeId: 3, role: "button", name: "Delete", box: box(330) },
      { backendDOMNodeId: 8, role: "link", name: "Quarterly numbers", tagName: "a", href: linkTarget("/reports/q3", url), box: box(770) },
    ];
    const page = {
      send: async (): Promise<unknown> => ({}),
      on: (m: string, h: Handler): (() => void) => {
        if (!handlers.has(m)) handlers.set(m, new Set());
        handlers.get(m)!.add(h);
        return () => void handlers.get(m)?.delete(h);
      },
    };
    const acts: unknown[] = [];
    const actor = {
      driver: {
        snapshot: async () => {
          const minted = store.replace(scope, nodes);
          if (!minted.ok) throw new Error("no refs");
          return renderSnapshot({ url, title: o.pageTitle ?? "Orders", viewport: { w: 1280, h: 720 }, nodes, headings: [], text: "" }, minted.refs, scope);
        },
      },
      act: async (req: unknown): Promise<{ ok: boolean; result?: string; summary: string }> => {
        acts.push(req);
        if ((req as { kind?: string }).kind === "navigate") url = (req as { url: string }).url;
        return { ok: true, result: "ok", summary: "done" };
      },
    };
    const pane = { app, actor, page };
    const ctl: LearnPaneController = {
      list: (agent) => (agent && agent !== "coder" ? [] : [{ pane_id: "p1", title: o.listTitle ?? "Shop", app, agent_id: "coder", source: "owner_open_app", in_canvas: "main" }]),
      get: (id) => (id === "p1" ? pane : undefined),
    };
    return { ctl, actor, original: actor.act, acts };
  }

  function setup(o: { controller?: LearnPaneController | null; browserExt?: unknown; agentApprovalWaitMs?: number; pane?: Parameters<typeof appPane>[0] } = {}) {
    delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
    const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-d78-"));
    const pane = appPane(o.pane);
    const approvals = createRunApprovals();
    const w = createLearnWiring({
      controller: o.controller === undefined ? pane.ctl : o.controller,
      ...(o.browserExt !== undefined ? { browserExt: o.browserExt as never } : {}),
      downloadWaitMs: 20,
      stateDir: state,
      append: async () => {},
      settleMs: 0,
      approvals,
      mode: () => "advisor",
      machine: () => "effibit01",
      closePollMs: 20,
      ...(o.agentApprovalWaitMs !== undefined ? { agentApprovalWaitMs: o.agentApprovalWaitMs } : {}),
    })!;
    assert.ok(w);
    const port = nodeExploreSession()!;
    assert.ok(port);
    const waitCard = async (n = 1) => {
      for (let i = 0; i < 100 && approvals.pending().length < n; i++) await tick();
      return approvals.pending();
    };
    return { state, pane, approvals, w, port, waitCard };
  }

  test("D77: ONE approval: the agent's own start while Kheira's is pending joins it; later starts get the running session", async () => {
    const t = setup();
    try {
      const kheira = t.port.start({ pane_id: "p1", minutes: 5, agent: "missioner" });
      const cards = await t.waitCard();
      assert.equal(cards.length, 1);
      const agent = agentLearn({ action: "start", agent_id: "missioner", pane_id: "p1", app_name: hint({ explore: true }) }) as Promise<Record<string, any>>;
      await tick(30);
      assert.equal(t.approvals.pending().length, 1, "the agent's start adds no card");
      assert.ok(t.approvals.decide(cards[0]!.id, "approve", "owner"));
      const [st, a] = await Promise.all([kheira, agent]);
      assert.equal(a["already_running"], true);
      assert.equal(a["watch"]["id"], st.session_id);
      // again: the running session, no card, no conflict
      const again = (await agentLearn({ action: "start", agent_id: "missioner", pane_id: "p1", app_name: hint({ explore: true }) })) as Record<string, any>;
      assert.equal(again["already_running"], true);
      assert.equal(again["watch"]["id"], st.session_id);
      assert.equal(t.approvals.pending().length, 0);
      // the chat's agent can save and stop that session
      assert.equal((await t.pane.actor.act({ kind: "click", ref: "e1" })).ok, true);
      const kept = (await agentLearn({ action: "stop", agent_id: "missioner", pane_id: "p1", app_name: hint({ keep: true, skill: "Open the reports" }) })) as { saved: { title: string } };
      assert.equal(kept.saved.title, "Shop: Open the reports");
      await t.pane.actor.act({ kind: "click", ref: "e2" });
      const out = (await agentLearn({ action: "stop", agent_id: "missioner", pane_id: "p1", app_name: hint({ skill: "Search" }) })) as { watch: { saved: Array<{ title: string }> } };
      assert.deepEqual(out.watch.saved.map((s) => s.title), ["Shop: Search"]);
      // R110b: the agent's stop keeps its own skill but leaves the session to Kheira (the sweep), which is told the agent is done
      assert.equal(t.port.status(st.session_id).active, false);
      const end = await t.port.finish(st.session_id);
      assert.deepEqual(end.saved.map((x) => x.title), ["Shop: Open the reports", "Shop: Search"]);
      assert.equal(t.port.status(st.session_id).active, false);
    } finally {
      t.w.close();
    }
  });

  test("D77: a start nobody answers in time is withdrawn (E_TIMEOUT, card cancelled), and a retry asks once and works", async () => {
    const t = setup({ agentApprovalWaitMs: 30 });
    try {
      const first = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({ explore: true, minutes: 3 }) });
      const [card] = await t.waitCard();
      await assert.rejects(first, (e: { code?: string }) => e.code === "E_TIMEOUT");
      assert.equal(t.approvals.pending().length, 0);
      assert.equal(t.approvals.list().find((r) => r.id === card!.id)?.state, "cancelled");
      assert.equal(t.approvals.decide(card!.id, "approve", "owner"), false, "a late approve of the withdrawn card does nothing");
      // retry: one card, approved in time
      const retry = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({ explore: true, minutes: 3 }) });
      const cards = await t.waitCard();
      assert.equal(cards.length, 1);
      assert.ok(t.approvals.decide(cards[0]!.id, "approve", "owner"));
      const s = (await retry) as { watch: { explore: boolean } };
      assert.equal(s.watch.explore, true);
      await agentLearn({ action: "stop", agent_id: "coder", pane_id: "p1", app_name: hint({ save: false }) });
    } finally {
      t.w.close();
    }
  });

  test("D77: a start whose chat stops (abort) while waiting is withdrawn (E_DENIED, card cancelled), and a retry works", async () => {
    const t = setup();
    try {
      const ac = new AbortController();
      const first = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({ explore: true }), signal: ac.signal });
      const [card] = await t.waitCard();
      ac.abort();
      await assert.rejects(first, (e: { code?: string }) => e.code === "E_DENIED");
      assert.equal(t.approvals.pending().length, 0);
      assert.equal(t.approvals.list().find((r) => r.id === card!.id)?.state, "cancelled");
      assert.equal(t.approvals.decide(card!.id, "approve", "owner"), false);
      const retry = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({ explore: true }) });
      const cards = await t.waitCard();
      assert.equal(cards.length, 1);
      assert.ok(t.approvals.decide(cards[0]!.id, "approve", "owner"));
      await retry;
    } finally {
      t.w.close();
    }
  });

  test("D77: a second start on the same pane joins the first (one card)", async () => {
    const t = setup();
    try {
      const a = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({ explore: true }) }) as Promise<Record<string, any>>;
      await t.waitCard();
      const b = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({ explore: true }) }) as Promise<Record<string, any>>;
      await tick(30);
      const cards = t.approvals.pending();
      assert.equal(cards.length, 1);
      assert.ok(t.approvals.decide(cards[0]!.id, "approve", "owner"));
      const [ra, rb] = await Promise.all([a, b]);
      assert.equal(ra["watch"]["id"], rb["watch"]["id"]);
    } finally {
      t.w.close();
    }
  });

  const EXT_TEXT = 'Page: God\'s Eye View\nURL: http://127.0.0.1:42003/\nViewport: 1280x800 CSS px\n\nInteractive elements:\n[e1] link "Machines"\n[e2] button "Delete all"\n[e3] link "report.pdf"\n[e4] searchbox "Search"';

  function fakeExt(title = "God's Eye View") {
    const tab = { pane_id: "x-7-abcdef", title, app: "127.0.0.1", url: "http://127.0.0.1:42003/", in_canvas: "none" as const };
    const ext = createFakeExt({
      tabs: [tab],
      isExtId: (id: string) => /^x-[A-Za-z0-9_-]+-[0-9a-f]{6}$/.test(id),
      snapshot: async () => ({ text: EXT_TEXT, url: tab.url }),
    });
    return { ext: ext.service, tab };
  }

  test("D78: exploring on an add-on tab: one card, the tab's pane_act is wrapped (guard + steps), off-site goes back, finish saves under the app name", async () => {
    const f = fakeExt();
    const t = setup({ controller: null, browserExt: f.ext });
    try {
      const rows = await t.port.panes();
      const row = rows.find((r) => r.pane_id === "x-7-abcdef");
      assert.ok(row && row.via_addon === true, JSON.stringify(rows));
      const go = t.port.start({ pane_id: "x-7-abcdef", minutes: 5, agent: "missioner" });
      const cards = await t.waitCard();
      assert.equal(cards.length, 1);
      assert.match(cards[0]!.what, /God's Eye View/);
      assert.ok(t.approvals.decide(cards[0]!.id, "approve", "owner"));
      const st = await go; // no E_UNAVAILABLE on a browser tab any more
      assert.equal(st.app, "God's Eye View");
      const wrap = extActWrapFor("x-7-abcdef");
      assert.ok(wrap, "the tab's pane_act is wrapped while exploring runs");

      const ran: Array<Record<string, unknown> | undefined> = [];
      let leave = false;
      const call = (request: Record<string, unknown>): ExtActCall => ({
        paneId: "x-7-abcdef",
        agentId: "missioner",
        request,
        opts: undefined,
        run: async (req) => {
          ran.push(req);
          if (leave && (req ?? request)["kind"] === "click") f.tab.url = "https://other.example/away";
          if ((req ?? request)["kind"] === "navigate") f.tab.url = String((req ?? request)["url"]);
          return { ok: true, step: 1, kind: "click", summary: "done" };
        },
      });

      const ok = (await wrap!(call({ kind: "click", ref: "@e1" }))) as { ok: boolean };
      assert.equal(ok.ok, true);
      assert.equal(ran.length, 1);
      assert.equal(ran[0]!["ref"], "e1", "@e1 is read as e1");
      assert.equal(t.w.service.status(st.session_id).steps, 1);

      const del = (await wrap!(call({ kind: "click", ref: "e2" }))) as { ok: boolean; error: { code: string } };
      assert.equal(del.ok, false);
      assert.equal(del.error.code, "E_EXPLORE_REFUSED");
      assert.equal(ran.length, 1, "a refused act never runs");
      const pdf = (await wrap!(call({ kind: "click", ref: "e3" }))) as { ok: boolean; error: { code: string } };
      assert.equal(pdf.ok, false);
      assert.equal(pdf.error.code, "E_EXPLORE_REFUSED");
      assert.equal(ran.length, 1);

      const br = (await wrap!(call({ kind: "click", ref: "[e1]" }))) as { ok: boolean };
      assert.equal(br.ok, true, "[e1] is read as e1");
      assert.equal(ran.length, 2);
      assert.equal(ran[1]!["ref"], "e1");

      leave = true;
      const off = (await wrap!(call({ kind: "click", ref: "e1" }))) as { ok: boolean; error: { code: string } };
      leave = false;
      assert.equal(off.ok, false);
      assert.equal(off.error.code, "E_EXPLORE_REFUSED");
      const navs = ran.filter((r) => r?.["kind"] === "navigate");
      assert.equal(navs.length, 1, JSON.stringify(ran));
      assert.ok(String(navs[0]!["url"]).startsWith("http://127.0.0.1:42003"), String(navs[0]!["url"]));

      // a skill saved by name while exploring is filed under the app's name
      const kept = await t.w.service.cut(st.session_id, "Open machines");
      assert.equal(kept.skill.app.name, "God's Eye View");
      await wrap!(call({ kind: "click", ref: "e1" }));
      const end = await t.port.finish(st.session_id);
      // v1.0.12 (card t_13f3b8df item 6): the click left over has no goal, so no skill named only after the app is saved
      assert.ok(!end.saved.some((s) => s.name === "God's Eye View"), JSON.stringify(end.saved));
      const list = await t.w.service.list();
      assert.ok(list.length >= 1 && list.every((x) => x.app.name === "God's Eye View" && x.name !== "God's Eye View"), JSON.stringify(list.map((x) => x.title)));
      assert.equal(extActWrapFor("x-7-abcdef"), undefined, "the wrap is removed when exploring ends");
    } finally {
      t.w.close();
    }
  });

  test("D78b: an add-on tab titled by its address (127.0.0.1:42003) is filed under the page title of the snapshot, not the host", async () => {
    const f = fakeExt("127.0.0.1:42003");
    const t = setup({ controller: null, browserExt: f.ext });
    try {
      const go = t.port.start({ pane_id: "x-7-abcdef", minutes: 5, agent: "missioner" });
      const cards = await t.waitCard();
      assert.match(cards[0]!.what, /God's Eye View/);
      assert.doesNotMatch(cards[0]!.what, /127\.0\.0\.1:42003/);
      assert.ok(t.approvals.decide(cards[0]!.id, "approve", "owner"));
      const st = await go;
      assert.equal(st.app, "God's Eye View");
      await extActWrapFor("x-7-abcdef")!({ paneId: "x-7-abcdef", agentId: "missioner", request: { kind: "click", ref: "e1" }, opts: undefined, run: async () => ({ ok: true, step: 1, kind: "click", summary: "done" }) });
      // v1.0.12 (item 6): leftovers are not saved, so the filing is checked on a skill saved by name while exploring
      const kept = await t.w.service.cut(st.session_id, "Open machines");
      assert.equal(kept.skill.app.name, "God's Eye View");
      const end = await t.port.finish(st.session_id);
      assert.ok(!end.saved.some((s) => s.name === "God's Eye View"), JSON.stringify(end.saved));
      const list = await t.w.service.list();
      assert.ok(list.length >= 1, "the named skill is kept");
      for (const x of list) assert.equal(x.app.name, "God's Eye View");
    } finally {
      t.w.close();
    }
  });

  test("D78: while exploring runs for the chat's agent its pane_open is refused ; the owner's Open app is not refused; others may open; all put back after", async () => {
    const base = appPane();
    const opened: unknown[] = [];
    const ctl = { ...base.ctl, open: async (p: Record<string, unknown>) => (opened.push(p), { pane: { pane_id: "p9" } }) } as LearnPaneController & { open(p: Record<string, unknown>): Promise<unknown> };
    const originalOpen = ctl.open;
    const ownBefore = Object.prototype.hasOwnProperty.call(ctl, "open");
    const t = setup({ controller: ctl });
    let closed = false;
    try {
      const go = t.port.start({ pane_id: "p1", minutes: 5, agent: "missioner" });
      const [card] = await t.waitCard();
      assert.ok(t.approvals.decide(card!.id, "approve", "owner"));
      const st = await go;
      await assert.rejects(ctl.open({ agentId: "missioner", url: "http://x" }), (e: { code?: string; message?: string }) => e.code === "E_FORBIDDEN" && /exploring/.test(e.message ?? "") && (e.message ?? "").includes("p1"));
      assert.equal(opened.length, 0);
      // D78b: the OWNER's Open app (and an overlord open_app) carries the owner stamp: it opens on the same machine while exploring runs
      await ctl.open({ agentId: "missioner", url: "http://x", stamp: { source: "owner_open_app", url: "http://x", title: "x", opened_by: "owner" }, trellisOnly: true });
      assert.equal(opened.length, 1);
      opened.length = 0;
      // a stamp the agent writes itself that is not the owner's does not lift the refusal
      await assert.rejects(ctl.open({ agentId: "missioner", url: "http://x", stamp: { source: "mission_task" } }), (e: { code?: string }) => e.code === "E_FORBIDDEN");
      assert.equal(opened.length, 0);
      await ctl.open({ agentId: "other", url: "http://x" });
      assert.equal(opened.length, 1);
      await t.port.finish(st.session_id);
      await ctl.open({ agentId: "missioner", url: "http://x" });
      assert.equal(opened.length, 2);
      t.w.close();
      closed = true;
      assert.equal(ctl.open, originalOpen);
      assert.equal(Object.prototype.hasOwnProperty.call(ctl, "open"), ownBefore);
      await ctl.open({ agentId: "missioner", url: "http://x" });
      assert.equal(opened.length, 3);
    } finally {
      if (!closed) t.w.close();
    }
  });

  test("D74/D78: a pane titled with its address is filed under its page title; a real pane title wins over the page title", async () => {
    {
      const t = setup({ pane: { listTitle: "127.0.0.1:42003", pageTitle: "God's Eye View", app: "http://127.0.0.1:42003" } });
      try {
        const go = t.port.start({ pane_id: "p1", minutes: 5, agent: "missioner" });
        const [card] = await t.waitCard();
        assert.doesNotMatch(card!.what, /127\.0\.0\.1:42003/);
        assert.ok(t.approvals.decide(card!.id, "approve", "owner"));
        const st = await go;
        assert.equal(st.app, "God's Eye View");
        await t.pane.actor.act({ kind: "click", ref: "e1" });
        // v1.0.12 (item 6): leftovers are not saved: the filing is checked on a skill saved by name while exploring
        await t.w.service.cut(st.session_id, "Open machines");
        const end = await t.port.finish(st.session_id);
        const list = await t.w.service.list();
        assert.ok(list.length >= 1);
        for (const x of list) assert.equal(x.app.name, "God's Eye View");
        const closing = exploreClosing(st.app, end);
        assert.match(closing, /God's Eye View/);
        assert.doesNotMatch(closing, /127\.0\.0\.1:42003/);
      } finally {
        t.w.close();
      }
    }
    {
      const t = setup({ pane: { listTitle: "Mission Control", pageTitle: "Dashboard - home" } });
      try {
        const go = t.port.start({ pane_id: "p1", minutes: 5, agent: "missioner" });
        const [card] = await t.waitCard();
        assert.ok(t.approvals.decide(card!.id, "approve", "owner"));
        const st = await go;
        assert.equal(st.app, "Mission Control");
        await t.pane.actor.act({ kind: "click", ref: "e1" });
        await t.w.service.cut(st.session_id, "Open machines");
        await t.port.finish(st.session_id);
        const list = await t.w.service.list();
        assert.ok(list.length >= 1);
        for (const x of list) assert.equal(x.app.name, "Mission Control");
      } finally {
        t.w.close();
      }
    }
  });

  test("D74: learnPanePort names an address-titled pane by its page title after a look, by its host before", async () => {
    const p = appPane({ listTitle: "ngom-virtualbox.taile6e66b.ts.net", pageTitle: "Mission Control", app: "http://ngom-virtualbox.taile6e66b.ts.net" });
    const port = learnPanePort(p.ctl);
    assert.equal(port.app("p1")!.name, "ngom-virtualbox.taile6e66b.ts.net");
    await port.view("p1");
    assert.equal(port.app("p1")!.name, "Mission Control");
  });
}

// ---- merged from wire_learn_d93.test.ts -----------------------------------------------------------
// D93 (Kheira v1.0.4), live on effibit01 4 Dec: (a) the agent's own app_learn stop during a Kheira explore answered an internal error (the node's
// answer had no endpoints/session, the tool read r.endpoints.slice) and nothing was logged; (b) "explore https://example.com" explored the
// attached God's Eye View tab. Through the real wiring: wireLearn + nodeExploreSession + createExploreChat + the real app_learn tool.
{
  // D108j: exploring reads and puts back the site's saved state through the page session; this fake site has saved nothing
  const savedNothing = async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
    if (method === "Network.getAllCookies") return { cookies: [] };
    const e = String(params?.["expression"] ?? "");
    return method === "Runtime.evaluate" ? { result: { value: e.includes("JSON.stringify") ? '{"local":[],"session":[]}' : true } } : {};
  };

  interface Site {
    id: string;
    app: string;
    title: string;
    names: string[];
  }

  function fakeShell(sites: Record<string, Site>) {
    const open = new Set<string>(["p1"]);
    const acts: Array<{ pane: string; req: Record<string, unknown> }> = [];
    const opened: Array<Record<string, unknown>> = [];
    const panes = new Map<string, ReturnType<typeof makePane>>();
    function makePane(site: Site) {
      const scope = { paneId: site.id, leaseId: "l1", frameId: "main", documentGeneration: 1 };
      const store = new RefStore();
      let pressedName: string | undefined;
      const nodes: SnapshotElementInput[] = site.names.map((n, i) => ({ backendDOMNodeId: i + 1, role: "button", name: n, box: { x: 10 + i * 70, y: 10, w: 60, h: 30 } }));
      const actor = {
        driver: {
          snapshot: async () => {
            // R115: a press has to show something new or exploring keeps no skill for it
            const shown: SnapshotElementInput[] = pressedName ? [...nodes, { backendDOMNodeId: 90, role: "heading", name: `${pressedName} details`, box: { x: 10, y: 80, w: 100, h: 30 } }] : nodes;
            const minted = store.replace(scope, shown);
            if (!minted.ok) throw new Error("no refs");
            return renderSnapshot({ url: `${site.app}/`, title: site.title, viewport: { w: 1280, h: 720 }, nodes: shown, headings: [], text: "" }, minted.refs, scope);
          },
        },
        act: async (req: unknown): Promise<{ ok: boolean; result?: string; summary: string }> => {
          acts.push({ pane: site.id, req: req as Record<string, unknown> });
          const rq = req as { kind?: string; text?: string; ref?: string };
          if (rq.kind === "navigate") pressedName = undefined;
          if (rq.kind === "click") pressedName = rq.text ?? (rq.ref ? nodes[Number(rq.ref.slice(1)) - 1]?.name : undefined);
          return { ok: true, result: "ok", summary: "done" };
        },
      };
      return { app: site.app, actor, page: { send: savedNothing, on: (): (() => void) => () => undefined } };
    }
    panes.set("p1", makePane(sites["p1"]!));
    const rows = (): Array<{ pane_id: string; title?: string; app?: string; url?: string; agent_id?: string; source?: string; in_canvas?: string }> =>
      [...open].map((id) => ({ pane_id: id, title: sites[id]!.title, app: sites[id]!.app, url: `${sites[id]!.app}/`, agent_id: "coder", source: "owner_open_app", in_canvas: id === "p1" ? "main" : "none" }));
    const ctl: LearnPaneController = {
      list: (agent) => (agent && agent !== "coder" ? [] : rows()),
      get: (id) => panes.get(id),
      open: async (params) => {
        opened.push(params);
        const url = String(params["url"]);
        const site = Object.values(sites).find((s) => url.startsWith(s.app) && s.id !== "p1");
        if (!site) throw Object.assign(new Error(`${url} did not answer`), { code: "E_UNREACHABLE" });
        open.add(site.id);
        panes.set(site.id, makePane(site));
        return { pane: { pane_id: site.id, title: site.title } };
      },
    };
    return { ctl, acts, opened };
  }

  const SITES: Record<string, Site> = {
    p1: { id: "p1", app: "http://127.0.0.1:42003", title: "God's Eye View", names: ["Flights", "Vessels"] },
    p2: { id: "p2", app: "https://example.com", title: "Example Domain", names: ["More information"] },
  };

  function setup(log: string[] = []) {
    delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
    const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-d93-"));
    const shell = fakeShell(SITES);
    const approvals = createRunApprovals();
    const w = createLearnWiring({
      controller: shell.ctl,
      downloadWaitMs: 5,
      stateDir: state,
      append: async () => {},
      settleMs: 0,
      approvals,
      mode: () => "advisor",
      machine: () => "effibit01",
      closePollMs: 20,
      log: (line) => void log.push(line),
    })!;
    assert.ok(w);
    const port = nodeExploreSession()!;
    assert.ok(port);
    // the agent's real app_learn tool, over the node's own agent entry (what the core's pane.act carries)
    const host: AppLearnHost = {
      start: async () => {
        throw new Error("Kheira starts it");
      },
      save: async (p) => (await agentLearn({ action: "stop", agent_id: p.agentId, pane_id: p.pane_id ?? "*", app_name: `wl1:${JSON.stringify({ keep: true, skill: p.skill_name })}` })) as never,
      stop: async (p) => (await agentLearn({ action: "stop", agent_id: p.agentId, pane_id: p.pane_id ?? "*", ...(p.skill_name ? { app_name: `wl1:${JSON.stringify({ skill: p.skill_name })}` } : {}) })) as never,
      status: async (p) => (await agentLearn({ action: "status", agent_id: p.agentId, pane_id: p.pane_id ?? "*" })) as never,
    };
    const reg = new Registry();
    for (const t of appLearnTools(() => host)) reg.register(t);
    const ws = tempDir();
    const ctx = makeCtx(ws);
    const tool = (a: unknown, agentId = "missioner") => reg.runTool("app_learn", a, { ...ctx, agentId, toolCallId: "tc-1" });
    const approveWhen = async (match: RegExp): Promise<string> => {
      for (let i = 0; i < 200 && approvals.pending().length < 1; i++) await tick();
      const card = approvals.pending()[0]!;
      assert.match(card.what, match);
      assert.ok(approvals.decide(card.id, "approve", "owner"));
      return card.what;
    };
    return { shell, w, port, approvals, tool, approveWhen, done: () => (w.close(), rmrf(ws)) };
  }

  test("D93a: the agent's own app_learn stop during a Kheira explore succeeds (no internal error), ends looking, and the sweep then saves skills", async () => {
    const t = setup();
    try {
      const started = t.port.start({ pane_id: "p1", minutes: 4, agent: "missioner" });
      await t.approveWhen(/God's Eye View/);
      const st = await started;
      await agentLearn({ action: "start", agent_id: "missioner", pane_id: "p1", app_name: `wl1:${JSON.stringify({ explore: true })}` }); // the agent's own start: gets the running one
      assert.equal((await t.shell.ctl.get("p1")!.actor.act({ kind: "click", ref: "e1" })).ok, true);
      const r = await t.tool({ action: "stop", skill_name: "Look at flights" });
      assert.ok(!r.isError, text(r));
      assert.match(text(r), /Kheira now goes through every clickable feature/);
      assert.match(text(r), /Look at flights/);
      // not ended: the session stays for the sweep
      assert.equal(t.port.status(st.session_id).active, false);
      const swept = await t.port.sweep!(st.session_id, 60_000);
      // R141: an objective whose steps are those of the agent's own "Look at flights" updates it (no second copy) instead of adding one
      assert.ok(swept.saved.length + (swept.updated?.length ?? 0) >= 2, swept.message);
      const end = await t.port.finish(st.session_id);
      assert.ok(end.saved.length >= 2, JSON.stringify(end.saved.map((s) => s.title)));
      // a stop with no name and a second stop are ok too
      const again = await t.tool({ action: "stop" });
      assert.ok(again.isError !== true || !/internal/i.test(text(again)), text(again));
    } finally {
      t.done();
    }
  });

  test("D93a: a plain stop (no skill name) of a Kheira explore also answers ok", async () => {
    const t = setup();
    try {
      const started = t.port.start({ pane_id: "p1", minutes: 4, agent: "missioner" });
      await t.approveWhen(/God's Eye View/);
      await started;
      const r = await t.tool({ action: "stop" });
      assert.ok(!r.isError, text(r));
      assert.match(text(r), /Kheira now goes through/);
    } finally {
      t.done();
    }
  });

  test("D93a: an error in the agent's learn call is written to the aux log with its cause (and still reaches the agent)", async () => {
    const log: string[] = [];
    const t = setup(log);
    try {
      await assert.rejects(agentLearn({ action: "stop", agent_id: "missioner", pane_id: "p9" }), /no open pane p9/);
      assert.ok(log.some((l) => /app_learn stop/.test(l) && /no open pane p9/.test(l)), log.join("\n"));
    } finally {
      t.done();
    }
  });

  test("D93b: through the chat, 'explore https://example.com' opens a NEW example.com pane, the approval names it, and the agent's stop mid-explore returns ok and the sweep saves skills", async () => {
    const t = setup();
    try {
      const stops: string[] = [];
      const ask = createExploreChat({
        session: t.port,
        turn: async () => {
          // the agent looks around its pane, saves one path, then stops (as its prompt tells it)
          const r = await t.tool({ action: "stop", skill_name: "Read the page" });
          stops.push(`${r.isError ? "ERR " : ""}${text(r)}`);
          return { text: "mapped it" };
        },
      });
      const running = ask({ text: "explore https://example.com for 2 minutes", session_id: "c1", addonPane: "p1", agent: "missioner" });
      const card = await t.approveWhen(/Example Domain/);
      assert.doesNotMatch(card, /God's Eye View/);
      assert.match(card, /up to 2 minutes/);
      const said = (await running)!;
      assert.deepEqual(t.shell.opened.map((p) => p["url"]), ["https://example.com/"]);
      assert.equal((t.shell.opened[0]!["stamp"] as Record<string, unknown>)["source"], "owner_open_app", "opened as the owner's Open app");
      // D108d: an agent that stops at once is asked again while the given time is not used up, so it may stop more than once
      assert.ok(stops.length >= 1, "the agent was asked at least once");
      for (const st of stops) assert.ok(!st.startsWith("ERR"), st);
      // the sweep pressed the new page's feature, not the attached tab's
      assert.ok(t.shell.acts.some((a) => a.pane === "p2" && a.req["kind"] === "click"), JSON.stringify(t.shell.acts));
      assert.ok(!t.shell.acts.some((a) => a.pane === "p1"), "the attached God's Eye View tab was not touched");
      assert.match(said, /Exploring Example Domain is finished/);
      assert.match(said, /More information/);
      assert.doesNotMatch(said, /God's Eye View/);
    } finally {
      t.done();
    }
  });

  test("D93b: 'explore' without an address still explores the attached pane and its approval names that app", async () => {
    const t = setup();
    try {
      const ask = createExploreChat({ session: t.port, turn: async () => (await t.tool({ action: "stop" }), { text: "done" }) });
      const running = ask({ text: "explore this app for 2 minutes", session_id: "c1", addonPane: "p1", agent: "missioner" });
      await t.approveWhen(/God's Eye View/);
      await running;
      assert.equal(t.shell.opened.length, 0);
    } finally {
      t.done();
    }
  });

  test("D93b: an address that cannot be reached is a plain line, no card, and the attached pane is left alone", async () => {
    const t = setup();
    try {
      const ask = createExploreChat({ session: t.port, turn: async () => ({ text: "never" }) });
      const say = await ask({ text: "explore https://nowhere.example.org", session_id: "c1", addonPane: "p1", agent: "missioner" });
      assert.match(say ?? "", /could not open https:\/\/nowhere\.example\.org/);
      assert.equal(t.approvals.pending().length, 0);
      assert.equal(t.shell.acts.length, 0);
    } finally {
      t.done();
    }
  });

  // keep the row type exercised (the port's open gives the chat a pane row)
  test("D93b: the port's open gives an owner-opened row for the new pane", async () => {
    const t = setup();
    try {
      const row: ExplorePaneRow = await t.port.open!("https://example.com", "missioner");
      assert.equal(row.pane_id, "p2");
      assert.equal(row.title, "Example Domain");
      assert.equal(row.owner_opened, true);
      await assert.rejects(t.port.open!("ftp://example.com"), /http/);
      await assert.rejects(t.port.open!("https://nowhere.example.org"), /did not answer/);
    } finally {
      t.done();
    }
  });
}

// ---- merged from wire_learn_goal.test.ts ----------------------------------------------------------
// D94: the agent's run_skill gets a plain failure that carries the hand-over (goal, failed step, what the page shows).

test("D94: a needs_agent replay reaches the agent's run_skill as a failed run whose message holds the hand-over", () => {
  const res = {
    skill: "s",
    title: "Flights: Turn on live flight",
    status: "needs_agent" as const,
    steps: [{ index: 1, kind: "click" as const, ok: false, via: "none", error: "Live Flights: OFF not found" }],
    message: "Step 2: Live Flights: OFF not found. Goal: Turn on live flight. Finish it with pane_snapshot and pane_act.",
    goal: "Turn on live flight",
  };
  const out = toSkillRunResult(res);
  assert.equal(out.status, "failed");
  assert.equal(out.title, "Flights: Turn on live flight");
  assert.match(out.message, /Goal: Turn on live flight/);
  assert.match(out.message, /pane_snapshot/);
});

test("D94: done and needs_input pass through unchanged", () => {
  const base = { skill: "s", title: "t", steps: [], message: "m" };
  assert.equal(toSkillRunResult({ ...base, status: "done" }).status, "done");
  assert.equal(toSkillRunResult({ ...base, status: "needs_input" }).status, "needs_input");
});

// ---- merged from wire_learn_hold.test.ts ----------------------------------------------------------
// D97 (D96 review): Watch/Learn Stop saves the steps and runs the skill's one test run (up to 30 s) while the Learn API data-call capture
// may still be on. The test run's own calls must not be kept as the app's data calls: the capture is held for the test run (add-on path).

const mkCall = (n: number, p: string) => ({ n, t: Date.now(), method: "GET", url: `https://mail.example${p}`, host: "mail.example", path: p, write: false, status: 200, request: {}, response: { sha256: String(n).padEnd(64, "0"), bytes: 10 } });

test("D97: on an add-on tab, calls the app makes during the skill's test run are not kept in the data-call capture", async () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-d97-hold-"));
  const approvals = createRunApprovals();
  type Handler = { startRec(p: string, n: string, a?: string): Promise<unknown>; stopRec(p: string, s?: boolean): Promise<unknown>; startApi(p: string, a?: string): Promise<unknown>; stopApi(p: string): Promise<Record<string, unknown>> };
  const ext = createFakeExt({
    tabs: [{ pane_id: "x-11", title: "Inbox", app: "Inbox", url: URL0 }],
    snapshot: async () => ({ text: ["Page: Inbox", `URL: ${URL0}`, "Viewport: 1280x800 CSS px", "", "Interactive elements:", '[e1] button "Compose"'].join("\n"), url: URL0, title: "Inbox" }),
    onAct: async () => {
      ext.emitCall(mkCall(2, "/api/made-by-the-test-run")); // the app answers the replayed click with a call of its own
      return { ok: true, result: "ok", summary: "done" };
    },
  });
  const w = createLearnWiring({ controller: null, browserExt: ext.service as never, stateDir: state, append: async () => {}, settleMs: 0, approvals, mode: () => "advisor", machine: () => "ryzen" })!;
  try {
    const h = ext.handler<Handler>();
    const rec = h.startRec("x-11", "Open compose", "Inbox");
    const api = h.startApi("x-11", "Inbox");
    for (let i = 0; i < 100 && approvals.pending().length < 1; i++) await tick();
    assert.ok(approvals.decide(approvals.pending()[0]!.id, "approve", "owner"));
    await rec;
    await api;
    ext.emitEvent({ type: "down", x: 40, y: 20, button: "left", clicks: 1, vw: 1280, vh: 800, url: URL0, target: { role: "button", name: "Compose" } });
    ext.emitCall(mkCall(1, "/api/inbox")); // the owner's own click made this one
    await tick(20);
    // Stop, as the panel does: the steps first (this runs the test run), then the data calls
    const res = (await h.stopRec("x-11", true)) as { skill?: { test?: { status: string } } };
    assert.equal(res.skill?.test?.status, "working");
    await tick(5);
    ext.emitCall(mkCall(3, "/api/after-stop-of-steps"));
    const done = await h.stopApi("x-11");
    const ref = (done["capture"] as { ref: string } | null)?.ref ?? "";
    const doc = JSON.parse(fs.readFileSync(path.join(state, ref.replace(/^file:/, "")), "utf8")) as { calls: Array<{ path: string }> };
    assert.deepEqual(doc.calls.map((c) => c.path), ["/api/inbox", "/api/after-stop-of-steps"], "the test run's own call is not a data call of the app");
  } finally {
    w.close();
  }
});

// ---- merged group: wire_learn_objective.test.ts, wire_learn_seed.test.ts (they shared one rig) ----------
{
  /** A shop page behind the read-only probe (facts, /app.js, /mcp). `presses`: it also has a Help button, and a press on Orders shows the list. */
  function shopPane(o: { broken?: boolean; presses?: boolean } = {}) {
    const scope = { paneId: "p1", leaseId: "l1", frameId: "main", documentGeneration: 1 };
    const store = new RefStore();
    const base: SnapshotElementInput[] = [
      { backendDOMNodeId: 1, role: "button", name: "Orders", box: { x: 10, y: 10, w: 60, h: 30 } },
      ...(o.presses ? [{ backendDOMNodeId: 2, role: "button", name: "Help", box: { x: 80, y: 10, w: 60, h: 30 } }] : []),
    ];
    let ordersOpen = false;
    const state = { orders: 3 };
    const requests: Array<{ method: string; url: string; body?: string }> = [];
    const facts = {
      url: `${APP}/`,
      scripts: ["/app.js", "https://cdn.other.test/lib.js"],
      inlineScripts: [],
      addressKeys: ["layer"],
      storageKeys: ["lastView", "auth_token"],
      globals: [{ name: "fakeApp", members: ["zoomTo", "getZoom"] }],
      routes: [],
    };
    const evaluated: string[] = [];
    const page = {
      send: async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
        if (method !== "Runtime.evaluate") return {};
        if (o.broken) throw new Error("the page is gone");
        const e = String(params?.["expression"] ?? "");
        evaluated.push(e);
        if (e.includes("getEntriesByType")) return { result: { value: JSON.stringify(facts) } };
        const q = /const q = (\{.*\});/.exec(e);
        if (!q) return { result: { value: null } };
        const req = JSON.parse(q[1]!) as { url: string; method: string; body?: string };
        const u = new URL(req.url, APP);
        requests.push({ method: req.method, url: u.href, ...(req.body ? { body: req.body } : {}) });
        if (u.pathname === "/app.js") return { result: { value: { status: 200, text: `params.get("layer"); localStorage.getItem("lastView");`, headers: {} } } };
        if (u.pathname === "/mcp" && req.method === "POST") {
          const rpc = JSON.parse(req.body ?? "{}") as { method?: string; id?: number };
          const out = rpc.method === "tools/list" ? { jsonrpc: "2.0", id: rpc.id, result: { tools: [{ name: "list_orders", description: "List the orders in the shop", annotations: { readOnlyHint: true } }, { name: "cancel_order", description: "Cancel one order" }] } } : { jsonrpc: "2.0", id: rpc.id, result: {} };
          return { result: { value: { status: 200, text: JSON.stringify(out), headers: {} } } };
        }
        return { result: { value: { status: 404, text: "", headers: {} } } };
      },
      on: (): (() => void) => () => undefined,
    };
    const actor = {
      driver: {
        snapshot: async () => {
          const nodes: SnapshotElementInput[] = ordersOpen ? [...base, { backendDOMNodeId: 9, role: "heading", name: "Order list", box: { x: 10, y: 60, w: 100, h: 30 } }] : base;
          const minted = store.replace(scope, nodes);
          if (!minted.ok) throw new Error("no refs");
          return renderSnapshot({ url: `${APP}/map`, title: "Fake Shop", viewport: { w: 1280, h: 720 }, nodes, headings: [], text: "" }, minted.refs, scope);
        },
      },
      act: async (req: unknown): Promise<{ ok: boolean; result?: string; summary: string }> => {
        const r = req as Record<string, unknown>;
        if (!o.presses) return { ok: true, result: "ok", summary: "done" };
        if (r["kind"] === "navigate") ordersOpen = false;
        if (r["kind"] === "click" && r["text"] === "Orders") ordersOpen = true;
        return { ok: true, result: "ok", summary: "done" };
      },
    };
    const pane = { app: APP, actor, page };
    const ctl: LearnPaneController = {
      list: (agent) => (agent && agent !== "coder" ? [] : [{ pane_id: "p1", title: "Fake Shop", app: APP, agent_id: "coder", source: "owner_open_app", in_canvas: "main" }]),
      get: (id) => (id === "p1" ? pane : undefined),
    };
    return { ctl, state, requests, evaluated };
  }

  // ---- merged from wire_learn_objective.test.ts -----------------------------------------------------
  // R115 (Kheira v1.0.6): the explore sweep works down the seed list (R114): one objective + done-check per skill, on a fake app pane with the
  // REAL pane driver snapshot shape. (Copied set-up of wire_learn_seed.test.ts; here a press shows something, so a skill can be kept.)
  // R114 (Kheira v1.0.6): exploring starts by reading the shipped app. A fake app pane (real pane snapshot shape) whose page answers the
  // read-only probe: an address key, a hidden tool list on /mcp and a script-only action. Starting an explore session builds the seed list,
  // stores it with the app (<state>/learn-seeds), hands the agent a short line of it and shows the owner the whole list on request.
  // Nothing in the app changes and no tool is ever called.
  {
    // here a press shows something, so a skill can be kept

    const setup = () => sweepSetup("learn-r114-", shopPane({ presses: true }));

    test("R115: the sweep takes the seed list: the hidden tool's objective is reached through the control that names it, saved with a done-check, and what could not be reached is said", async () => {
      const t = setup();
      try {
        const started = t.port.start({ pane_id: "p1", minutes: 15, agent: "missioner" });
        await t.approve();
        const st = await started;
        const out = await t.port.sweep!(st.session_id, 15 * 60_000);
        assert.ok(out.saved.includes("List orders"), out.message);
        // the button no seed names changed nothing on the page: no skill, and it says so
        assert.ok(out.skipped.some((s) => s.name === "Help" && /changed nothing/.test(s.why)), JSON.stringify(out.skipped));
        // the abilities with no control are named, not dropped
        assert.ok(out.skipped.some((s) => /approval|no control/.test(s.why)), JSON.stringify(out.skipped));
        const end = await t.port.finish(st.session_id);
        const mine = end.saved.find((x) => /List orders/.test(x.title));
        assert.ok(mine, JSON.stringify(end.saved.map((x) => x.title)));
        // the skill file carries the objective's done-check in plain words
        const files = fs.readdirSync(t.stateDir, { recursive: true }).map(String);
        const skillFile = files.find((f) => /list-orders.*SKILL\.md$/i.test(f) || /learned-.*orders.*SKILL\.md$/i.test(f));
        assert.ok(skillFile, files.join(","));
        assert.match(fs.readFileSync(path.join(t.stateDir, skillFile), "utf8"), /Done when: "Order list" shows on the page/);
      } finally {
        t.w.close();
      }
    });
  }

  // ---- merged from wire_learn_seed.test.ts ----------------------------------------------------------
  // R114 (Kheira v1.0.6): exploring starts by reading the shipped app. A fake app pane (real pane snapshot shape) whose page answers the
  // read-only probe: an address key, a hidden tool list on /mcp and a script-only action. Starting an explore session builds the seed list,
  // stores it with the app (<state>/learn-seeds), hands the agent a short line of it and shows the owner the whole list on request.
  // Nothing in the app changes and no tool is ever called.
  {

    const setup = (o: { broken?: boolean } = {}) => sweepSetup("learn-r114-", shopPane(o));

    test("R114: starting an explore session reads the shipped app first: the seed names the address key, the hidden tool and the script-only action, and changes nothing", async () => {
      const t = setup();
      try {
        const started = t.port.start({ pane_id: "p1", minutes: 15, agent: "missioner" });
        await t.approve();
        const st = await started;
        // a short line for the agent
        assert.match(String(st.seed), /List orders/);
        assert.match(String(st.seed), /Zoom to/);
        // the owner can ask for the whole list in chat
        assert.equal(typeof t.port.seedList, "function");
        const text = String(await t.port.seedList!("show me the feature list"));
        assert.match(text, /List orders/);
        assert.match(text, /tool list_orders/);
        assert.match(text, /"layer" setting in the address/);
        assert.match(text, /fakeApp\.zoomTo/);
        assert.match(text, /Cancel order/);
        assert.ok(!/auth_token/.test(text));
        // stored with the app
        const files = fs.readdirSync(path.join(t.stateDir, "learn-seeds"));
        assert.equal(files.length, 1);
        assert.ok(/zoomTo/.test(fs.readFileSync(path.join(t.stateDir, "learn-seeds", files[0]!), "utf8")));
        // nothing changed, nothing called, only the app's own site
        assert.equal(t.pane.state.orders, 3);
        assert.ok(t.pane.requests.every((r) => r.url.startsWith(APP)), JSON.stringify(t.pane.requests));
        assert.ok(t.pane.requests.every((r) => r.method === "GET" || /initialize|tools\/list|notifications\/initialized/.test(r.body ?? "")));
        assert.ok(!t.pane.requests.some((r) => /tools\/call/.test(r.body ?? "")));
        // R115 (R114 review): every request the read makes in the page carries the probe tag, so the Learn API capture (pane/src/driver/netcapture.ts)
        // drops it and the read adds no data calls to the session
        const fetches = t.pane.evaluated.filter((e) => /const q = \{/.test(e));
        assert.ok(fetches.length > 0, "the read made requests in the page");
        assert.ok(fetches.every((e) => e.toLowerCase().includes("x-kheira-seed-read")), "each of them is tagged");
        await t.port.finish(st.session_id);
        // still there after the session ended (stored, not only in memory)
        assert.match(String(await t.port.seedList!("what abilities did you find")), /List orders/);
      } finally {
        t.w.close();
      }
    });

    test("R114: a page that cannot be read does not stop exploring: the session starts and the owner is told nothing was read", async () => {
      const t = setup({ broken: true });
      try {
        const started = t.port.start({ pane_id: "p1", minutes: 15, agent: "missioner" });
        await t.approve();
        const st = await started;
        assert.ok(st.session_id);
        assert.ok(!st.seed || st.seed === "");
        assert.match(String(await t.port.seedList!("show the seed list")), /found nothing|could not read/i);
        await t.port.finish(st.session_id);
      } finally {
        t.w.close();
      }
    });

    test("R114: asked before any app was read, the owner gets a plain answer, not an empty list", async () => {
      const t = setup();
      try {
        assert.match(String(await t.port.seedList!("show me the feature list")), /have not read any app/i);
      } finally {
        t.w.close();
      }
    });
  }
}

// ---- merged from wire_learn_params.test.ts --------------------------------------------------------
// R112b (Kheira v1.0.4): run_skill with inputs reaches wire_learn's runSkill and types the filled value.

test("R112b: runSkill decodes inputs from run_skill and fills blanks on replay", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "trellis-wire-params-"));
  try {
    const typed: string[] = [];
    const view = {
      url: "http://maps.test:8080/world",
      title: "World map",
      viewport: { w: 1280, h: 800 },
      refs: [{ ref: "e1", role: "textbox", name: "Search", box: { x: 100, y: 20, w: 140, h: 30 } }],
    };
    const ctl: LearnPaneController = {
      list: () => [{ pane_id: "p1", app: "World map", url: "http://maps.test:8080/world" }],
      get: (id) =>
        id === "p1"
          ? {
              app: "http://maps.test:8080",
              actor: {
                driver: { snapshot: async () => view },
                act: async (req) => {
                  const r = req as { kind?: string; text?: string };
                  if (r.kind === "type" && typeof r.text === "string") typed.push(r.text);
                  return { ok: true, summary: "typed" };
                },
              },
              page: { send: async () => ({}) },
            }
          : undefined,
    };
    const w = createLearnWiring({
      controller: ctl,
      stateDir: dir,
      append: async () => {},
      settleMs: 0,
      approvals: createRunApprovals(),
      mode: () => "advisor",
      machine: () => "test",
      closePollMs: 20,
    })!;
    assert.ok(w);
    const s = await w.service.start({ name: "Go to Changi", pane_id: "p1" });
    await w.service.events(s.id, [
      { type: "down", x: 150, y: 35, button: "left", clicks: 1 },
      ...Array.from("Changi").map((c) => ({ type: "key_down" as const, key: c, code: `Key${c}`, text: c })),
    ]);
    const saved = await w.service.stop(s.id);
    assert.equal(saved.skill?.name, "Go to [place]");

    const res = await w.runSkill({
      pane_id: "p1",
      name: `Go to [place]\u001f${JSON.stringify({ place: "Tokyo" })}`,
      signal: new AbortController().signal,
      view: async () => view,
      step: async (a) => {
        if (a.kind === "type" && typeof a.text === "string") typed.push(a.text);
        return { ok: true, step: 1, kind: String(a.kind ?? ""), summary: "ok" };
      },
    });
    assert.equal(res.status, "done");
    assert.deepEqual(typed, ["Tokyo"]);
    w.close();
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test("R112b: wiring.abilities and nodeLearnAbilities return planner skill cards with inputs", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "trellis-wire-abilities-"));
  try {
    const view = {
      url: "http://maps.test:8080/world",
      title: "World map",
      viewport: { w: 1280, h: 800 },
      refs: [{ ref: "e1", role: "textbox", name: "Search", box: { x: 100, y: 20, w: 140, h: 30 } }],
    };
    const ctl: LearnPaneController = {
      list: () => [{ pane_id: "p1", app: "World map", url: "http://maps.test:8080/world" }],
      get: (id) =>
        id === "p1"
          ? {
              app: "http://maps.test:8080",
              actor: {
                driver: { snapshot: async () => view },
                act: async () => ({ ok: true, summary: "ok" }),
              },
              page: { send: async () => ({}) },
            }
          : undefined,
    };
    const w = createLearnWiring({
      controller: ctl,
      stateDir: dir,
      append: async () => {},
      settleMs: 0,
      approvals: createRunApprovals(),
      mode: () => "advisor",
      machine: () => "test",
      closePollMs: 20,
    })!;
    assert.ok(w);
    try {
      const s = await w.service.start({ name: "Go to Changi", pane_id: "p1" });
      await w.service.events(s.id, [
        { type: "down", x: 150, y: 35, button: "left", clicks: 1 },
        ...Array.from("Changi").map((c) => ({ type: "key_down" as const, key: c, code: `Key${c}`, text: c })),
      ]);
      const saved = await w.service.stop(s.id);

      // R141: an untested skill is not offered to the planner; once its test run worked it is
      assert.deepEqual(await w.abilities("http://maps.test:8080"), []);
      await w.service.markTest(saved.skill!.id, { status: "working", at: new Date().toISOString() });
      const expected = [{ name: "Go to [place]", inputs: ["place"], goal: "Go to [place]" }];
      assert.deepEqual(await w.abilities("http://maps.test:8080"), expected);
      assert.deepEqual(await nodeLearnAbilities("http://maps.test:8080"), expected);
    } finally {
      w.close();
    }
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

// ---- merged from wire_learn_prune.test.ts ---------------------------------------------------------
// R113g (F10): the two Watch/Learn maps that grew for the whole life of the node are now capped (oldest goes first),
// and an add-on tab's page title is forgotten once the tab is gone.

test("setCapped keeps the newest entries and never grows past the cap", () => {
  const m = new Map<string, number>();
  for (let i = 0; i < 25; i++) setCapped(m, `k${i}`, i, 10);
  assert.equal(m.size, 10);
  assert.deepEqual([...m.keys()], Array.from({ length: 10 }, (_, i) => `k${i + 15}`));
});

test("setCapped: writing a key again makes it the newest, so it is not the next one dropped", () => {
  const m = new Map<string, number>();
  setCapped(m, "a", 1, 3);
  setCapped(m, "b", 2, 3);
  setCapped(m, "c", 3, 3);
  setCapped(m, "a", 10, 3);
  setCapped(m, "d", 4, 3);
  assert.deepEqual([...m.entries()], [["c", 3], ["a", 10], ["d", 4]]);
});

test("forgetClosedTitles drops titles of tabs that are no longer listed, keeps the open ones", () => {
  const m = new Map([["x-1", "Inbox"], ["x-2", "Docs"], ["x-3", "Chat"]]);
  forgetClosedTitles(m, [{ pane_id: "x-2" }, { pane_id: "x-9" }]);
  assert.deepEqual([...m.keys()], ["x-2"]);
});

test("the caps are real numbers big enough for a working day", () => {
  assert.ok(EXT_TITLES_CAP >= 50 && EXT_TITLES_CAP <= 1000);
  assert.ok(ENDED_CAP >= 50 && ENDED_CAP <= 1000);
});

// ---- merged from wire_learn_r113k.test.ts ---------------------------------------------------------
// R113k (Kheira v1.0.7): a Learn / Watch approval runs out after 15 minutes; the agent is told "ran out of time" (not a no) and nothing is recorded.

const MIN = 60_000;

function fakeClock() {
  let t = Date.parse("2026-12-05T10:00:00.000Z");
  const timers: Array<{ at: number; fn: () => void; live: boolean }> = [];
  return {
    now: () => new Date(t),
    timer: (fn: () => void, ms: number) => {
      const e = { at: t + ms, fn, live: true };
      timers.push(e);
      return () => void (e.live = false);
    },
    advance(ms: number) {
      const to = t + ms;
      for (const e of timers.filter((x) => x.live && x.at <= to).sort((a, b) => a.at - b.at)) {
        t = Math.max(t, e.at);
        e.live = false;
        e.fn();
      }
      t = to;
    },
  };
}

test("a Learn API approval nobody answers runs out at 15 minutes: refused, told 'ran out of time', not the owner's no", async () => {
  const clock = fakeClock();
  const ra = createRunApprovals(clock.now);
  limitRunApprovals(ra, { now: clock.now, timer: clock.timer });
  const approve = apiLearnApprove(ra, { minion: "effibit01", mission: () => "m1" });
  const asked = approve({ pane_id: "p1", what: "Learn the Orders API" } as never);
  clock.advance(15 * MIN - 1000);
  assert.equal(ra.pending().length, 1, "still waiting at 14:59");
  clock.advance(1000);
  const out = await asked;
  assert.equal(out.approved, false);
  assert.equal(out.message, RAN_OUT_MESSAGE);
  assert.match(out.message ?? "", /ran out of time/);
  assert.match(out.message ?? "", /not a no/);
  assert.equal(ra.pending().length, 0, "the card is closed");
});

test("a Learn API approval the owner denies keeps the owner's no wording", async () => {
  const clock = fakeClock();
  const ra = createRunApprovals(clock.now);
  limitRunApprovals(ra, { now: clock.now, timer: clock.timer });
  const approve = apiLearnApprove(ra, { minion: "effibit01", mission: () => "m1" });
  const asked = approve({ pane_id: "p1", what: "Learn the Orders API" } as never);
  ra.decide("run:1", "deny", "sam");
  const out = await asked;
  assert.match(out.message ?? "", /did not approve/);
  assert.doesNotMatch(out.message ?? "", /ran out of time/);
});

// ---- merged from wire_learn_r141.test.ts ----------------------------------------------------------
// R141 (CHANGELOG R141): on the node, (2) a skill saved into the skills folder is test-run right away and becomes "working" only when its
// run works (a skill that could change data is only marked, never clicked); (4) "delete all learned skills" from Agent Chat (app_learn
// delete_all) asks the owner on a card, writes the backup first, then deletes; a "no" deletes nothing. The fake app pane and setup are
// those of wire_learn_checkup.test.ts (the REAL pane driver snapshot shape); the real LearnService, skills store and approvals.
{
  const ORIGIN = "http://gev.test:8080";

  const tgt = (name: string) => ({ role: "button", name, point: { x: 10, y: 10 }, vw: 1280, vh: 720 });

  const click = (name: string): LearnStep => ({ kind: "click", target: tgt(name) });

  const nap = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

  function fakeApp() {
    const scope = { paneId: "p1", leaseId: "l1", frameId: "main", documentGeneration: 1 };
    const store = new RefStore();
    const st = { open: false, clicks: [] as string[], navigated: [] as string[] };
    let last: Array<{ ref: string; name: string }> = [];
    const names = (): string[] => ["DATA LAYERS", "Help", "Save settings", ...(st.open ? ["Weather"] : [])];
    const driver = {
      snapshot: async () => {
        const nodes = names().map((n, i): SnapshotElementInput => ({ backendDOMNodeId: i + 1, role: "button", name: n, box: { x: 10 + i * 70, y: 10, w: 60, h: 30 } }));
        const minted = store.replace(scope, nodes);
        if (!minted.ok) throw new Error("no refs");
        const snap = renderSnapshot({ url: `${ORIGIN}/map`, title: "Flights app", viewport: { w: 1280, h: 720 }, nodes, headings: [], text: "" }, minted.refs, scope);
        last = snap.refs.map((r) => ({ ref: r.ref, name: r.name }));
        return snap;
      },
    };
    const actor = {
      driver,
      act: async (req: unknown): Promise<{ ok: boolean; result?: string; summary: string }> => {
        const r = req as Record<string, unknown>;
        if (r["kind"] === "navigate") {
          st.navigated.push(String(r["url"]));
          st.open = false;
          return { ok: true, result: "ok", summary: "opened" };
        }
        if (r["kind"] !== "click") return { ok: true, result: "ok", summary: "done" };
        if (last.length === 0) await driver.snapshot();
        const hit = last.find((x) => (r["ref"] ? x.ref === r["ref"] : x.name === r["text"]));
        if (!hit) return { ok: false, result: "failed", summary: "not found" };
        st.clicks.push(hit.name);
        if (hit.name === "DATA LAYERS") st.open = !st.open;
        return { ok: true, result: "ok", summary: `clicked ${hit.name}` };
      },
    };
    const page = { send: async (): Promise<unknown> => ({}), on: (): (() => void) => () => undefined };
    const ctl: LearnPaneController = {
      list: (agent) => (agent && agent !== "coder" ? [] : [{ pane_id: "p1", title: "Flights app", app: ORIGIN, agent_id: "coder", source: "owner_open_app", in_canvas: "main" }]),
      get: (id) => (id === "p1" ? { app: ORIGIN, actor, page } : undefined),
    };
    return { ctl, st };
  }

  function setup(o: { newSkillTestMs?: number } = {}) {
    delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
    const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-r141-"));
    const pane = fakeApp();
    const approvals = createRunApprovals();
    const w = createLearnWiring({ controller: pane.ctl, downloadWaitMs: 5, stateDir: state, append: async () => {}, settleMs: 0, approvals, mode: () => "advisor", machine: () => "effibit01", closePollMs: 20, newSkillTestMs: o.newSkillTestMs ?? 0, agentApprovalWaitMs: 5_000 })!;
    assert.ok(w);
    const put = (name: string, steps: LearnStep[]): string => {
      const app = { name: "Flights app", origin: ORIGIN };
      const data: LearnedSkillData = { v: 1, app, name, start_url: `${ORIGIN}/map`, steps, goal: deriveGoal(name, steps) };
      const id = skillId(app, name);
      fs.mkdirSync(path.join(state, "skills", id), { recursive: true });
      fs.writeFileSync(path.join(state, "skills", id, "SKILL.md"), buildSkillText(data));
      return id;
    };
    const read = (id: string): string => fs.readFileSync(path.join(state, "skills", id, "SKILL.md"), "utf8");
    return { pane, w, state, put, read, approvals, exists: (id: string) => fs.existsSync(path.join(state, "skills", id, "SKILL.md")) };
  }

  test("R141: a skill saved into the folder is test-run right away on the app's pane: working when it works; a risky one is only marked", async () => {
    const t = setup({ newSkillTestMs: 20 });
    try {
      const help = t.put("show help", [click("Help")]);
      const unsafe = t.put("save my settings", [click("DATA LAYERS"), click("Save settings")]);
      for (let i = 0; i < 300 && !/^Test run: working/m.test(t.read(help)); i++) await nap(20);
      assert.match(t.read(help), /^Test run: working/m);
      for (let i = 0; i < 100 && !/may change data/.test(t.read(unsafe)); i++) await nap(20);
      assert.match(t.read(unsafe), /^Test run: untested: may change data/m);
      assert.equal(t.pane.st.clicks.includes("Save settings"), false, "the risky skill was never run");
    } finally {
      t.w.close();
      fs.rmSync(t.state, { recursive: true, force: true });
    }
  });

  test("R141: 'delete all learned skills' from Agent Chat asks the owner first; yes writes the backup then deletes, no deletes nothing", async () => {
    const t = setup();
    try {
      const help = t.put("show help", [click("Help")]);
      const layers = t.put("open data layers", [click("DATA LAYERS")]);
      assert.deepEqual(decodeLearnHint(hint({ delete_all: true, scope: "here" })).hint, { delete_all: true, scope: "here" });
      // the owner says no
      const no = agentLearn({ action: "start", agent_id: "coder", pane_id: "*", app_name: hint({ delete_all: true }) }) as Promise<{ deleted: string[]; message: string }>;
      for (let i = 0; i < 200 && t.approvals.pending().length < 1; i++) await nap(5);
      const card = t.approvals.pending()[0]!;
      assert.match(card.what, /Delete all 2 learned skills on every machine\? A backup of every one is written first/);
      t.approvals.decide(card.id, "deny", "owner");
      assert.match((await no).message, /said no, so no skill was deleted/);
      assert.ok(t.exists(help) && t.exists(layers));
      // the owner says yes
      const yes = agentLearn({ action: "start", agent_id: "coder", pane_id: "*", app_name: hint({ delete_all: true }) }) as Promise<{ deleted: string[]; backup: string; message: string }>;
      for (let i = 0; i < 200 && t.approvals.pending().length < 1; i++) await nap(5);
      t.approvals.decide(t.approvals.pending()[0]!.id, "approve", "owner");
      const r = await yes;
      assert.deepEqual(r.deleted.sort(), [help, layers].sort());
      assert.ok(!t.exists(help) && !t.exists(layers), "no learned skill is left");
      assert.ok(fs.existsSync(path.join(r.backup, "skills", help, "SKILL.md")), "the backup holds each skill's folder");
      assert.ok(r.backup.startsWith(path.join(t.state, "learned-skills-backup")));
      assert.match(r.message, /deleted 2 learned skills/);
      // nothing left: no card
      const none = (await agentLearn({ action: "start", agent_id: "coder", pane_id: "*", app_name: hint({ delete_all: true }) })) as { message: string };
      assert.match(none.message, /no learned skills to delete/);
      assert.equal(t.approvals.pending().length, 0);
    } finally {
      t.w.close();
      fs.rmSync(t.state, { recursive: true, force: true });
    }
  });
}

// ---- merged from wire_learn_steps.test.ts ---------------------------------------------------------
// R112d (Kheira v1.0.4): what the mission runner gets from this node's learning service to run a planned once step: run a learned skill by
// name with its inputs, look at the page structure (names and on/off states, never pixels), and the planner's skill card with test status.
{
  const APP = "http://maps.test:8080";

  test("R112d: nodeStepPort runs a learned skill with its inputs, looks at the page, and the skill card says its status", async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "trellis-wire-steps-"));
    try {
      const typed: string[] = [];
      const view = {
        url: `${APP}/world`,
        title: "World map",
        viewport: { w: 1280, h: 800 },
        refs: [
          { ref: "e1", role: "textbox", name: "Search", box: { x: 100, y: 20, w: 140, h: 30 } },
          { ref: "e2", role: "switch", name: "Live Flights", checked: true },
          { ref: "e3", role: "switch", name: "Weather", checked: false },
          { ref: "e4", role: "textbox", name: "Password", sensitive: true },
        ],
      };
      const ctl: LearnPaneController = {
        list: () => [{ pane_id: "p1", app: "World map", url: `${APP}/world` }],
        get: (id) =>
          id === "p1"
            ? {
                app: APP,
                actor: {
                  driver: { snapshot: async () => view },
                  act: async (req) => {
                    const r = req as { kind?: string; text?: string };
                    if (r.kind === "type" && typeof r.text === "string") typed.push(r.text);
                    return { ok: true, summary: "typed" };
                  },
                },
                page: { send: async () => ({}) },
              }
            : undefined,
      };
      const w = createLearnWiring({ controller: ctl, stateDir: dir, append: async () => {}, settleMs: 0, approvals: createRunApprovals(), mode: () => "advisor", machine: () => "test", closePollMs: 20 })!;
      assert.ok(w);
      try {
        const s = await w.service.start({ name: "Go to Changi", pane_id: "p1" });
        await w.service.events(s.id, [
          { type: "down", x: 150, y: 35, button: "left", clicks: 1 },
          ...Array.from("Changi").map((c) => ({ type: "key_down" as const, key: c, code: `Key${c}`, text: c })),
        ]);
        await w.service.stop(s.id);
        typed.length = 0;

        const port = nodeStepPort();
        const res = await port.runSkill!({ pane_id: "p1", name: "Go to [place]", inputs: { place: "Tokyo" } });
        assert.equal(res.status, "done");
        assert.deepEqual(typed, ["Tokyo"], "the blank was filled with the step's input");

        const page = await port.look("p1");
        assert.ok(page.includes('page "World map"'));
        assert.ok(page.includes('switch "Live Flights" [on]'));
        assert.ok(page.includes('switch "Weather" [off]'));
        assert.ok(page.includes('textbox "Search"'));
        assert.ok(!page.some((l) => /Password/.test(l)), "a password field is never read out");

        const card = await nodeLearnSkillCard(APP);
        assert.equal(card.length, 1);
        assert.equal(card[0]!.name, "Go to [place]");
        assert.deepEqual(card[0]!.inputs, ["place"]);
        assert.ok(["working", "not_working", "untested"].includes(card[0]!.status));
        assert.deepEqual(await nodeLearnSkillCard("http://other.test"), []);
      } finally {
        w.close();
      }
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  test("R112d: with no learning service on the node, the step port cannot run a skill and sees an empty page", async () => {
    const port = nodeStepPort();
    await assert.rejects(() => port.runSkill!({ pane_id: "p1", name: "x", inputs: {} }), /learning service is not running/);
    assert.deepEqual(await port.look("p1"), []);
    assert.deepEqual(await nodeLearnSkillCard(), []);
  });
}

test("originOf handles http, https, 'null' and bad URLs; sameOrigin matches non-opaque origins", () => {
  assert.equal(originOf("http://maps.test:8080/world?x=1"), "http://maps.test:8080");
  assert.equal(originOf("https://mail.example/inbox#top"), "https://mail.example");
  assert.equal(originOf("about:blank"), null);
  assert.equal(originOf("file:///etc/hosts"), null);
  assert.equal(originOf("data:text/plain,hi"), null);
  assert.equal(originOf("null"), null);
  assert.equal(originOf("not a url"), null);
  assert.equal(originOf(""), null);

  assert.equal(sameOrigin("https://mail.example/a", "https://mail.example/b"), true);
  assert.equal(sameOrigin("https://mail.example/a", "http://mail.example/a"), false);
  assert.equal(sameOrigin("about:blank", "about:blank"), false);
  assert.equal(sameOrigin("not-a-url", "not-a-url"), false);
});

test("askOwner returns true on approve, false on deny, and cancels on timeout (fake clock) or abort", async (t) => {
  const approvals = createRunApprovals();
  const p1 = askOwner(approvals, { tag: "t-approve", what: "Approve?", waitMs: 5_000 });
  const [r1] = approvals.pending();
  assert.ok(r1);
  assert.equal(approvals.decide(r1.id, "approve", "owner"), true);
  assert.equal(await p1, true);

  const p2 = askOwner(approvals, { tag: "t-deny", what: "Deny?", waitMs: 5_000 });
  const [r2] = approvals.pending();
  assert.ok(r2);
  assert.equal(approvals.decide(r2.id, "deny", "owner"), true);
  assert.equal(await p2, false);

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const p3 = askOwner(approvals, { tag: "t-timeout", what: "Wait?", waitMs: 1_000 });
  const [r3] = approvals.pending();
  assert.ok(r3);
  t.mock.timers.tick(1_000);
  assert.equal(await p3, false);
  assert.equal(approvals.pending().length, 0);
  assert.equal(approvals.get(r3.id)?.state, "cancelled");
  assert.equal(approvals.decide(r3.id, "approve", "owner"), false);
  t.mock.timers.reset();

  const ac = new AbortController();
  const p4 = askOwner(approvals, { tag: "t-abort", what: "Abort?", signal: ac.signal });
  const [r4] = approvals.pending();
  assert.ok(r4);
  ac.abort();
  assert.equal(await p4, false);
  assert.equal(approvals.pending().length, 0);
  assert.equal(approvals.get(r4.id)?.state, "cancelled");
});

test("learnPanePort maps space key to code Space and preserves other keys", async () => {
  const sent: Array<{ method: string; params: Record<string, unknown> }> = [];
  const port = learnPanePort({
    list: () => [{ pane_id: "p1", title: "App" }],
    get: () => ({
      app: "http://maps.test:8080",
      actor: { driver: { snapshot: async () => ({ url: "http://maps.test:8080", title: "App", viewport: { w: 1, h: 1 }, refs: [] }) }, act: async () => ({ ok: true, summary: "ok" }) },
      page: { send: async (method, params = {}) => void sent.push({ method, params }) },
    }),
  });
  assert.deepEqual(await port.exec("p1", { kind: "key", key: " " }, "owner"), { ok: true });
  assert.deepEqual(await port.exec("p1", { kind: "key", key: "Enter" }, "owner"), { ok: true });
  const codes = sent.filter((c) => c.method === "Input.dispatchKeyEvent" && c.params["type"] === "keyDown").map((c) => c.params["code"]);
  assert.deepEqual(codes, ["Space", "Enter"]);
});

// N16a: close() runs one disposer list. Every module it holds (the exploring open guard, the add-on Learn handler, a mission step still
// followed, the repair hooks) is let go exactly once, and a second close() changes nothing.
test("N16a: close() disposes every module exactly once (spy), a second close() does nothing", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "learn-n16a-"));
  const ext = createFakeExt();
  const setHandler = ext.service.setLearnHandler;
  const handlerCalls: Array<"set" | "clear"> = [];
  ext.service.setLearnHandler = (h: unknown) => {
    handlerCalls.push(h ? "set" : "clear");
    setHandler(h);
  };
  const actor = {
    driver: { snapshot: async () => ({ url: `${APP}/shop`, title: "Shop", viewport: { w: 1280, h: 720 }, refs: ELS }) },
    act: async () => ({ ok: true, result: "ok", summary: "done" }),
  };
  const ownAct = actor.act;
  const ownSnap = actor.driver.snapshot;
  const rawOpen = async (): Promise<unknown> => ({});
  const ctl: LearnPaneController = {
    list: () => [{ pane_id: "p1", app: "Shop", url: `${APP}/shop` }],
    get: (id) => (id === "p1" ? { app: APP, actor, page: { send: async () => ({}) } } : undefined),
    open: rawOpen,
  };
  const w = createLearnWiring({ controller: ctl, browserExt: ext.service as never, stateDir: dir, append: async () => {}, settleMs: 0, approvals: createRunApprovals(), mode: () => "operator", machine: () => "test" })!;
  try {
    assert.notEqual(ctl.open, rawOpen, "while the wiring lives, exploring guards the pane open");
    assert.deepEqual(handlerCalls, ["set"]);
    const token = await w.stepLearn.begin("p1", "Find a shoe");
    assert.ok(token, "the step is followed");
    assert.notEqual(actor.act, ownAct);
    w.close();
    w.close();
    assert.equal(ctl.open, rawOpen, "the open guard is gone");
    assert.deepEqual(handlerCalls, ["set", "clear"], "the add-on Learn handler is cleared exactly once");
    assert.equal(actor.act, ownAct, "a step still followed at close is let go: the pane's own act is back");
    assert.equal(actor.driver.snapshot, ownSnap);
  } finally {
    w.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("N16a: the repair hooks let a followed pane go once: its own act is back and the repair is stopped once", async () => {
  const stopped: string[] = [];
  const actor = { driver: { snapshot: async () => ({ url: APP, title: "Shop", refs: [] }) }, act: async () => ({ ok: true, summary: "done" }) };
  const ownAct = actor.act;
  const ctl = { get: (id: string) => (id === "p1" ? { app: APP, actor } : undefined) } as unknown as LearnPaneController;
  const repair = createRepairHooks({ ctl, ext: null, service: { repairing: () => "s1", stopRepair: (id: string) => void stopped.push(id), repairAct: async () => undefined } as never });
  repair.api.hook("p1");
  repair.api.hook("p1"); // already followed: no second wrap
  assert.notEqual(actor.act, ownAct);
  repair.dispose();
  repair.dispose();
  assert.equal(actor.act, ownAct);
  assert.deepEqual(stopped, ["p1"]);
});

test("N16c: createRepairHooks uses actor.use, disposes in before() when repairing() turns off, and never swaps actor.act", async () => {
  type Outcome = { ok: boolean; summary: string };
  const interceptors: Array<ActInterceptor<unknown, Outcome, unknown>> = [];
  let registered = 0;
  let disposed = 0;
  let befores = 0;
  const active = () => interceptors.length;
  const rawAct = async (): Promise<Outcome> => ({ ok: true, summary: "done" });
  const actor = {
    driver: {
      snapshot: async () => ({ url: APP, title: "Shop", viewport: { w: 1280, h: 720 }, refs: ELS }),
    },
    use(i: ActInterceptor<unknown, Outcome, unknown>): () => void {
      interceptors.push(i);
      registered++;
      let live = true;
      return () => {
        if (!live) return;
        live = false;
        const idx = interceptors.indexOf(i);
        if (idx >= 0) interceptors.splice(idx, 1);
        disposed++;
      };
    },
    async act(request: unknown, opts: { intent?: string; signal?: AbortSignal } = {}): Promise<Outcome> {
      const call = { request, opts, act: () => rawAct() };
      const passed: Array<ActInterceptor<unknown, Outcome, unknown>> = [];
      let out: Outcome | undefined;
      for (const i of [...interceptors]) {
        befores++;
        const r = await i.before?.(call);
        if (r) {
          out = r;
          break;
        }
        passed.push(i);
      }
      out ??= await rawAct();
      for (const i of passed.reverse()) out = (await i.after?.(call, out)) ?? out;
      return out;
    },
  };
  const ownAct = actor.act;
  const ctl = { get: (id: string) => (id === "p1" ? { app: APP, actor } : undefined) } as unknown as LearnPaneController;
  let on = true;
  let repaired = 0;
  const stopped: string[] = [];
  const repair = createRepairHooks({
    ctl,
    ext: null,
    service: {
      repairing: () => (on ? "s1" : undefined),
      stopRepair: (id: string) => void stopped.push(id),
      repairAct: async () => (repaired++, undefined),
    } as never,
  });
  repair.api.hook("p1");
  repair.api.hook("p1");
  assert.equal(registered, 1);
  assert.equal(active(), 1);
  assert.equal(actor.act, ownAct);
  await actor.act({ kind: "click", ref: "e1" });
  assert.equal(repaired, 1);
  assert.equal(active(), 1);
  assert.equal(befores, 1);
  on = false;
  await actor.act({ kind: "click", ref: "e1" });
  assert.equal(active(), 0);
  assert.equal(disposed, 1);
  assert.deepEqual(stopped, ["p1"]);
  assert.equal(repaired, 1);
  assert.equal(befores, 2);
  await actor.act({ kind: "click", ref: "e1" });
  assert.equal(befores, 2);
  repair.dispose();
  assert.deepEqual(stopped, ["p1"]);
});

test("N16a: step learning is busy only while it follows a step, and lets a followed pane go once at dispose", async () => {
  let restored = 0;
  const step = createStepLearning({
    ctl: { get: () => ({}) } as never,
    ext: null,
    service: { recordingOn: () => false, repairing: () => undefined, start: async () => ({ id: "s1" }) } as never,
    api: { status: () => ({ learning: false }) } as never,
    panes: { app: () => ({ name: "Shop", origin: APP }) } as never,
    watches: new Map(),
    hookActor: () => () => void restored++,
    nameTaken: async () => false,
    hookRepair: () => {},
    now: () => 0,
  });
  assert.equal(step.busy(), false);
  assert.ok(await step.api.begin("p1", "Find a shoe"));
  assert.equal(await step.api.begin("p1", "Find a shoe"), undefined, "a pane already followed is not followed twice");
  assert.equal(step.busy(), true);
  step.dispose();
  step.dispose();
  assert.equal(restored, 1);
  assert.equal(step.busy(), false);
});

test("N16a: the explore port refuses an exploring agent a second pane, lets the owner's Open app through, and puts an inherited open back", async () => {
  class Ctl {
    list() {
      return [];
    }
    get() {
      return undefined;
    }
    async open(params: Record<string, unknown>) {
      return { opened: params["agentId"] };
    }
  }
  const ctl = new Ctl() as unknown as LearnPaneController;
  const watches = new Map([["p1", { paneId: "p1", explore: true, agents: new Set(["coder"]), app: { name: "Shop", origin: APP } }]]);
  const port = createExplorePort({ ctl, watches } as unknown as Parameters<typeof createExplorePort>[0]);
  assert.ok(Object.prototype.hasOwnProperty.call(ctl, "open"), "the guard sits on the controller while the port lives");
  await assert.rejects(ctl.open!({ agentId: "coder" }), (e: Error & { code?: string }) => e.code === "E_FORBIDDEN" && /exploring Shop/.test(e.message));
  assert.deepEqual(await ctl.open!({ agentId: "coder", stamp: { source: "owner_open_app" } }), { opened: "coder" });
  assert.deepEqual(await ctl.open!({ agentId: "writer" }), { opened: "writer" });
  port.dispose();
  assert.equal(Object.prototype.hasOwnProperty.call(ctl, "open"), false, "the prototype's own open is back");
  assert.deepEqual(await ctl.open!({ agentId: "coder" }), { opened: "coder" });
});

test("wire_learn keeps every name it exported before the N16b split (the explore-score bench imports some of them)", async () => {
  const wl: Record<string, unknown> = await import("./wire_learn.ts");
  for (const name of ["wireExploreReach", "keepExploredReads", "actorPanePort", "versionSniffer", "awaitsArrivalTest", "readsOnlyCommand", "stagedSkillStore"]) {
    assert.equal(typeof wl[name], "function", `${name} is still exported from wire_learn.ts`);
  }
  for (const name of ["APP_NOT_OPEN", "LEARN_HINT_PREFIX", "SKILL_TEST_AGENT"]) assert.ok(name in wl, `${name} is still exported from wire_learn.ts`);
  // bench/explore-score/run-explore.mjs destructures these from wire_learn.ts
  const bench = fs.readFileSync(new URL("../../../../bench/explore-score/run-explore.mjs", import.meta.url), "utf8");
  const names = /const \{([^}]*)\} = await imp\("aux-node\/src\/wire_learn\.ts"\)/.exec(bench)![1]!.split(",").map((n) => n.trim());
  for (const name of names) assert.equal(typeof wl[name], "function", `run-explore.mjs needs ${name} from wire_learn.ts`);
});
