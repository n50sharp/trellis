// D108h (Kheira v1.0.7): exploring saves skills that call the app's own tools, not only clicks. A fake app serves a REAL tool endpoint over a
// real socket that answers only local, same-origin requests (loopback caller, Host on its own port, Origin equal to the Host: the shape real
// apps use). The pane's own fetch reaches it the way the product's does (credentials "omit"). Exploring must save one tool-backed skill per
// READ tool, save a CHANGE tool untested, never call it (no test run, no approval asked), and a test run of a read skill calls its tool once.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { RefStore, renderSnapshot, type SnapshotElementInput } from "../../pane/src/driver/snapshot.ts";
import { createLearnWiring, nodeExploreSession, type LearnPaneController } from "./wire_learn.ts";

const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));

// like a real app's tools: no defaults; an area is an object whose own words give an instance; one tool needs an id only another tool's answer holds;
// one wants "exactly one of" its optional inputs
const TOOLS = [
  { name: "get_aircraft_info", description: "Get aircraft info", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: { icao24: { type: "string" } }, required: ["icao24"] } },
  { name: "find_aircraft", description: "Find aircraft", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: { callsign: { type: "string", description: 'Flight callsign, such as "UAL123".' }, icao24: { type: "string" } } } },
  { name: "aircraft_in_area", description: "Aircraft in area", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: { area: { type: "object", description: 'Where to look: a place name such as "Taiwan", or lat/lon.', properties: { place: { type: "string" }, lat: { type: "number" }, lon: { type: "number" } } } }, required: ["area"] } },
  // a listed input whose name another tool's answer also uses ("kind"), and a choice INSIDE an object that only the app's complaint lists
  { name: "find_infrastructure", description: "Datacenters and dams", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: { kind: { type: "string", enum: ["dams", "datacenters"] }, filter: { type: "object", properties: { label: { type: "string", default: "all" } }, required: ["label"] } }, required: ["kind", "filter"] } },
  { name: "clear_saved_views", description: "Clear all saved views", annotations: { destructiveHint: true }, inputSchema: { type: "object", properties: {} } },
];

/** a tool endpoint like a local-only one: loopback caller, Host on the port it arrived at, an Origin (when sent) equal to the Host */
function startToolApp(): Promise<{ origin: string; calls: string[]; refused: number; close(): Promise<void> }> {
  const calls: string[] = [];
  const state = { refused: 0 };
  const server = http.createServer((req, res) => {
    const host = String(req.headers.host ?? "");
    const origin = req.headers.origin;
    const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "") && host === `127.0.0.1:${req.socket.localPort}` && (origin === undefined || origin === `http://${host}`);
    if (req.url !== "/mcp") {
      res.writeHead(404).end();
      return;
    }
    if (!local) {
      state.refused++;
      res.writeHead(403, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "The tools only accept local requests" }));
      return;
    }
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const rpc = JSON.parse(body || "{}") as { method?: string; id?: number; params?: { name?: string; arguments?: Record<string, unknown> } };
      const out = (result: unknown): void => void res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
      if (rpc.method === "initialize") return out({ protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } });
      if (rpc.method === "notifications/initialized") return void res.writeHead(202).end();
      if (rpc.method === "tools/list") return out({ tools: TOOLS });
      if (rpc.method === "tools/call") {
        const name = String(rpc.params?.name);
        const a = rpc.params?.arguments ?? {};
        calls.push(name);
        const fail = (message: string) => out({ isError: true, content: [{ type: "text", text: message }] });
        if (name === "aircraft_in_area" && !(a["area"] as { place?: string } | undefined)?.place) return fail("area needs exactly one of place, bbox, or lat/lon");
        if (name === "find_aircraft" && Object.keys(a).length !== 1) return fail("give exactly one of callsign or icao24");
        if (name === "get_aircraft_info" && a["icao24"] !== "a1b2c3") return fail("no such aircraft");
        if (name === "find_infrastructure" && !["dams", "datacenters"].includes(String(a["kind"]))) return fail('arguments.kind must be one of "dams", "datacenters"');
        if (name === "find_infrastructure" && (a["filter"] as { depth?: string } | undefined)?.depth !== "near") return fail('arguments.filter.depth must be one of "near", "far"');
        return out({ content: [{ type: "text", text: JSON.stringify({ items: [{ kind: "aircraft", icao24: "a1b2c3", callsign: "UAL1", altitude: 31000 }] }) }] });
      }
      res.writeHead(400).end();
    });
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve({ origin, calls, get refused() { return state.refused; }, close: () => new Promise<void>((r) => server.close(() => r())) });
    }),
  );
}

