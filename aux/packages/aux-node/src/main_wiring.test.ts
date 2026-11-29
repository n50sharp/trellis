// The real node wiring (wire_services.startServices, the function main.ts calls) with fake core and agent ports:
// create a mission over the canvas socket -> the overlord agent plans (mission_planned) -> start -> task.assign
// goes to the minion. Card t_479ccc5d; specs/009-missions/spec.md flow.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { startCanvasServer } from "../../canvas/src/server/index.ts";
import type { CoreBridge } from "../../canvas/src/server/types.ts";
import type { FleetDelivery } from "./fleet.ts";
import type { MissionsCorePort } from "./missions.ts";
import { startServices } from "./wire_services.ts";
import { createAuxTurns, type AuxRpc } from "./wire_turns.ts";

const APP = "https://example.org";

class FakeCore implements MissionsCorePort {
  role = "overlord";
  ledger: Array<{ seq: number; event_id: string; kind: string; ts: string; payload: Record<string, unknown> }> = [];
  sent: Array<{ kind?: string; payload?: unknown; to?: unknown }> = [];
  cbs: Array<{ kinds: string[]; cb: (d: FleetDelivery) => void }> = [];
  async hello() {
    return { role: this.role };
  }
  async call<T>(method: string, params?: unknown): Promise<T> {
    if (method === "fleet.status") {
      return { nodes: [{ node_id: "n1", state: "active", capabilities: ["web"] }], health: [{ node_id: "n1", state: "online", info: {} }] } as T;
    }
    if (method === "fleet.send") {
      this.sent.push(params as never);
      return {} as T;
    }
    if (method === "blob.put") return { sha256: "sha256:" + "a".repeat(64) } as T;
    throw new Error(`unexpected ${method}`);
  }
  subscribe(kinds: string[], cb: (d: FleetDelivery) => void) {
    this.cbs.push({ kinds, cb });
    return () => {};
  }
  async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
    return events.map((e) => {
      const seq = this.ledger.length + 1;
      this.ledger.push({ seq, event_id: `ev-${seq}`, kind: e.kind, ts: new Date().toISOString(), payload: (e.payload ?? {}) as Record<string, unknown> });
      return { event_id: `ev-${seq}`, seq, hash: "h" };
    });
  }
  async ledgerRead(from: number, limit: number) {
    return this.ledger.filter((e) => e.seq >= from).slice(0, limit);
  }
  async reply() {}
}

const bridge = {
  async fleetStatus() {
    return { nodes: [] } as never;
  },
  async publishWatch() {
    return true;
  },
  async subscribeLive() {
    return { close() {} };
  },
} as unknown as CoreBridge;

function req(sock: string, method: string, p: string, body?: unknown): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request(
      { socketPath: sock, method, path: p, headers: { "Trellis-Login": "owner", ...(data ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } : {}) } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    r.on("error", reject);
    r.end(data);
  });
}

