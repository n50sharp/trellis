// R117 (Kheira v1.0.6): reads captured while exploring become kept read operations,
// and R115 review fix: ObjectiveSurface.read is wired on explorePort.sweep.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { exploreClosing } from "../../mission/src/assist/explore_chat.ts";
import { createRunApprovals, runApprovals as nodeRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { SHARED_SKILLS_ENV } from "@trellis/skills";
import { RefStore, renderSnapshot, type SnapshotElementInput } from "../../pane/src/driver/snapshot.ts";
import { setNodeLearnedOps } from "../../pane/src/controller/app_ops.ts";
import type { OpFetch } from "../../pane/src/driver/op_call.ts";
import { learnedOpsFromSkills } from "./panes.ts";
import { sharedSkillsDir } from "./skills_home.ts";
import { createLearnWiring, nodeExploreSession, type LearnPaneController } from "./wire_learn.ts";
import { startServices } from "./wire_services.ts";
import { createAuxTurns } from "./wire_turns.ts";

const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));
const APP = "https://map.example.test";
const FEED = "https://quakes-feed.org/quakes.json";

function bigQuakesPayload(): string {
  const features = Array.from({ length: 2500 }, (_, i) => ({
    id: `q${i}`,
    mag: 4.5 + (i % 3),
    place: `Pacific Ridge sector ${i} offshore`,
    time: 1700000000000 + i * 1000,
  }));
  const body = JSON.stringify({ type: "FeatureCollection", features });
  assert.ok(Buffer.byteLength(body, "utf8") > 220_000, "test payload must exceed 200 KB cap");
  return body;
}

function fakeFeedApp(o: { manualFeed?: boolean } = {}) {
  const scope = { paneId: "p1", leaseId: "l1", frameId: "main", documentGeneration: 1 };
  const store = new RefStore();
  const nodes: SnapshotElementInput[] = [
    { backendDOMNodeId: 1, role: "button", name: "Earthquakes", pressed: false, box: { x: 10, y: 10, w: 90, h: 30 } },
    { backendDOMNodeId: 2, role: "button", name: "About", box: { x: 120, y: 10, w: 60, h: 30 } },
  ];
  const bigBody = bigQuakesPayload();
  let reqSeq = 0;
  let layerOn = false;
  const listeners = new Map<string, Set<(p: Record<string, unknown>) => void>>();
  const emit = (method: string, params: Record<string, unknown>) => {
    for (const fn of listeners.get(method) ?? []) fn(params);
  };
  const bodies = new Map<string, string>();
  const fireFetch = (url: string, body: string) => {
    const id = `r-${++reqSeq}`;
    bodies.set(id, body);
    emit("Network.requestWillBeSent", { requestId: id, type: "Fetch", request: { url, method: "GET", headers: {} } });
    emit("Network.responseReceived", { requestId: id, response: { status: 200, mimeType: "application/json", headers: {} } });
    emit("Network.loadingFinished", { requestId: id, encodedDataLength: Buffer.byteLength(body, "utf8") });
  };

  const page = {
    send: async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
      if (method === "Network.getResponseBody") {
        const body = bodies.get(String(params?.["requestId"] ?? "")) ?? "{}";
        return { body, base64Encoded: false };
      }
      if (method !== "Runtime.evaluate") return {};
      const e = String(params?.["expression"] ?? "");
      if (e.includes("getEntriesByType")) {
        return {
          result: {
            value: JSON.stringify({
              url: `${APP}/`,
              scripts: [],
              inlineScripts: ["fetch('/api/summary')"],
              addressKeys: [],
              storageKeys: [],
              globals: [],
              routes: ["/api/summary"],
            }),
          },
        };
      }
      const q = /const q = (\{.*\});/.exec(e);
      if (q) {
        const req = JSON.parse(q[1]!) as { url: string; method: string };
        const u = new URL(req.url, APP);
        if (u.pathname === "/openapi.json") {
          return {
            result: {
              value: {
                status: 200,
                text: JSON.stringify({
                  openapi: "3.0.0",
                  paths: { "/api/summary": { get: { summary: "Get quake summary" } } },
                }),
                headers: {},
              },
            },
          };
        }
        if (u.pathname === "/api/summary") {
          return { result: { value: { ok: true, status: 200, type: "application/json", url: u.href, redirected: false, truncated: false, text: JSON.stringify({ count: 12, region: "Pacific" }) } } };
        }
        return { result: { value: { status: 404, text: "", headers: {} } } };
      }
      return { result: { value: null } };
    },
    on: (method: string, handler: (p: Record<string, unknown>) => void): (() => void) => {
      let set = listeners.get(method);
      if (!set) listeners.set(method, (set = new Set()));
      set.add(handler);
      return () => set?.delete(handler);
    },
  };

  const actor = {
    driver: {
      snapshot: async () => {
        const minted = store.replace(scope, nodes);
        if (!minted.ok) throw new Error("no refs");
        return renderSnapshot(
          { url: `${APP}/${layerOn ? "?layer=quakes" : ""}`, title: "Quake Watch", viewport: { w: 1280, h: 720 }, nodes, headings: [], text: layerOn ? "Earthquakes active" : "" },
          minted.refs,
          scope,
        );
      },
    },
    act: async (req: Record<string, unknown>): Promise<{ ok: boolean; result?: string; summary: string }> => {
      const ref = String(req["ref"] ?? "");
      const name = String(req["name"] ?? "");
      if (name === "Earthquakes" || ref.includes("e1") || !layerOn) {
        layerOn = true;
        nodes[0] = { ...nodes[0]!, pressed: true };
        // R152: with manualFeed the test sends the feed request itself once the click is recorded (as a real page's request arrives after it);
        // before, the owner's per-host card held the first call until then, which these tests relied on without saying so
        if (!o.manualFeed) fireFetch(FEED, bigBody);
        return { ok: true, result: "ok", summary: "Clicked Earthquakes" };
      }
      return { ok: true, result: "ok", summary: "Clicked About" };
    },
  };

  const ctl: LearnPaneController = {
    list: () => [{ pane_id: "p1", title: "Quake Watch", app: APP, agent_id: "coder", source: "owner_open_app", in_canvas: "main" }],
    get: (id) => (id === "p1" ? { app: APP, actor, page } : undefined),
  };

  return { ctl, actor, firePoll: () => fireFetch(FEED, bigBody), fireUrl: (url: string, body: string) => fireFetch(url, body) };
}