function fakePane(APP: string) {
  const scope = { paneId: "p1", leaseId: "l1", frameId: "main", documentGeneration: 1 };
  const store = new RefStore();
  const nodes: SnapshotElementInput[] = [{ backendDOMNodeId: 1, role: "button", name: "Orders", box: { x: 10, y: 10, w: 60, h: 30 } }];
  const facts = { url: `${APP}/`, scripts: [], inlineScripts: [], addressKeys: [], storageKeys: [], globals: [], routes: [] };
  const page = {
    send: async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
      if (method !== "Runtime.evaluate") return {};
      const e = String(params?.["expression"] ?? "");
      if (e.includes("getEntriesByType")) return { result: { value: JSON.stringify(facts) } };
      const q = /const q = (\{.*\});/.exec(e);
      if (!q) return { result: { value: null } };
      const req = JSON.parse(q[1]!) as { url: string; method: string; body?: string; headers?: Record<string, string> };
      // what a same-origin page fetch sends: the page's own Origin (a POST always carries it) and no sign-in
      const r = await fetch(new URL(req.url, APP), { method: req.method, headers: { ...(req.headers ?? {}), Origin: APP }, ...(req.body !== undefined ? { body: req.body } : {}) });
      const sid = r.headers.get("mcp-session-id");
      return { result: { value: { status: r.status, text: await r.text(), headers: sid ? { "mcp-session-id": sid } : {} } } };
    },
    on: (): (() => void) => () => undefined,
  };
  const actor = {
    driver: {
      snapshot: async () => {
        const minted = store.replace(scope, nodes);
        if (!minted.ok) throw new Error("no refs");
        return renderSnapshot({ url: `${APP}/`, title: "Fake Flights", viewport: { w: 1280, h: 720 }, nodes, headings: [], text: "" }, minted.refs, scope);
      },
    },
    act: async (): Promise<{ ok: boolean; result?: string; summary: string }> => ({ ok: true, result: "ok", summary: "done" }),
  };
  const ctl: LearnPaneController = {
    list: (agent) => (agent && agent !== "coder" ? [] : [{ pane_id: "p1", title: "Fake Flights", app: APP, agent_id: "coder", source: "owner_open_app", in_canvas: "main" }]),
    get: (id) => (id === "p1" ? { app: APP, actor, page } : undefined),
  };
  return ctl;
}

test("D108h: exploring saves one tool-backed skill per read tool, never calls a change tool, and a test run calls a read tool once", async () => {
  delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
  const app = await startToolApp();
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "learn-d108h-"));
  const approvals = createRunApprovals();
  const w = createLearnWiring({ controller: fakePane(app.origin), downloadWaitMs: 5, stateDir, append: async () => {}, settleMs: 0, approvals, mode: () => "advisor", machine: () => "testbox", closePollMs: 50 })!;
  const port = nodeExploreSession()!;
  try {
    const startP = port.start({ pane_id: "p1", minutes: 10, agent: "coder" });
    for (let i = 0; i < 100 && approvals.pending().length < 1; i++) await tick();
    assert.ok(approvals.decide(approvals.pending()[0]!.id, "approve", "owner"));
    const st = await startP;
    await port.sweep!(st.session_id, 15_000);

    const all = await w.service.listWithData();
    const viaTool = all.filter((s) => s.data.tool);
    const toolOf = (s: (typeof all)[number]) => s.data.tool!.steps[0]!;
    assert.deepEqual(viaTool.map((s) => toolOf(s).tool).sort(), ["aircraft_in_area", "clear_saved_views", "find_aircraft", "find_infrastructure", "get_aircraft_info"], `saved: ${all.map((s) => s.info.name).join(" | ")}`);
    assert.deepEqual(viaTool.filter((s) => toolOf(s).kind === "read").map((s) => toolOf(s).tool).sort(), ["aircraft_in_area", "find_aircraft", "find_infrastructure", "get_aircraft_info"]);
    const infra = viaTool.find((s) => toolOf(s).tool === "find_infrastructure")!;
    assert.deepEqual(toolOf(infra).args, { kind: "dams", filter: { label: "all", depth: "near" } });
    assert.equal(app.refused, 0, "the tool endpoint refused the pane's own requests");
    // exploring tested each READ tool, and never the change tool; nothing was asked of the owner. A tool the app first refused is asked again with
    // one more input; an id only another tool's answer holds is asked for after it.
    assert.ok(!app.calls.includes("clear_saved_views"));
    assert.equal(app.calls.filter((c) => c === "aircraft_in_area").length, 1);
    assert.equal(app.calls.filter((c) => c === "get_aircraft_info").length, 1, "its id came from an earlier answer, so one call");
    assert.equal(approvals.pending().length, 0);

    // a test run: a read skill calls its tool once and works; the change skill is not called and stays untested
    app.calls.length = 0;
    for (const s of viaTool) {
      const t = await w.service.verify(s.info.id, "p1");
      assert.equal(t.status, toolOf(s).kind === "read" ? "working" : "untested", `${s.info.name}: ${t.reason ?? ""}`);
    }
    assert.deepEqual([...app.calls].sort(), ["aircraft_in_area", "find_aircraft", "find_infrastructure", "get_aircraft_info"]);
    assert.equal(approvals.pending().length, 0);
  } finally {
    w.close();
    await app.close();
  }
});
