// Card t_340f7b05: Approve / Deny in the Agent Chat releases (or refuses) the waiting agent action at once, through the
// real chain: the real pane controller + gate + escalation wait, the real overlord assist route with its approvals list,
// the real fleet carrier to a minion (pane_op / approval_notice) and the real decider of each page:
//  - overlord page: the core canvas route (Go, core/internal/fleetd/canvas.go approve: human:<login>, forwarded to the
//    node that owns the request). `canvasApprove` below is that route; it is the only thing that decides, and it records
//    the decision at the broker of the node that owns the escalation (the fake core's escalation state).
//  - minion page: its own HTTP route -> LocalDecisions -> the controller (no core call at all).
// No fake core here has approvals.decide: calling it throws, as the aux principal is refused (PermAdmin only).
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fakeCore } from "../../pane/src/controller/fake.ts";
import { PaneController } from "../../pane/src/index.ts";
import { createAgentControl } from "./agent_control.ts";
import type { FleetDelivery } from "./fleet.ts";
import { createPaneOpMinion, type PaneOpPanes } from "./pane_route.ts";
import { wireUiOverlord } from "./wire_ui_overlord.ts";
import { createAssist, createChatApprovals, handleAssist } from "../../mission/src/assist/index.ts";
import { createChatActions } from "../../mission/src/assist/chat_actions.ts";

const MINION = "m1.example.test";
const gate = () => ({ decision: "confirm" as const, rule: "operator_rule", mode: "operator" as const });

class Core {
  subs: Array<{ kinds: string[]; cb: (d: FleetDelivery) => void }> = [];
  sentHook: ((to: string, payload: Record<string, unknown>) => void) | null = null;
  async call<T>(method: string, params?: any): Promise<T> {
    switch (method) {
      case "core.hello": return { node_id: "ov.example.test" } as T;
      case "fleet.status": return { nodes: [{ node_id: MINION, role: "minion", state: "active" }], health: [] } as T;
      case "fleet.send": this.sentHook?.(params.to, params.payload); return {} as T;
      case "approvals.decide": throw Object.assign(new Error("principal aux may not approvals.decide"), { code: "E_FORBIDDEN" });
      default: return {} as T;
    }
  }
  subscribe(kinds: string[], cb: (d: FleetDelivery) => void) { this.subs.push({ kinds, cb }); return () => {}; }
  async ledgerAppend(events: Array<{ kind: string }>) { return events.map((_, i) => ({ event_id: `e${i}`, seq: i + 1, hash: "h" })); }
  async ledgerRead() { return []; }
  async ledgerReadImported() { return []; }
  async reply() {}
}

async function pane(core: ReturnType<typeof fakeCore>, agent: string, control: ReturnType<typeof createAgentControl>) {
  const ctl = new PaneController({ api: core.api, ownerTurns: control.ownerTurns, localDecisions: control.localDecisions, onApprovalNotice: control.onApprovalNotice, approvalWaitMs: 10_000 });
  ctl.setModeGate(gate);
  const res = await ctl.open({ agentId: agent, sessionId: "s-1", url: "https://shop.example/orders", stamp: { mission_id: "m-1", task_id: "t-1" } });
  const id = res.pane.pane_id;
  const ref = (await ctl.get(id)!.actor.driver.snapshot()).refs.find((x) => x.name === "View order")!.ref;
  return { ctl, id, ref };
}

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chatappr-"));
  const port = new Core();
  // overlord node: its own pane + its own agent control (the chat's approvals)
  const ov = createAgentControl();
  const ovCore = fakeCore({ decision: "never" });
  const ovPane = await pane(ovCore, "overlord", ov);
  // minion node: its pane controller, its own agent control, the pane_op handler that forwards notices to the overlord
  const mn = createAgentControl();
  const mnCore = fakeCore({ decision: "never" });
  const mnPane = await pane(mnCore, "worker", mn);
  const minionSide = createPaneOpMinion({
    panes: () => mnPane.ctl as unknown as PaneOpPanes,
    agent: async () => "worker",
    send: async (kind, payload) => {
      queueMicrotask(() => { for (const s of port.subs.filter((x) => x.kinds.includes(kind))) s.cb({ from: MINION, envelope: { kind, payload } } as FleetDelivery); });
    },
    onError: (e) => { throw e; },
    notices: (fn) => mn.approvals.subscribe(fn),
  });
  port.sentHook = (to, payload) => { if (to === MINION && minionSide.handles(payload)) void minionSide.handle(payload); };
  let say = JSON.stringify({ say: "Clicking.", patch: null, pane_act: { node: "overlord", pane_id: ovPane.id, kind: "click", ref: ovPane.ref } });
  const ui = wireUiOverlord({
    port: port as never, append: async () => [], router: {}, ledger: port as never, fleetStatus: async () => ({ nodes: [{ node_id: MINION, state: "active" }], health: [] }),
    config: {}, onError: (e) => { throw e; }, configDir: dir, stateDir: dir, openAppTimeoutMs: 400,
    runTurn: async () => ({ text: say }) as never, localPanes: ovPane.ctl as never, approvals: ov.approvals,
  });
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api`;
  const H = { "content-type": "application/json", "Trellis-Login": "alice" };
  const history = async () => ((await (await fetch(`${base}/assist?screen=operate`, { headers: H })).json()) as { messages: Array<{ text: string; approval?: { state: string; request_id: string; node?: string } }> }).messages;
  const pendingApproval = async () => {
    for (let i = 0; i < 200; i++) {
      const a = (await history()).find((m) => m.approval?.state === "pending")?.approval;
      if (a) return a;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("the chat never listed a pending approval: " + JSON.stringify(await history()) + " ask=" + JSON.stringify(lastAsk));
  };
  // The page's click on Approve / Deny: POST /canvas/approvals/<id> {decision, node} on the core. It decides at the
  // broker that owns the request: this node's, else (node named) the minion's through its live service.
  const canvasApprove = (a: { request_id: string; node?: string }, decision: "approve" | "deny") => {
    const owner = a.node ? mnCore : ovCore;
    owner.state.decision = decision;
  };
  let lastAsk: unknown = null;
  const ask = (body: Record<string, unknown>) => fetch(`${base}/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", text: "click View order", mission_id: "m1", ...body }) }).then(async (r) => (lastAsk = { status: r.status, body: (await r.json()) as any }) as { status: number; body: any });
  const setSay = (s: string) => { say = s; };
  const close = async () => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); };
  return { ov, ovCore, mnCore, ovPane, mnPane, mn, history, pendingApproval, canvasApprove, ask, setSay, close, port };
}

