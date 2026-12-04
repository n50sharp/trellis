// R111 rework 2: a minion answers the overlord's terminal.run cleanup_op with terminal.out cleanup_result (its own windows,
// the overlord's list of unfinished missions), and its terminal never runs that payload as a command.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { FleetDelivery } from "./fleet.ts";
import type { MissionsCorePort } from "./missions.ts";
import { startServices } from "./wire_services.ts";
import { createAuxTurns } from "./wire_turns.ts";

class FakeCore implements MissionsCorePort {
  calls: Array<{ method: string; params: any }> = [];
  cbs: Array<{ kinds: string[]; cb: (d: FleetDelivery) => void }> = [];
  async hello() { return { role: "minion" }; }
  async call<T>(method: string, params?: unknown): Promise<T> {
    this.calls.push({ method, params });
    if (method === "fleet.send") return {} as T;
    if (method === "term.run") return { exit_code: 0, output: "ran", truncated: false, decision: "ask_approved" } as T;
    throw new Error(`unexpected ${method}`);
  }
  subscribe(kinds: string[], cb: (d: FleetDelivery) => void) { this.cbs.push({ kinds, cb }); return () => {}; }
  async ledgerAppend(events: Array<{ kind: string }>) { return events.map((_e, i) => ({ event_id: `ev-${i}`, seq: i + 1, hash: "h" })); }
  async ledgerRead() { return []; }
  async reply() {}
  emit(kind: string, payload: unknown) { for (const s of this.cbs.filter((c) => c.kinds.includes(kind))) s.cb({ from: "ov", envelope: { kind, sender: "ov", payload } }); }
}

async function until(cond: () => boolean, what: string, ms = 8000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

test("minion: terminal.run cleanup_op is answered with cleanup_result and never run as a command", async () => {
  const core = new FakeCore();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleanup-min-"));
  const errors: unknown[] = [];
  const services = await startServices({
    core: null,
    stateDir: path.join(dir, "state"),
    fleetCore: core,
    missionsCore: core,
    onError: (e) => errors.push(e),
    connectTurns: () => createAuxTurns({ async call() { return { agents: [{ agent: "worker" }] } as never; }, onNotification() {} }),
  });
  try {
    core.emit("terminal.run", { request_id: "c1", command: "cleanup_op", approved_by: "human:owner", cleanup_op: { op: "list", label: "Laptop", unfinished: [] } });
    core.emit("terminal.run", { request_id: "c2", command: "cleanup_op", approved_by: "human:owner", cleanup_op: { op: "panes" } });
    const outs = (): Array<Record<string, any>> => core.calls.filter((c) => c.method === "fleet.send" && c.params.kind === "terminal.out").map((c) => c.params.payload);
    await until(() => outs().length === 2, "two terminal.out answers");
    assert.deepEqual(outs().find((o) => o.request_id === "c1")!.cleanup_result, { items: [] });
    assert.deepEqual(outs().find((o) => o.request_id === "c2")!.cleanup_result, { panes: [] });
    assert.ok(!core.calls.some((c) => c.method === "term.run"), "the terminal never ran the clean-up op as a command");
    assert.deepEqual(errors, []);
  } finally {
    await services.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
