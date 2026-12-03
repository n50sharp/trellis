// R72 wire_learn: the learn service on a real skills store (temp dir) and a fake pane controller.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { SkillStore, driversForApp, parseSkillText } from "@trellis/skills";
import http from "node:http";
import net from "node:net";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { runApprovalKind, runApprovalMessage } from "../../mission/src/assist/approvals.ts";
import { startPaneSocket, type PaneRpcController } from "./panes.ts";
import { startServices } from "./wire_services.ts";
import { agentLearn, createLearnWiring, learnPanePort, nodeLearnHttp, type LearnPaneController } from "./wire_learn.ts";
import { PaneController } from "../../pane/src/index.ts";
import { fakeCore } from "../../pane/src/controller/fake.ts";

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
  assert.equal(what, "Record this app's data calls on World map, effibit01, for up to 10 minutes. Records the request addresses, their shape and sample answers, with secrets removed. Stop any time.");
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
    assert.equal(no.json.error.message, "Learning needs Apprentice mode. Switch to Apprentice on the overlord?");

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
  assert.match(what, /on World map, effibit01, for up to 10 minutes/);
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
    assert.match(what, /on World map, effibit01, for up to 10 minutes/);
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
  let handler: {
    status(paneId: string): Promise<Record<string, unknown>> | Record<string, unknown>;
    startApi(paneId: string, appName?: string): Promise<Record<string, unknown>>;
    stopApi(paneId: string): Promise<Record<string, unknown>>;
    startRec(paneId: string, name: string, appName?: string): Promise<Record<string, unknown>>;
    stopRec(paneId: string, save?: boolean): Promise<Record<string, unknown>>;
    decideApproval(id: string, decision: "approve" | "deny"): boolean;
  } | null = null;

  const fakeExt = {
    isExtId: (id: string) => id.startsWith("x-"),
    list: () => [{ pane_id: "x-11", title: "Inbox", app: "Inbox", url: "https://mail.example/inbox" }],
    setLearnHandler: (h: typeof handler) => {
      handler = h;
    },
    startWatchMe: async () => {},
    stopWatchMe: async () => {},
    startNetCapture: async () => {},
    stopNetCapture: async () => ({ seen: 0, dropped: {}, calls: [] }),
    act: async () => ({ ok: true, result: "ok", summary: "done" }),
  };

  const w = createLearnWiring({
    controller: null,
    browserExt: fakeExt as never,
    stateDir: state,
    append: async () => {},
    settleMs: 0,
    approvals,
    mode: () => "advisor",
    machine: () => "ryzen",
  })!;
  assert.ok(w);
  assert.ok(handler, "setLearnHandler was called");
  const h = handler!;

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
    assert.match(ap1.what, /Watch your steps and record this app's data calls on Inbox, ryzen, for up to 10 minutes/);
    assert.ok(ap1.task_id.startsWith("learn-rec:x-11:"), `expected task_id to start with learn-rec:x-11:, got ${ap1.task_id}`);
    assert.equal(runApprovalKind(ap1.task_id), "learn_api");
    assert.ok(runApprovalMessage(ap1).text.includes("It waits until you answer"));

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