const pressed = "cdp:Input.dispatchMouseEvent:mousePressed";

test("overlord pane: the chat lists the waiting approval; Approve releases the act within 1 s and the chat shows the result", async () => {
  const t = await setup();
  try {
    const run = t.ask({});
    const a = await t.pendingApproval();
    assert.equal(a.node, undefined);
    assert.ok(!t.ovCore.sink.log.includes(pressed), "waits before the click");
    const t0 = Date.now();
    t.canvasApprove(a, "approve");
    const r = await run;
    assert.ok(Date.now() - t0 < 1_000, "released within 1 s");
    assert.equal(r.body.acted?.ok, true, JSON.stringify(r.body));
    assert.ok(t.ovCore.sink.log.includes(pressed));
    assert.match(r.body.say, /Done: click on overlord/);
    assert.equal((await t.history()).find((m) => m.approval)?.approval?.state, "approved");
    assert.ok(!t.ovCore.calls.some((c) => c.method === "approvals.decide"));
  } finally { await t.close(); }
});

test("overlord pane: Deny refuses the act within 1 s and the chat says it did not run", async () => {
  const t = await setup();
  try {
    const run = t.ask({});
    const a = await t.pendingApproval();
    const t0 = Date.now();
    t.canvasApprove(a, "deny");
    const r = await run;
    assert.ok(Date.now() - t0 < 1_000);
    assert.equal(r.body.acted?.ok, false, JSON.stringify(r.body));
    assert.ok(!t.ovCore.sink.log.includes(pressed), "the click never ran");
    const shown = (await t.history()).find((m) => m.approval);
    assert.equal(shown?.approval?.state, "denied");
    assert.match(shown!.text, /Denied:.*did not run it/);
  } finally { await t.close(); }
});

test("minion pane via the overlord: the overlord's chat lists the minion's approval with its node; Approve releases it within 1 s", async () => {
  const t = await setup();
  try {
    t.setSay(JSON.stringify({ say: "Clicking.", patch: null, pane_act: { node: MINION, pane_id: t.mnPane.id, kind: "click", ref: t.mnPane.ref } }));
    const run = t.ask({});
    const a = await t.pendingApproval();
    assert.equal(a.node, MINION, "the decision goes to the minion's broker");
    assert.ok(!t.mnCore.sink.log.includes(pressed));
    // longer than the carrier's own 400 ms answer window: the wait grows while the owner is asked
    await new Promise((r) => setTimeout(r, 600));
    const t0 = Date.now();
    t.canvasApprove(a, "approve");
    const r = await run;
    assert.ok(Date.now() - t0 < 1_000, "released within 1 s");
    assert.equal(r.body.acted?.ok, true, JSON.stringify(r.body));
    assert.ok(t.mnCore.sink.log.includes(pressed));
    assert.equal((await t.history()).find((m) => m.approval)?.approval?.state, "approved");
  } finally { await t.close(); }
});

