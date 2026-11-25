// Entry test (T183): update.offer reaches the drain-and-apply updater through the real startServices -> startFleet minion path.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { FleetDelivery } from "./fleet.ts";
import type { MissionsCorePort } from "./missions.ts";
import { startServices } from "./wire_services.ts";
import { createAuxTurns, type AuxRpc } from "./wire_turns.ts";

class FakeCore implements MissionsCorePort {
  role = "minion";
  coreVersion = "2.0.0";
  ledger: Array<{ seq: number; event_id: string; kind: string; ts: string; payload: Record<string, unknown> }> = [];
  calls: Array<{ method: string; params: unknown }> = [];
  cbs: Array<{ kinds: string[]; cb: (d: FleetDelivery) => void }> = [];
  async hello() {
    return { role: this.role };
  }
  async call<T>(method: string, params?: unknown): Promise<T> {
    this.calls.push({ method, params });
    if (method === "release.apply") return { ok: true } as T;
    if (method === "core.hello") return { core_version: this.coreVersion } as T;
    if (method === "fleet.send") return {} as T;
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
  async ledgerRead() {
    return [];
  }
  async reply() {}
  emit(kind: string, payload: unknown) {
    for (const s of this.cbs.filter((c) => c.kinds.includes(kind))) s.cb({ from: "ov", envelope: { kind, sender: "ov", payload } });
  }
}

async function until(cond: () => boolean, what: string, ms = 8000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

const TARGETS = [{ name: "aux", kind: "aux", ref: "sha256:" + "a".repeat(64), sig_ref: "sha256:" + "b".repeat(64) }];

test("minion: update.offer pauses the intake, waits for the running task, applies and reports draining, applying, done", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "twire-"));
  const prevTmp = process.env.TMPDIR;
  process.env.TMPDIR = dir;
  const core = new FakeCore();
  let notify: (p: unknown) => void = () => {};
  let finish: () => void = () => {};
  const held = new Promise<void>((r) => (finish = r));
  const rpc: AuxRpc = {
    async call<T>(method: string, params?: unknown): Promise<T> {
      if (method === "agent.list") return { agents: [{ agent: "worker" }] } as T;
      if (method === "events.subscribe") return { ok: true } as T;
      if (method === "chat.send") {
        const p = params as { agent: string; session_id: string };
        void held.then(() => {
          const ev = (type: string, data: Record<string, unknown>) => notify({ agent: p.agent, session_id: p.session_id, turn_id: "t1", type, data });
          ev("message_end", { content: [{ type: "text", text: "done: ok" }] });
          ev("turn_end", { stop_reason: "end" });
        });
        return { session_id: p.session_id, turn_id: "t1" } as T;
      }
      throw new Error(`unexpected ${method}`);
    },
    onNotification(m, cb) {
      if (m === "event") notify = cb;
    },
  };
  const errors: unknown[] = [];
  const services = await startServices({
    core: null,
    stateDir: path.join(dir, "state"),
    fleetCore: core,
    missionsCore: core,
    onError: (e) => errors.push(e),
    connectTurns: () => createAuxTurns(rpc),
  });
  try {
    core.emit("task.assign", { task_id: "t-1", run_id: "r-1", body: JSON.stringify({ instruction: "work", app_origin: "https://app.example.test" }), skills: [], caps: {}, request_id: "r-1" });
    await until(() => core.ledger.some((e) => e.kind === "task_claimed"), "task claimed");
    core.emit("update.offer", { offer_id: "o1", version: "2.0.0", targets: TARGETS, drain_s: 30 });
    await until(() => core.ledger.some((e) => e.kind === "update_result"), "draining");
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(!core.calls.some((c) => c.method === "release.apply"), "waits for the running task");
    finish();
    await until(() => core.ledger.filter((e) => e.kind === "update_result").length >= 3, "update_result done");
    const phases = core.ledger.filter((e) => e.kind === "update_result").map((e) => e.payload.phase);
    assert.deepEqual(phases, ["draining", "applying", "done"]);
    const apply = core.calls.find((c) => c.method === "release.apply");
    assert.deepEqual((apply!.params as { targets: unknown }).targets, TARGETS);
    assert.deepEqual(errors, []);
  } finally {
    await services.close();
  }
});

test("minion: a pending core offer in the state file is reported done at the next start when versions match", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "twire2-"));
  // fleet.ts hands the aux state dir (startServices stateDir) to wireTailMinion, so the pending file lives there.
  const sdir = path.join(dir, "state");
  fs.mkdirSync(sdir, { recursive: true });
  fs.writeFileSync(path.join(sdir, "pending-update.json"), JSON.stringify({ offer_id: "o2", version: "2.0.0", targets: [{ ...TARGETS[0], name: "core", kind: "core" }] }));
  const core = new FakeCore();
  const errors: unknown[] = [];
  const services = await startServices({
    core: null,
    stateDir: path.join(dir, "state"),
    fleetCore: core,
    missionsCore: core,
    onError: (e) => errors.push(e),
    connectTurns: () => createAuxTurns({ async call() { return { agents: [] } as never; }, onNotification() {} }),
  });
  try {
    await until(() => core.ledger.some((e) => e.kind === "update_result"), "update_result");
    const r = core.ledger.find((e) => e.kind === "update_result")!;
    assert.equal(r.payload.phase, "done");
    assert.equal(r.payload.offer_id, "o2");
    assert.deepEqual(errors, []);
  } finally {
    await services.close();
  }
});