async function until(cond: () => boolean, what: string, ms = 5000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** A fake aux.v1 socket: agent.list, events.subscribe, chat.send answering with the plan as message_end + turn_end. */
function fakeAux(reply: () => string) {
  let notify: (p: unknown) => void = () => {};
  const calls: Array<{ method: string; params: unknown }> = [];
  const rpc: AuxRpc = {
    async call<T>(method: string, params?: unknown): Promise<T> {
      calls.push({ method, params });
      if (method === "agent.list") return { agents: [{ agent: "overlord" }, { agent: "overlord-plan" }] } as T;
      if (method === "events.subscribe") return { ok: true } as T;
      if (method === "chat.send") {
        const turn_id = `t${calls.length}`;
        // The events race the response on a real socket: send them before the caller sees turn_id.
        setImmediate(() => {
          notify({ agent: "overlord", session_id: "s1", turn_id, type: "message_end", data: { content: [{ type: "text", text: reply() }] } });
          notify({ agent: "overlord", session_id: "s1", turn_id, type: "turn_end", data: { stop_reason: "end" } });
        });
        return { session_id: "s1", turn_id } as T;
      }
      throw new Error(`unexpected ${method}`);
    },
    onNotification(m, cb) {
      if (m === "event") notify = cb;
    },
  };
  return { rpc, calls };
}

test("real wiring: create -> mission_planned (overlord agent turn) -> start -> task.assign to the minion", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mwire-"));
  const sock = path.join(dir, "canvas.sock");
  const canvas = await startCanvasServer({ core: bridge, socketPath: sock });
  const core = new FakeCore();
  const plan = JSON.stringify({ steps: [{ instruction: "Open the site and list items", assignee: "minion:n1", app_origin: APP, criterion_refs: [1] }] });
  const aux = fakeAux(() => plan);
  const errors: unknown[] = [];
  const services = await startServices({
    core: null,
    stateDir: path.join(dir, "state"),
    canvas,
    fleetCore: core,
    missionsCore: core,
    tickMs: 40,
    pollMs: 60_000,
    onError: (e) => errors.push(e),
    connectTurns: () => createAuxTurns(aux.rpc),
  });
  try {
    assert.ok(services.fleet && services.missions, "both services started");
    assert.ok("mission.create" in services.handlers && "fleet.tasks.list" in services.handlers, `handlers exposed: ${Object.keys(services.handlers)}`);

    const created = await req(sock, "POST", "/mission/api/missions", {
      text: "list items on the site",
      fields: { objective: "list items", success_criteria: ["items listed"], apps: [APP] },
    });
    assert.equal(created.status, 201, created.text);
    const mission_id = (JSON.parse(created.text) as { mission: { mission_id: string } }).mission.mission_id;

    await until(() => core.ledger.some((e) => e.kind === "mission_planned"), "mission_planned");
    assert.ok(core.ledger.some((e) => e.kind === "mission_created"));
    assert.ok(aux.calls.some((c) => c.method === "chat.send" && (c.params as { agent: string }).agent === "overlord-plan"), "D32: planning runs on the planner profile");
    assert.ok(!aux.calls.some((c) => c.method === "chat.send" && (c.params as { agent: string }).agent === "overlord"), "D32: never on the full overlord agent");

    const started = await req(sock, "POST", `/mission/api/${mission_id}/start`, {});
    assert.equal(started.status, 200, started.text);

    for (const s of core.cbs.filter((c) => c.kinds.includes("hello"))) {
      s.cb({ from: "n1", envelope: { kind: "hello", sender: "n1", payload: { agents: [{ agent: "coder", capabilities: ["web"] }] } } });
    }
    await until(() => core.sent.some((m) => m.kind === "task.assign"), "task.assign fleet send");
    assert.deepEqual(errors, []);
  } finally {
    await services.close();
    await canvas.close();
  }
});

test("aux API serves the service handlers (mission.create, fleet.tasks.list) to an aux.v1 client", async () => {
  const { startAuxApiServer } = await import("./api.ts");
  const { connect, tempEndpoint, startFakeCore } = await import("./testutil.ts");
  const { CoreClient } = await import("@trellis/aux-sdk");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mwire-api-"));
  const holder: { handlers: Record<string, (p: unknown) => Promise<unknown>> } = { handlers: {} };
  const fakeCore = await startFakeCore(dir, {});
  const auxClient = new CoreClient({ endpoint: fakeCore.endpoint });
  const srv = await startAuxApiServer({
    core: auxClient,
    socketPath: tempEndpoint(dir, "aux"),
    configDir: path.join(dir, "cfg"),
    stateDir: path.join(dir, "state"),
    extraHandlers: holder,
  });
  const core = new FakeCore();
  const services = await startServices({
    core: null,
    stateDir: path.join(dir, "state2"),
    canvas: null,
    fleetCore: core,
    missionsCore: core,
    tickMs: 60_000,
    pollMs: 60_000,
    onError: () => {},
    connectTurns: () => createAuxTurns(fakeAux(() => "{}").rpc),
  });
  holder.handlers = services.handlers; // filled after start, as main.ts does
  const cli = await connect(srv.socketPath);
  try {
    const list = await cli.call<unknown>("fleet.tasks.list", {});
    assert.ok(list && typeof list === "object", "fleet.tasks.list answered, not method-not-found");
    for (const m of ["mission.create", "mission.plan", "mission.plan_edit", "mission.start"]) {
      assert.ok(m in services.handlers, `${m} registered`);
    }
  } finally {
    cli.close();
    await services.close();
    await srv.close();
    await auxClient.close();
    await fakeCore.close();
  }
});

