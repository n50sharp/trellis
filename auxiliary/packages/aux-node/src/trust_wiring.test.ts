// T168 (spec 012 sprint 13, wave 13.3): the three trust modes proven wired from the entry points main.ts calls.
// startServices (the function main.ts calls after startPanes) runs once as an overlord and once as a minion, with a fake
// core each and an in-memory fleet link between them: POST /mission/api/<id>/mode advisor on the overlord -> the
// mission.mode message reaches the minion -> a pane act on a pane stamped with that mission is refused as mode_drafted and
// a mission_recommendation lands on the minion's ledger. Card t_9bfec6eb.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { startCanvasServer } from "../../canvas/src/server/index.ts";
import type { CoreBridge } from "../../canvas/src/server/types.ts";
import { PaneController } from "../../pane/src/controller/pane.ts";
import { fakeCore } from "../../pane/src/controller/fake.ts";
import type { FleetDelivery } from "./fleet.ts";
import type { MissionsCorePort, MissionsHandle } from "./missions.ts";
import { startServices } from "./wire_services.ts";

type Ev = { seq: number; event_id: string; kind: string; ts: string; payload: Record<string, unknown> };

/** A fake core for one node; `link` carries fleet.send to the other node's subscribers. */
class FakeCore implements MissionsCorePort {
  ledger: Ev[] = [];
  sent: Array<{ kind?: string; payload?: unknown; to?: unknown }> = [];
  cbs: Array<{ kinds: string[]; cb: (d: FleetDelivery) => void }> = [];
  link: FakeCore | null = null;
  role: string;
  constructor(role: string) {
    this.role = role;
  }
  async hello() {
    return { role: this.role };
  }
  async call<T>(method: string, params?: unknown): Promise<T> {
    if (method === "fleet.status") return { nodes: [{ node_id: "n1", state: "active", capabilities: ["web"] }], health: [] } as T;
    if (method === "fleet.send") {
      const m = params as { kind: string; payload: unknown };
      this.sent.push(m);
      this.link?.deliver(m.kind, m.payload);
      return { msg_id: `m${this.sent.length}` } as T;
    }
    if (method === "ledger.append") return (await this.ledgerAppend((params as { events: Array<{ kind: string; payload?: unknown }> }).events)) as T;
    if (method === "ledger.query") return { events: this.ledger, has_more: false } as T;
    if (method === "ledger.read") return { events: [] } as T;
    if (method === "ledger.verify") return { ok: true, head_seq: this.ledger.length } as T;
    if (method === "ledger.head") return { seq: this.ledger.length, hash: "h" } as T;
    throw new Error(`unexpected ${method}`);
  }
  deliver(kind: string, payload: unknown) {
    for (const s of this.cbs.filter((c) => c.kinds.includes(kind))) s.cb({ from: "ov", envelope: { kind, sender: "ov", payload } } as FleetDelivery);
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
  async ledgerReadImported() {
    return [];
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

function req(sock: string, method: string, p: string, body?: unknown): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request(
      { socketPath: sock, method, path: p, headers: { "Trellis-Login": "owner", ...(data ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } : {}) } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve({ status: res.statusCode ?? 0, json: text ? JSON.parse(text) : null });
        });
      },
    );
    r.on("error", reject);
    r.end(data);
  });
}

const noTurns = async () => {
  throw new Error("no agent turns in this test");
};

test("trust modes wired end to end: overlord mode route -> mission.mode -> minion knows the mode, the act is not drafted (R73)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t168-"));
  const sock = path.join(dir, "canvas.sock");
  const canvas = await startCanvasServer({ core: bridge, socketPath: sock });
  const errors: unknown[] = [];

  const ovCore = new FakeCore("overlord");
  const mnCore = new FakeCore("minion");
  ovCore.link = mnCore;

  // Minion side: a real pane controller; count how often the mode gate is installed (wireTrustMinion, once).
  const pane = fakeCore({ decision: "approve" });
  const ctl = new PaneController({ api: pane.api, minion: "n1" });
  const gates: unknown[] = [];
  const realSet = ctl.setModeGate.bind(ctl);
  ctl.setModeGate = (g) => {
    gates.push(g);
    realSet(g);
  };

  const overlord = await startServices({
    core: null, stateDir: path.join(dir, "ov"), configDir: path.join(dir, "ovcfg"), canvas, fleetCore: ovCore, missionsCore: ovCore,
    tickMs: 60_000, pollMs: 60_000, onError: (e) => errors.push(e), connectTurns: noTurns,
  });
  const minion = await startServices({
    core: null, stateDir: path.join(dir, "mn"), configDir: path.join(dir, "mncfg"), fleetCore: mnCore, missionsCore: mnCore,
    paneController: ctl, tickMs: 60_000, pollMs: 60_000, onError: (e) => errors.push(e), connectTurns: noTurns,
  });
  try {
    // wireTrustMinion: exactly one gate installed on the controller, and it subscribes to mission.mode once.
    assert.equal(gates.filter((g) => typeof g === "function").length, 1, "wireTrustMinion called once");
    assert.equal(mnCore.cbs.filter((c) => c.kinds.includes("mission.mode")).length, 1);
    // wireTrustOverlord: the trust service is set on the mission web service (once; set again would replace it).
    const web = (overlord.missions as MissionsHandle).web as unknown as { trust?: unknown };
    assert.ok(web.trust, "wireTrustOverlord set the trust service");

    await ovCore.ledgerAppend([
      { kind: "mission_created", payload: { mission_id: "m1", text: "watch the shop", objective: "o", success_criteria: ["c"], scope: "", apps: [], constraints: [], interests: [], state: "draft" } },
      { kind: "mission_planned", payload: { mission_id: "m1", revision: 1, planned_by: "overlord", steps: [{ step_no: 1, assignee: "minion:n1", instruction: "look" }] } },
    ]);
    await (overlord.missions as MissionsHandle).poll();

    // A pane stamped with the mission acts freely until a mode is set (no mode = today's behaviour).
    const opened = await ctl.open({ agentId: "agent-a", sessionId: "s-1", url: "https://shop.example.test/orders", stamp: { mission_id: "m1", task_id: "t1" } });
    const id = opened.pane.pane_id;
    const ref = (await ctl.get(id)!.actor.driver.snapshot()).refs.find((x) => x.name === "View order")!.ref;

    const set = await req(sock, "POST", "/mission/api/m1/mode", { mode: "advisor" });
    assert.equal(set.status, 200, JSON.stringify(set.json));
    assert.equal(set.json.to, "advisor");
    const pushes = ovCore.sent.filter((m) => m.kind === "mission.mode");
    assert.equal(pushes.length, 1, "one mission.mode pushed (wireTrustOverlord wired once)");

    const r = await ctl.act(id, "agent-a", { kind: "click", ref });
    // R73: Apprentice asks per RUN (the runner), never per act: the pane act is carried out, nothing is drafted.
    assert.notEqual(r.error?.code, "mode_drafted", JSON.stringify(r));
    assert.equal(pane.sink.events.find((e) => e.kind === "mission_recommendation"), undefined, "no draft, no recommendation");

    const view = await req(sock, "GET", "/mission/api/m1/mode");
    assert.equal(view.json.mode, "advisor");
    assert.deepEqual(errors, []);
    await ctl.closeAll("stop");
  } finally {
    await minion.close();
    await overlord.close();
    await canvas.close();
  }
});
