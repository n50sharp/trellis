// Spec 013 T189 entry test: the fleet and safety tail reached through startServices (the function main.ts calls) on an
// overlord and a minion, with a fake core each and an in-memory fleet port between them. specs/013-fleet-safety-tail/tasks.md.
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
import { createAuxTurns } from "./wire_turns.ts";

type Ev = { seq: number; event_id: string; kind: string; ts: string; payload: Record<string, unknown> };

class FakeCore implements MissionsCorePort {
  ledger: Ev[] = [];
  calls: Array<{ method: string; params: unknown }> = [];
  cbs: Array<{ kinds: string[]; cb: (d: FleetDelivery) => void }> = [];
  /** the other side of the in-memory fleet port */
  peer?: FakeCore;
  /** minion ledger events are mirrored to the overlord ledger (replication) */
  mirror?: FakeCore;
  role: string;
  id: string;
  constructor(role: string, id: string) {
    this.role = role;
    this.id = id;
  }
  async hello() {
    return { role: this.role };
  }
  async call<T>(method: string, params?: unknown): Promise<T> {
    this.calls.push({ method, params });
    switch (method) {
      case "fleet.status":
        return { nodes: [{ node_id: "n1", state: "active", os: "linux", arch: "amd64", capabilities: ["web"] }], health: [{ node_id: "n1", state: "online", info: { core_version: "1.0.0", aux_version: "1.0.0" } }] } as T;
      case "core.hello":
        return { node_id: this.id, core_version: "1.0.0", aux_version: "1.0.0" } as T;
      case "fleet.send": {
        const p = params as { kind: string; payload: unknown };
        this.peer?.emit(p.kind, p.payload);
        return {} as T;
      }
      case "fleet.send_object":
      case "release.apply":
        return { ok: true } as T;
      case "blob.put":
        return { sha256: "sha256:" + "a".repeat(64), size: 3 } as T;
      case "policy.versions":
        return { current: { version: "v1", hash: "h1" }, versions: [] } as T;
      case "ledger.query":
        return { events: [], has_more: false } as T;
      case "ledger.read":
        return { events: [] } as T;
      case "backup.status":
        return { last: null, target: "", key_fp: null } as T;
      default:
        throw new Error(`unexpected ${method}`);
    }
  }
  subscribe(kinds: string[], cb: (d: FleetDelivery) => void) {
    this.cbs.push({ kinds, cb });
    return () => {};
  }
  async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
    return events.map((e) => {
      const seq = this.ledger.length + 1;
      const ev = { seq, event_id: `${this.id}-${seq}`, kind: e.kind, ts: new Date().toISOString(), payload: (e.payload ?? {}) as Record<string, unknown> };
      this.ledger.push(ev);
      if (this.mirror) void this.mirror.ledgerAppend([{ kind: e.kind, payload: e.payload }]);
      return { event_id: ev.event_id, seq, hash: "h" };
    });
  }
  async ledgerRead(from: number, limit: number) {
    return this.ledger.filter((e) => e.seq >= from).slice(0, limit);
  }
  async reply() {}
  emit(kind: string, payload: unknown) {
    for (const s of this.cbs.filter((c) => c.kinds.includes(kind))) s.cb({ from: this.id, envelope: { kind, sender: this.id, payload } });
  }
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

async function until(cond: () => boolean, what: string, ms = 8000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

const noAgents = () => createAuxTurns({ async call() { return { agents: [] } as never; }, onNotification() {} });

test("tail: rollout on the overlord -> update.offer on the minion -> drain, release.apply, done; rules, traces, backup answer", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tailwire-"));
  const cfg = path.join(dir, "cfg");
  const rel = path.join(dir, "releases", "2.0.0");
  fs.mkdirSync(cfg, { recursive: true });
  fs.mkdirSync(rel, { recursive: true });
  fs.writeFileSync(path.join(cfg, "aux.toml"), `[updates]\ndir = ${JSON.stringify(path.join(dir, "releases"))}\ndrain_s = 5\n`);
  fs.writeFileSync(path.join(rel, "VERSION"), "2.0.0\n");
  fs.writeFileSync(path.join(rel, "aux-linux-amd64.tar"), "tar");
  fs.writeFileSync(path.join(rel, "aux-linux-amd64.tar.sig.json"), "{}");

  const ov = new FakeCore("overlord", "ov");
  const mn = new FakeCore("minion", "n1");
  ov.peer = mn;
  mn.mirror = ov;

  const sock = path.join(dir, "canvas.sock");
  const canvas = await startCanvasServer({ core: bridge, socketPath: sock });
  const errors: unknown[] = [];
  const overlord = await startServices({ core: null, stateDir: path.join(dir, "ov-state"), configDir: cfg, canvas, fleetCore: ov, missionsCore: ov, tickMs: 40, pollMs: 100, onError: (e) => errors.push(e), connectTurns: noAgents });
  const minion = await startServices({ core: null, stateDir: path.join(dir, "mn-state"), fleetCore: mn, missionsCore: mn, onError: (e) => errors.push(e), connectTurns: noAgents });
  try {
    assert.equal(mn.cbs.filter((c) => c.kinds.includes("update.offer")).length, 1, "the minion wiring subscribes to update.offer exactly once");
    const src = (f: string) => fs.readFileSync(new URL(f, import.meta.url), "utf8");
    assert.equal(src("./fleet.ts").match(/\bwireTailMinion\(/g)?.length, 1, "wireTailMinion called once from fleet.ts");
    assert.equal(src("./missions.ts").match(/\bwireTailOverlord\(/g)?.length, 1, "wireTailOverlord called once from missions.ts");

    for (const p of ["/mission/api/rules", "/mission/api/traces", "/mission/api/backup"]) {
      const r = await req(sock, "GET", p);
      assert.equal(r.status, 200, `${p}: ${r.status} ${r.text}`);
    }
    const rules = JSON.parse((await req(sock, "GET", "/mission/api/rules")).text);
    assert.equal(rules.current.version, "v1");
    assert.ok(Array.isArray(JSON.parse((await req(sock, "GET", "/mission/api/traces")).text).spans));

    const r = await req(sock, "POST", "/mission/api/updates/rollout", { version: "2.0.0", nodes: ["n1"] });
    assert.equal(r.status, 200, r.text);
    const body = JSON.parse(r.text);
    assert.equal(body.ok, true, r.text);
    assert.equal(body.offer_ids.length, 1);
    assert.ok(ov.ledger.some((e) => e.kind === "update_offered"), "offer on the overlord ledger");
    const phases = mn.ledger.filter((e) => e.kind === "update_result").map((e) => e.payload.phase);
    assert.deepEqual(phases, ["draining", "applying", "done"]);
    const apply = mn.calls.find((c) => c.method === "release.apply");
    assert.ok(apply, "minion called release.apply");
    assert.equal((apply!.params as { targets: Array<{ name: string }> }).targets[0]!.name, "aux");
    assert.deepEqual(errors, []);
  } finally {
    await minion.close();
    await overlord.close();
    await canvas.close?.();
  }
});
