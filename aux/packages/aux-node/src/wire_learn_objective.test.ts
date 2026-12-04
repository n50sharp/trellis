// R115 (Kheira v1.0.6): the explore sweep works down the seed list (R114): one objective + done-check per skill, on a fake app pane with the
// REAL pane driver snapshot shape. (Copied set-up of wire_learn_seed.test.ts; here a press shows something, so a skill can be kept.)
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
  const base: SnapshotElementInput[] = [
    { backendDOMNodeId: 1, role: "button", name: "Orders", box: { x: 10, y: 10, w: 60, h: 30 } },
    { backendDOMNodeId: 2, role: "button", name: "Help", box: { x: 80, y: 10, w: 60, h: 30 } },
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
