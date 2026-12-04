// R114 (Kheira v1.0.6): exploring starts by reading the shipped app. A fake app pane (real pane snapshot shape) whose page answers the
// read-only probe: an address key, a hidden tool list on /mcp and a script-only action. Starting an explore session builds the seed list,
// stores it with the app (<state>/learn-seeds), hands the agent a short line of it and shows the owner the whole list on request.
// Nothing in the app changes and no tool is ever called.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { createLearnWiring, nodeExploreSession, type LearnPaneController } from "./wire_learn.ts";
import { RefStore, renderSnapshot, type SnapshotElementInput } from "../../pane/src/driver/snapshot.ts";

const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));
const APP = "http://fake.test:8080";

function fakePane(o: { broken?: boolean } = {}) {
  const scope = { paneId: "p1", leaseId: "l1", frameId: "main", documentGeneration: 1 };
  const store = new RefStore();
  const nodes: SnapshotElementInput[] = [{ backendDOMNodeId: 1, role: "button", name: "Orders", box: { x: 10, y: 10, w: 60, h: 30 } }];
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
        const minted = store.replace(scope, nodes);
        if (!minted.ok) throw new Error("no refs");
        return renderSnapshot({ url: `${APP}/map`, title: "Fake Shop", viewport: { w: 1280, h: 720 }, nodes, headings: [], text: "" }, minted.refs, scope);
      },
    },
    act: async (): Promise<{ ok: boolean; result?: string; summary: string }> => ({ ok: true, result: "ok", summary: "done" }),
  };
  const pane = { app: APP, actor, page };
  const ctl: LearnPaneController = {
    list: (agent) => (agent && agent !== "coder" ? [] : [{ pane_id: "p1", title: "Fake Shop", app: APP, agent_id: "coder", source: "owner_open_app", in_canvas: "main" }]),
    get: (id) => (id === "p1" ? pane : undefined),
  };
  return { ctl, state, requests, evaluated };
}

function setup(o: { broken?: boolean } = {}) {
  delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "learn-r114-"));
  const pane = fakePane(o);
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
