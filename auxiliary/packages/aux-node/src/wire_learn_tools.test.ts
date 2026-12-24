// R116: skills that use a fake app's own tools through the real wiring (pane fetch with no sign-in, run approvals). Was: R114 seed list reaches the owner through the agent's app_learn tool (action seed_list), on ANY chat path: the chat does not
// intercept the words, the model's turn calls the real tool, the tool asks the node over the real wl1: hint, and the node answers from the
// list it stored with the app. The model is the only stub (it decides to call the tool); gate, tool registry and node handler are real.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { ToolWay } from "../../mission/src/learn/types.ts";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { createLearnWiring, type LearnPaneController } from "./wire_learn.ts";
import { RefStore, renderSnapshot, type SnapshotElementInput } from "../../pane/src/driver/snapshot.ts";

const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));
const APP = "http://fake.test:8080";

// a small fake app: an address key ("layer"), a hidden tool list on /mcp and a script-only action (fakeApp.zoomTo)
const sent: string[] = [];
function fakePane() {
  const scope = { paneId: "p1", leaseId: "l1", frameId: "main", documentGeneration: 1 };
  const store = new RefStore();
  const nodes: SnapshotElementInput[] = [{ backendDOMNodeId: 1, role: "button", name: "Orders", box: { x: 10, y: 10, w: 60, h: 30 } }];
  const state = { orders: 3 };
  const facts = { url: `${APP}/`, scripts: ["/app.js"], inlineScripts: [], addressKeys: ["layer"], storageKeys: ["lastView"], globals: [{ name: "fakeApp", members: ["zoomTo", "getZoom"] }], routes: [] };
  const page = {
    send: async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
      if (method !== "Runtime.evaluate") return {};
      const e = String(params?.["expression"] ?? "");
      if (e.includes("getEntriesByType")) return { result: { value: JSON.stringify(facts) } };
      const q = /const q = (\{.*\});/.exec(e);
      if (!q) return { result: { value: null } };
      const req = JSON.parse(q[1]!) as { url: string; method: string; body?: string };
      const u = new URL(req.url, APP);
      if (u.pathname === "/app.js") return { result: { value: { status: 200, text: `params.get("layer");`, headers: {} } } };
      if (u.pathname === "/mcp" && req.method === "POST") {
        if (!e.includes('"omit"')) return { result: { value: null } };
        const rpc = JSON.parse(req.body ?? "{}") as { method?: string; id?: number; params?: { name?: string } };
        sent.push(rpc.method === "tools/call" ? `call:${rpc.params?.name}` : String(rpc.method));
        const out = rpc.method === "tools/call" ? { jsonrpc: "2.0", id: rpc.id, result: { content: [{ type: "text", text: JSON.stringify([{ id: 1, total: 2 }]) }] } } : { jsonrpc: "2.0", id: rpc.id, result: {} };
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
  const ctl: LearnPaneController = {
    list: (agent) => (agent && agent !== "coder" ? [] : [{ pane_id: "p1", title: "Fake Shop", app: APP, agent_id: "coder", source: "owner_open_app", in_canvas: "main" }]),
    get: (id) => (id === "p1" ? { app: APP, actor, page } : undefined),
  };
  return { ctl, state };
}

const readWay: ToolWay = { via: "mcp", endpoint: "/mcp", steps: [{ tool: "list_orders", args: {}, kind: "read" }] };
const changeWay: ToolWay = { via: "mcp", endpoint: "/mcp", steps: [{ tool: "clear_cache", args: {}, kind: "change" }] };
const check = { kind: "data" as const, op: "List orders", fields: ["id"] };

async function setup() {
  delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
  sent.length = 0;
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "learn-r116t-"));
  const pane = fakePane();
  const approvals = createRunApprovals();
  const w = createLearnWiring({ controller: pane.ctl, downloadWaitMs: 5, stateDir, append: async () => {}, settleMs: 0, approvals, mode: () => "advisor", machine: () => "effibit01", closePollMs: 20, agentApprovalWaitMs: 2_000 })!;
  assert.ok(w);
  const s = await w.service.start({ name: "Fake shop", pane_id: "p1" });
  return { w, approvals, sid: s.id };
}

test("R116: a read tool skill replays through the wiring with no approval request and calls tools/call with no sign-in", async () => {
  const t = await setup();
  try {
    await t.w.service.cut(t.sid, "List orders", { objective: "List orders", check, tool: readWay });
    const res = await t.w.service.replay("List orders", "p1", "agent");
    assert.equal(res.status, "done", res.message);
    assert.deepEqual(sent.filter((x) => x.startsWith("call:")), ["call:list_orders"]);
    assert.equal(t.approvals.pending().length, 0);
  } finally {
    t.w.close();
  }
});

test("R116: a change tool skill makes exactly one run-approval request naming the skill; approve runs it, deny calls nothing", async () => {
  const t = await setup();
  try {
    const r = await t.w.service.cut(t.sid, "Clear cache", { objective: "Clear cache", tool: changeWay });
    // approve
    const run = t.w.service.replay("Clear cache", "p1", "agent");
    for (let i = 0; i < 200 && t.approvals.pending().length < 1; i++) await tick();
    assert.equal(t.approvals.pending().length, 1);
    const ask = t.approvals.pending()[0]!;
    assert.match(ask.what, new RegExp(r.skill.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(ask.what, /needs your approval/);
    assert.ok(t.approvals.decide(ask.id, "approve", "owner"));
    const done = await run;
    assert.equal(done.status, "done", done.message);
    assert.deepEqual(sent.filter((x) => x.startsWith("call:")), ["call:clear_cache"]);
    // deny
    sent.length = 0;
    const run2 = t.w.service.replay("Clear cache", "p1", "agent");
    for (let i = 0; i < 200 && t.approvals.pending().length < 1; i++) await tick();
    assert.equal(t.approvals.pending().length, 1);
    assert.ok(t.approvals.decide(t.approvals.pending()[0]!.id, "deny", "owner"));
    const denied = await run2;
    assert.notEqual(denied.status, "done");
    assert.deepEqual(sent.filter((x) => x.startsWith("call:")), []);
    assert.equal(t.approvals.pending().length, 0);
  } finally {
    t.w.close();
  }
});

test("R116: verify of a read tool skill is working with no approval; of a change tool skill is untested and calls nothing", async () => {
  const t = await setup();
  try {
    const a = await t.w.service.cut(t.sid, "List orders", { objective: "List orders", check, tool: readWay });
    const b = await t.w.service.cut(t.sid, "Clear cache", { objective: "Clear cache", tool: changeWay });
    const va = await t.w.service.verify(a.skill.id, "p1");
    assert.equal(va.status, "working", va.reason);
    const vb = await t.w.service.verify(b.skill.id, "p1");
    assert.equal(vb.status, "untested");
    assert.deepEqual(sent.filter((x) => x.startsWith("call:")), ["call:list_orders"]);
    assert.equal(t.approvals.pending().length, 0);
  } finally {
    t.w.close();
  }
});
