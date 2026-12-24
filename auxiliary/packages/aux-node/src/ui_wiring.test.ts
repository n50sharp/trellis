// T215 entry test (spec 015 sprint 15): the same entry functions main.ts calls (canvas server as startPanes builds it,
// startServices on an overlord and on a minion) joined by an in-memory fleet port with a fake core on each side.
// The UI routes answer through the real router, a terminal command goes overlord -> approve -> minion core term.run -> result,
// and the four flow pages are served. wireUiOverlord / wireUiMinion are each reached once (one terminal.out / terminal.run subscription).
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

type Sub = { kinds: string[]; cb: (d: FleetDelivery) => void };

class FakeCore implements MissionsCorePort {
  subs: Sub[] = [];
  calls: Array<{ method: string; params: any }> = [];
  ledger: Array<{ seq: number; event_id: string; kind: string; ts: string; payload: Record<string, unknown> }> = [];
  peer: FakeCore | null = null;
  role: string;
  nodeId: string;
  constructor(role: string, nodeId: string) { this.role = role; this.nodeId = nodeId; }
  async hello() { return { role: this.role }; }
  async call<T>(method: string, params?: any): Promise<T> {
    this.calls.push({ method, params });
    switch (method) {
      case "core.hello": return { node_id: this.nodeId } as T;
      case "fleet.status": return { nodes: [{ node_id: "m1.example.test", role: "minion", state: "active" }], health: [] } as T;
      case "fleet.invites": return { invites: [] } as T;
      case "term.run": return { exit_code: 0, output: "hello\n", truncated: false, decision: "ask_approved" } as T;
      case "fleet.send": {
        const p = params as { kind: string; payload: unknown };
        const peer = this.peer;
        if (peer) for (const s of peer.subs) if (s.kinds.includes(p.kind)) s.cb({ from: this.nodeId, envelope: { kind: p.kind, sender: this.nodeId, payload: p.payload } } as FleetDelivery);
        return {} as T;
      }
      default: return {} as T;
    }
  }
  subscribe(kinds: string[], cb: (d: FleetDelivery) => void) { this.subs.push({ kinds, cb }); return () => {}; }
  async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
    return events.map((e) => {
      const seq = this.ledger.length + 1;
      this.ledger.push({ seq, event_id: `ev-${seq}`, kind: e.kind, ts: new Date().toISOString(), payload: (e.payload ?? {}) as Record<string, unknown> });
      return { event_id: `ev-${seq}`, seq, hash: "h" };
    });
  }
  async ledgerRead(from: number, limit: number) { return this.ledger.filter((e) => e.seq >= from).slice(0, limit); }
  async ledgerReadImported() { return []; }
  async reply() {}
}

const bridge = {
  async fleetStatus() { return { nodes: [] } as never; },
  async publishWatch() { return true; },
  async subscribeLive() { return { close() {} }; },
} as unknown as CoreBridge;

function rpcFor(agent: string): AuxRpc {
  return {
    async call<T>(method: string): Promise<T> {
      if (method === "agent.list") return { agents: [{ agent }] } as T;
      if (method === "events.subscribe") return { ok: true } as T;
      throw new Error(`unexpected ${method}`);
    },
    onNotification() {},
  };
}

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

test("ui flow wired from the main.ts entry functions: routes, pages, terminal approve -> minion term.run", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "uiwire-"));
  const sock = path.join(dir, "canvas.sock");
  const canvas = await startCanvasServer({ core: bridge, socketPath: sock });
  const ov = new FakeCore("overlord", "ov.example.test");
  const mn = new FakeCore("minion", "m1.example.test");
  ov.peer = mn;
  mn.peer = ov;
  const errors: unknown[] = [];
  const onError = (e: unknown) => errors.push(e);
  const overlord = await startServices({
    core: null, stateDir: path.join(dir, "ov-state"), configDir: path.join(dir, "ov-cfg"), canvas,
    fleetCore: ov, missionsCore: ov, tickMs: 40, pollMs: 60_000, onError,
    connectTurns: () => createAuxTurns(rpcFor("overlord")),
  });
  const minion = await startServices({
    core: null, stateDir: path.join(dir, "mn-state"), fleetCore: mn, missionsCore: mn, tickMs: 40, pollMs: 60_000, onError,
    connectTurns: () => createAuxTurns(rpcFor("worker")),
  });
  try {
    // wireUiOverlord and wireUiMinion each ran once: one terminal.out and one terminal.run subscription.
    assert.equal(ov.subs.filter((s) => s.kinds.includes("terminal.out")).length, 1);
    assert.equal(mn.subs.filter((s) => s.kinds.includes("terminal.run")).length, 1);

    for (const p of ["flow", "welcome", "team", "terminal"]) {
      const r = await req(sock, "GET", `/mission/api/${p}`);
      assert.equal(r.status, 200, `${p}: ${r.status} ${r.text}`);
    }
    // T216: before Finish the Operation page forwards to the step the owner is on (a fresh node: Welcome)
    const op = await req(sock, "GET", "/mission/static/operate.html");
    assert.equal(op.status, 302, "operate.html before setup is finished");
    for (const page of ["welcome", "mission-setup", "team"]) {
      const r = await req(sock, "GET", `/mission/static/${page}.html`);
      assert.equal(r.status, 200, `${page}.html: ${r.status}`);
      assert.ok(r.text.includes("<html") || r.text.includes("<!doctype") || r.text.includes("<!DOCTYPE"), page);
    }

    const q = await req(sock, "POST", "/mission/api/terminal", { node: "m1.example.test", command: "ls" });
    assert.equal(q.status, 200, q.text);
    const queued = JSON.parse(q.text) as { request_id: string; state: string };
    assert.equal(queued.state, "awaiting_approval");
    const d = await req(sock, "POST", `/mission/api/terminal/${queued.request_id}/decide`, { decision: "approve" });
    assert.equal(d.status, 200, d.text);

    await until(() => mn.calls.some((c) => c.method === "term.run"), "minion core term.run");
    const run = mn.calls.find((c) => c.method === "term.run")!;
    assert.equal(run.params.command, "ls");
    assert.equal(run.params.agent, "worker");
    let row: { state?: string; output?: string } | undefined;
    for (let i = 0; i < 100 && row?.state !== "done"; i++) {
      const list = JSON.parse((await req(sock, "GET", "/mission/api/terminal")).text) as { rows: Array<{ request_id: string; state: string; output?: string }> };
      row = list.rows.find((x) => x.request_id === queued.request_id);
      if (row?.state !== "done") await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal(row?.state, "done", JSON.stringify(row));
    assert.deepEqual(errors, []);
  } finally {
    await minion.close();
    await overlord.close();
    await canvas.close();
  }
});