test("minion pane via the overlord: Deny refuses it and the minion never clicks", async () => {
  const t = await setup();
  try {
    t.setSay(JSON.stringify({ say: "Clicking.", patch: null, pane_act: { node: MINION, pane_id: t.mnPane.id, kind: "click", ref: t.mnPane.ref } }));
    const run = t.ask({});
    const a = await t.pendingApproval();
    const t0 = Date.now();
    t.canvasApprove(a, "deny");
    const r = await run;
    assert.ok(Date.now() - t0 < 1_000);
    assert.equal(r.body.acted?.ok, false, JSON.stringify(r.body));
    assert.ok(!t.mnCore.sink.log.includes(pressed));
    assert.equal((await t.history()).find((m) => m.approval)?.approval?.state, "denied");
  } finally { await t.close(); }
});

test("a notice from a node that did not run the pane op is not listed in the overlord's chat", async () => {
  const t = await setup();
  try {
    const sub = t.port.subs.find((s) => s.kinds.includes("terminal.out"))!;
    sub.cb({ from: "evil.example.test", envelope: { kind: "terminal.out", payload: { request_id: "pane_nope", approval_notice: { request_id: "req-x", state: "pending", pane_id: "p", step: 1, kind: "click", label: "", summary: "x", wait_ms: 1000, deadline: 0 } } } } as FleetDelivery);
    assert.equal((await t.history()).filter((m) => m.approval).length, 0);
  } finally { await t.close(); }
});

// R198-A1 (card t_0111f6f1, r198-model-down.png): with the chat model down, Approve / Deny still work (they come from the approvals
// store, never the model), and so does the red button of a destructive-words card.
async function modelDown() {
  const decided: string[] = [];
  const approvals = createChatApprovals({ runApprovals: null, decide: async (id, d) => void decided.push(`${id} ${d}`) });
  const assist = createAssist({}); // no runTurn: the model is down
  const acted: string[] = [];
  const chatActions = createChatActions({
    host: () => ({ missions: () => [{ id: "m-changi", name: "Changi", runs: 3, state: "done" }], archive: async (id, by) => void acted.push(`archive ${id} by ${by}`) }),
  });
  const server = http.createServer((req, res) => void handleAssist(req, res, { assist, owner: () => "human:alice", approvals, chatActions }).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api`;
  const H = { "content-type": "application/json", "Trellis-Login": "alice" };
  const post = (p: string, body: unknown) => fetch(`${base}${p}`, { method: "POST", headers: H, body: JSON.stringify(body) });
  const history = async () => ((await (await fetch(`${base}/assist?screen=operate`, { headers: H })).json()) as { messages: Array<{ text: string; approval?: { state: string; request_id: string }; confirm?: { action_id: string; state: string } }> }).messages;
  const notice = (request_id: string) => approvals.notice({ request_id, state: "pending", pane_id: "p-1", step: 1, kind: "click", label: "Click Send", summary: "click Send", wait_ms: 120_000, deadline: Date.now() + 120_000 });
  return { decided, acted, post, history, notice, close: () => server.close() };
}

test("R198-A1 model down: the chat says the model is down, yet Approve releases the waiting approval", async () => {
  const s = await modelDown();
  try {
    assert.equal((await s.post("/assist", { screen: "operate", text: "click Send" })).status, 503, "the model is really down");
    s.notice("req-a");
    assert.equal((await s.history()).find((m) => m.approval)?.approval?.state, "pending");
    const r = await s.post("/assist/approval", { request_id: "req-a", decision: "approve" });
    assert.equal(r.status, 200);
    assert.equal(((await r.json()) as { state: string }).state, "approved");
    assert.deepEqual(s.decided, ["req-a approve"]);
    assert.equal((await s.history()).find((m) => m.approval?.request_id === "req-a")?.approval?.state, "approved");
  } finally { s.close(); }
});

test("R198-A1 model down: Deny refuses the waiting approval", async () => {
  const s = await modelDown();
  try {
    s.notice("req-d");
    const r = await s.post("/assist/approval", { request_id: "req-d", decision: "deny" });
    assert.equal(r.status, 200);
    assert.equal(((await r.json()) as { state: string }).state, "denied");
    assert.deepEqual(s.decided, ["req-d deny"]);
  } finally { s.close(); }
});

test("R198-A1 model down: 'archive changi' shows the card and its red button archives; a typed yes does not", async () => {
  const s = await modelDown();
  try {
    const r = await s.post("/assist", { screen: "operate", text: "archive the Changi mission" });
    assert.equal(r.status, 200);
    const card = ((await r.json()) as { confirm: { action_id: string } }).confirm;
    assert.equal((await s.post("/assist", { screen: "operate", text: "yes" })).status, 503);
    assert.deepEqual(s.acted, []);
    assert.equal((await s.post("/assist/action", { action_id: card.action_id, decision: "confirm" })).status, 200);
    assert.deepEqual(s.acted, ["archive m-changi by alice"]);
    assert.equal((await s.history()).find((m) => m.confirm)?.confirm?.state, "done");
  } finally { s.close(); }
});
