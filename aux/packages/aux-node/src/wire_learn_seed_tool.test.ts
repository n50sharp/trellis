// R114: the feature seed list reaches the owner through the agent's app_learn tool (action seed_list), on ANY chat path: the chat does not
// intercept the words, the model's turn calls the real tool, the tool asks the node over the real wl1: hint, and the node answers from the
// list it stored with the app. The model is the only stub (it decides to call the tool); gate, tool registry and node handler are real.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { createExploreChat, matchExplore } from "../../mission/src/assist/explore_chat.ts";
import { appLearnTools, type AppLearnHost } from "../../tools/src/app_learn.ts";
import { Registry } from "../../tools/src/registry.ts";
import { makeCtx, rmrf, tempDir, text as toolText } from "../../tools/src/testutil.ts";
import { agentLearn, createLearnWiring, nodeExploreSession, type LearnPaneController } from "./wire_learn.ts";
import { RefStore, renderSnapshot, type SnapshotElementInput } from "../../pane/src/driver/snapshot.ts";

const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));
const APP = "http://fake.test:8080";

// a small fake app: an address key ("layer"), a hidden tool list on /mcp and a script-only action (fakeApp.zoomTo)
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
        const rpc = JSON.parse(req.body ?? "{}") as { method?: string; id?: number };
        const out = rpc.method === "tools/list" ? { jsonrpc: "2.0", id: rpc.id, result: { tools: [{ name: "list_orders", description: "List the orders in the shop", annotations: { readOnlyHint: true } }] } } : { jsonrpc: "2.0", id: rpc.id, result: {} };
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

function setup() {
  delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "learn-r114t-"));
  const pane = fakePane();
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

// the tool host the agent runtime builds, over the real node handler (the core and pane socket only carry action, pane_id, app_name)
const nodeHost: AppLearnHost = {
  start: (p) => agentLearn({ action: "start", agent_id: p.agentId, pane_id: p.pane_id, ...(p.app_name ? { app_name: p.app_name } : {}) }) as never,
  stop: (p) => agentLearn({ action: "stop", agent_id: p.agentId, pane_id: "*" }) as never,
  status: (p) => agentLearn({ action: "status", agent_id: p.agentId, pane_id: "*" }) as never,
};

// the chat path: the explore gate first (as assist.ts / wire_ui_minion.ts do), else the model's turn. The model decides to call the tool.
async function chat(ask: string, reg: Registry, ws: string): Promise<string> {
  const turns: string[] = [];
  const explore = createExploreChat({ session: nodeExploreSession()!, turn: async () => ({ text: "" }) });
  assert.equal(matchExplore(ask), null, "the chat does not take the words");
  assert.equal(await explore({ text: ask, session_id: "chat:1" }), null, "nothing is answered by chat words");
  const model = async (prompt: string): Promise<string> => {
    turns.push(prompt);
    const r = await reg.runTool("app_learn", { action: "seed_list" }, { ...makeCtx(ws, "coder"), toolCallId: "tc" });
    assert.ok(!r.isError, toolText(r));
    return toolText(r);
  };
  return model(ask);
}

test("R114: 'show me the feature list' works through the model turn: the agent's seed_list call returns what was read, evidence and read/change, from the stored list", async () => {
  const t = setup();
  const ws = tempDir();
  const reg = new Registry();
  for (const s of appLearnTools(() => nodeHost)) reg.register(s);
  try {
    // before any app was read: a plain answer, not an error
    assert.match(await chat("show me the feature list", reg, ws), /have not read any app/i);
    const started = t.port.start({ pane_id: "p1", minutes: 15, agent: "missioner" });
    await t.approve();
    const st = await started;
    await t.port.finish(st.session_id);
    const said = await chat("show me the feature list", reg, ws);
    assert.match(said, /Zoom to/);
    assert.match(said, /List orders/);
    assert.match(said, /fakeApp\.zoomTo/);
    assert.match(said, /"layer" setting in the address/);
    assert.match(said, /Tell the owner/);
    assert.equal(t.pane.state.orders, 3, "nothing changed in the app");
    // the app's name or address picks the app
    const named = await agentLearn({ action: "start", agent_id: "coder", pane_id: "*", app_name: `wl1:${JSON.stringify({ seed_list: true, app: "fake.test" })}` }) as { seed_list: boolean; text: string };
    assert.equal(named.seed_list, true);
    assert.match(named.text, /List orders/);
  } finally {
    rmrf(ws);
    t.w.close();
  }
});