test("R117: exploring a fake app whose layer polls a big outside feed keeps one trimmed read op linked to the layer switch, with no per-host card (R152)", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "learn-r117-"));
  const app = fakeFeedApp({ manualFeed: true });
  const approvals = createRunApprovals();
  const hostPrompts: string[] = [];
  const egressFetch: OpFetch = async (url) => {
    if (url === FEED) {
      return new Response(JSON.stringify({ type: "FeatureCollection", features: [{ id: "q0", mag: 4.5, place: "Pacific", time: 1700000000000 }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("not found", { status: 404 });
  };

  const proposals: Array<{ name: string; files: Array<{ path: string; content: string }> }> = [];
  const w = createLearnWiring({
    controller: app.ctl,
    downloadWaitMs: 5,
    stateDir,
    append: async () => {},
    settleMs: 0,
    approvals,
    mode: () => "advisor",
    machine: () => "testbox",
    closePollMs: 50,
    egressFetch,
    propose: async (c) => {
      proposals.push({ name: c.name, files: c.files });
      const skillDir = path.join(sharedSkillsDir(stateDir), c.name);
      for (const f of c.files) {
        fs.mkdirSync(path.dirname(path.join(skillDir, f.path)), { recursive: true });
        fs.writeFileSync(path.join(skillDir, f.path), f.content, "utf8");
      }
      return { ok: true, message: "Proposed.", proposal_id: "pr-1", via: "change_proposal" };
    },
  })!;
  assert.ok(w);
  const port = nodeExploreSession()!;

  try {
    const startP = port.start({ pane_id: "p1", minutes: 10, agent: "coder" });
    for (let i = 0; i < 100 && approvals.pending().length < 1; i++) await tick();
    assert.ok(approvals.decide(approvals.pending()[0]!.id, "approve", "owner"));
    const st = await startP;

    // Step 0: look and click Earthquakes (starts polling the big outside feed)
    const snap1 = (await app.ctl.get("p1")!.actor.driver.snapshot()) as { refs: Array<{ ref: string; name: string }> };
    const quakeRef = snap1.refs.find((r) => r.name === "Earthquakes")!.ref;
    const aboutRef = snap1.refs.find((r) => r.name === "About")!.ref;
    const r1 = await app.ctl.get("p1")!.actor.act({ kind: "click", ref: quakeRef });
    assert.equal(r1.ok, true, `act failed: ${r1.summary}`);
    // R152: the one explore card covers the public data the app itself loads: no card for the outside feed host
    await tick(20);
    app.firePoll();
    await tick(40);
    assert.equal(approvals.pending().find((p) => p.what.includes("quakes-feed.org")), undefined, "no card for quakes-feed.org");

    // Step 1: click About, then timer polls the outside feed twice more
    await app.ctl.get("p1")!.actor.act({ kind: "click", ref: aboutRef });
    app.firePoll();
    await tick(10);
    app.firePoll();
    await tick(20);

    // No second approval card for feed.example.test
    assert.equal(approvals.pending().length, 0);
    assert.equal(hostPrompts.length, 0, "no per-host card at all (R152)");

    const end = await port.finish(st.session_id);
    assert.ok(end.ops && end.ops.kept.length === 1, `expected 1 kept read op, got ${JSON.stringify(end.ops)}`);
    assert.match(end.ops.kept[0]!.control ?? "", /Earthquakes/i);
    assert.equal(proposals.length, 1, "expected T1 propose to be called");

    // Usable by plans and watches via learnedOpsFromSkills
    const loader = learnedOpsFromSkills({ skillsDir: sharedSkillsDir(stateDir), egressFetch });
    await loader.refresh();
    const ops = loader.ops(APP);
    assert.equal(ops.length, 1, "kept read op should be loaded for plans and watches");
    assert.equal(ops[0]!.auth, "none");
    assert.ok(ops[0]!.response?.extract && typeof ops[0]!.response.extract === "object", "trimmed read op should keep field list");

    // Closing message reports the kept read operation and savedMessage
    const closing = exploreClosing(st.app, end);
    assert.match(closing, /one read operation/i);
    assert.ok(closing.includes(end.ops.kept[0]!.title));
    assert.ok(closing.includes("Proposed."));
    assert.doesNotMatch(closing, /keep, drop, or rename/i);
  } finally {
    w.close();
  }
});

test("R115 review fix: explorePort.sweep wires ObjectiveSurface.read so safe API reads produce a data done-check", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "learn-r115-read-"));
  const app = fakeFeedApp();
  const approvals = createRunApprovals();
  const w = createLearnWiring({
    controller: app.ctl,
    downloadWaitMs: 5,
    stateDir,
    append: async () => {},
    settleMs: 0,
    approvals,
    mode: () => "advisor",
    machine: () => "testbox",
    closePollMs: 50,
  })!;
  const port = nodeExploreSession()!;

  try {
    const startP = port.start({ pane_id: "p1", minutes: 10, agent: "coder" });
    for (let i = 0; i < 100 && approvals.pending().length < 1; i++) await tick();
    assert.ok(approvals.decide(approvals.pending()[0]!.id, "approve", "owner"));
    const st = await startP;

    const sweep = await port.sweep!(st.session_id, 10_000);
    assert.ok(sweep.saved.length >= 1);
    const all = await w.service.listWithData();
    const dataSkill = all.find((s) => s.data.goal?.check?.kind === "data");
    assert.ok(dataSkill, "expected a skill with a data done-check from ObjectiveSurface.read");
  } finally {
    w.close();
  }
});