test("real wiring, minion: a mission task opens its app pane, runs the turn and reports steps as task.progress", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mwire-mn-"));
  const core = new FakeCore();
  core.role = "minion";
  let notify: (p: unknown) => void = () => {};
  const texts: string[] = [];
  const rpc: AuxRpc = {
    async call<T>(method: string, params?: unknown): Promise<T> {
      if (method === "agent.list") return { agents: [{ agent: "worker" }] } as T;
      if (method === "events.subscribe") return { ok: true } as T;
      if (method === "chat.send") {
        const p = params as { agent: string; text: string; session_id: string };
        texts.push(p.text);
        const turn_id = `t${texts.length}`;
        setImmediate(() => {
          const ev = (type: string, data: Record<string, unknown>) => notify({ agent: p.agent, session_id: p.session_id, turn_id, type, data });
          ev("tool_execution_start", { tool_call_id: "c1", tool: "pane_list", args: {} });
          ev("tool_execution_end", { tool_call_id: "c1", ok: true, summary: "1 pane" });
          const answer = p.text.includes("Export the data") ? "CAPABILITY_GAP: export the table as CSV" : "done: main view checked";
          ev("message_end", { content: [{ type: "text", text: answer }] });
          ev("turn_end", { stop_reason: "end" });
        });
        return { session_id: p.session_id, turn_id } as T;
      }
      throw new Error(`unexpected ${method}`);
    },
    onNotification(m, cb) {
      if (m === "event") notify = cb;
    },
  };
  const opened: Array<{ agentId: string; url: string; stamp?: Record<string, string> }> = [];
  const paneController = {
    async open(p: { agentId: string; url: string; stamp?: Record<string, string> }) {
      opened.push(p);
      return { pane: { pane_id: `p-${opened.length}` } };
    },
    async close() {},
  };
  const errors: unknown[] = [];
  const services = await startServices({
    core: null,
    stateDir: path.join(dir, "state"),
    fleetCore: core,
    missionsCore: core,
    paneController,
    onError: (e) => errors.push(e),
    connectTurns: () => createAuxTurns(rpc),
  });
  try {
    const assign = { task_id: "t-m1", run_id: "r-1", body: JSON.stringify({ instruction: "Open the main view", app_origin: APP }), mission_id: "m-9", app: { app_id: "site", origin: APP }, skills: [], caps: {}, request_id: "r-1" };
    for (const s of core.cbs.filter((c) => c.kinds.includes("task.assign"))) s.cb({ from: "ov", envelope: { kind: "task.assign", sender: "ov", payload: assign } });
    await until(() => core.sent.some((m) => m.kind === "task.result"), "task.result");
    assert.equal(opened.length, 1, JSON.stringify(opened));
    assert.equal(opened[0]!.agentId, "worker");
    assert.ok(opened[0]!.url.startsWith(APP), opened[0]!.url);
    assert.ok(texts[0]!.includes("pane p-1"), texts[0]);
    const progress = core.sent.find((m) => m.kind === "task.progress") as { payload: Record<string, unknown> } | undefined;
    assert.ok(progress, JSON.stringify(core.sent));
    assert.equal(progress.payload.mission_id, "m-9");
    const kinds = core.ledger.map((e) => e.kind);
    for (const k of ["task_claimed", "task_progress", "task_result"]) assert.ok(kinds.includes(k), `${k} on the minion ledger: ${kinds}`);
    assert.ok(core.ledger.filter((e) => e.kind.startsWith("task_")).every((e) => e.payload.mission_id === "m-9"), JSON.stringify(core.ledger));
    assert.deepEqual(opened[0]!.stamp, { mission_id: "m-9", task_id: "t-m1" }, "pane_action of the canvas carry mission and task");
    const result = core.sent.find((m) => m.kind === "task.result") as { payload: Record<string, unknown> };
    assert.equal(result.payload.outcome, "done", "a mission task result ends done, judged with the mission");

    // A final answer CAPABILITY_GAP: <need> ends the task blocked capability_gap with the need as detail.
    const gapAssign = { ...assign, task_id: "t-m2", run_id: "r-2", request_id: "r-2", body: JSON.stringify({ instruction: "Export the data", app_origin: APP }) };
    for (const s of core.cbs.filter((c) => c.kinds.includes("task.assign"))) s.cb({ from: "ov", envelope: { kind: "task.assign", sender: "ov", payload: gapAssign } });
    await until(() => core.sent.some((m) => m.kind === "task.blocked"), "task.blocked");
    const blocked = core.sent.find((m) => m.kind === "task.blocked") as { payload: Record<string, unknown> };
    assert.equal(blocked.payload.block_reason, "capability_gap", JSON.stringify(blocked));
    assert.equal(blocked.payload.detail, "export the table as CSV");
    assert.ok(core.ledger.some((e) => e.kind === "task_blocked" && JSON.stringify(e.payload).includes("export the table as CSV")), "need on the minion ledger");
    assert.deepEqual(errors, []);
  } finally {
    await services.close();
  }
});