test("R117: startServices with nodeLearnedOps egressFetch + proposeChange saves outside-feed op through proposeChange and merges on a second explore", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "learn-r117-svc-"));
  const stateDir = path.join(dir, "state");
  const FEED2 = "https://alerts-feed.org/alerts.json";
  const app = fakeFeedApp({ manualFeed: true });
  nodeRunApprovals.setMissionMode("m-r117-svc", "advisor");
  const proposals: Array<{ name: string; files: Array<{ path: string; content: string }> }> = [];
  const egressFetch: OpFetch = async (url) => {
    if (url === FEED) {
      return new Response(JSON.stringify({ type: "FeatureCollection", features: [{ id: "q0", mag: 4.5, place: "Pacific", time: 1700000000000 }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url === FEED2) {
      return new Response(JSON.stringify({ alerts: [{ id: "a1", level: "info" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("not found", { status: 404 });
  };
  const proposeChange = async (c: { name: string; files: Array<{ path: string; content: string }> }) => {
    proposals.push({ name: c.name, files: c.files });
    // Simulate T1 approval adopting the skill into sharedSkillsDir so the second explore sees it via existing()
    const skillDir = path.join(sharedSkillsDir(stateDir), c.name);
    for (const f of c.files) {
      fs.mkdirSync(path.dirname(path.join(skillDir, f.path)), { recursive: true });
      fs.writeFileSync(path.join(skillDir, f.path), f.content, "utf8");
    }
    return { ok: true, message: "Sent for the usual check.", proposal_id: `pr-${proposals.length}`, via: "change_proposal" as const };
  };

  const prevShared = process.env[SHARED_SKILLS_ENV];
  setNodeLearnedOps({ ops: () => [], egressFetch });
  const services = await startServices({
    core: { ledgerAppend: async () => {}, invoke: async () => ({ local: false, fleet: false }) } as never,
    stateDir,
    paneController: app.ctl as never,
    machine: () => "testbox",
    learnSleep: async () => {},
    proposeChange,
    connectTurns: () => createAuxTurns({ call: async () => ({}), onNotification: () => {} } as never),
  });
  const port = nodeExploreSession()!;
  assert.ok(port);

  try {
    // First explore: captures FEED and saves via proposeChange
    const start1P = port.start({ pane_id: "p1", minutes: 10, agent: "coder" });
    for (let i = 0; i < 100 && nodeRunApprovals.pending().length < 1; i++) await tick();
    assert.ok(nodeRunApprovals.decide(nodeRunApprovals.pending()[0]!.id, "approve", "owner"));
    const st1 = await start1P;
    const snap1 = (await app.ctl.get("p1")!.actor.driver.snapshot()) as { refs: Array<{ ref: string; name: string }> };
    const quakeRef = snap1.refs.find((r) => r.name === "Earthquakes")!.ref;
    await app.ctl.get("p1")!.actor.act({ kind: "click", ref: quakeRef });
    await tick(20);
    app.firePoll();
    await tick(40); // R152: the outside feed host asks no card of its own
    assert.equal(nodeRunApprovals.pending().find((p) => p.what.includes("quakes-feed.org")), undefined);
    const end1 = await port.finish(st1.session_id);
    assert.equal(end1.ops?.kept.length, 1);
    assert.equal(proposals.length, 1);
    const md1 = proposals[0]!.files.find((f) => f.path === "SKILL.md")!.content;
    assert.match(md1, /^version: 0\.1\.0$/m);
    const desc1 = md1.match(/^description:\s*(.+)$/m)?.[1];
    assert.ok(desc1);

    // Second explore: captures FEED2 and merges into existing driver
    const start2P = port.start({ pane_id: "p1", minutes: 10, agent: "coder" });
    for (let i = 0; i < 100 && nodeRunApprovals.pending().length < 1; i++) await tick();
    assert.ok(nodeRunApprovals.decide(nodeRunApprovals.pending()[0]!.id, "approve", "owner"));
    const st2 = await start2P;
    const aboutRef = snap1.refs.find((r) => r.name === "About")!.ref;
    await app.ctl.get("p1")!.actor.act({ kind: "click", ref: aboutRef });
    app.fireUrl(FEED2, JSON.stringify({ alerts: [{ id: "a1", level: "info" }] }));
    await tick(40);
    assert.equal(nodeRunApprovals.pending().find((p) => p.what.includes("alerts-feed.org")), undefined);
    await port.finish(st2.session_id);
    assert.equal(proposals.length, 2);
    const md2 = proposals[1]!.files.find((f) => f.path === "SKILL.md")!.content;
    assert.match(md2, /^version: 0\.1\.1$/m);
    assert.equal(md2.match(/^description:\s*(.+)$/m)?.[1], desc1);
    // R117 review 2: the second explore merges ops only; the driver keeps the steps it already had (this session clicked About)
    const stepsOf = (md: string) => md.split("\n").filter((l) => /^\d+\.\s/.test(l));
    assert.ok(stepsOf(md1).length > 0, "the first driver has steps");
    assert.deepEqual(stepsOf(md2), stepsOf(md1), "the driver keeps its steps");
    assert.equal(end1.ops?.saveFailed, undefined, "the first save went through");
    assert.match(md2, /https:\/\/quakes-feed\.org/);
    assert.match(md2, /https:\/\/alerts-feed\.org/);
    const opFiles2 = proposals[1]!.files.filter((f) => f.path.startsWith("ops/"));
    assert.equal(opFiles2.length, 2);
    const steps1 = md1.match(/## Steps\n\n[\s\S]*?(?=\n## |$)/)?.[0];
    const steps2 = md2.match(/## Steps\n\n[\s\S]*?(?=\n## |$)/)?.[0];
    assert.ok(steps1, "expected ## Steps in first SKILL.md");
    assert.equal(steps2, steps1, "second explore should preserve existing driver's ## Steps");
  } finally {
    setNodeLearnedOps(null);
    await services.close();
    if (prevShared === undefined) delete process.env[SHARED_SKILLS_ENV];
    else process.env[SHARED_SKILLS_ENV] = prevShared;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
