// Entry test (T212): terminal.run reaches the terminal handler through startServices -> startFleet (minion branch);
// the node's core term.run gets the message's approved_by and terminal.out goes back via fleet.send.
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
  role = "minion";
  calls: Array<{ method: string; params: any }> = [];
  cbs: Array<{ kinds: string[]; cb: (d: FleetDelivery) => void }> = [];
  agents: Array<{ agent: string }>;
  constructor(agents: Array<{ agent: string }>) {
    this.agents = agents;
  }
  async hello() {
    return { role: this.role };
  }
  async call<T>(method: string, params?: unknown): Promise<T> {
    this.calls.push({ method, params });
    if (method === "term.run") return { exit_code: 0, output: "hi\n", truncated: false, decision: "ask_approved" } as T;
    if (method === "fleet.send") return {} as T;
    throw new Error(`unexpected ${method}`);
  }
  subscribe(kinds: string[], cb: (d: FleetDelivery) => void) {
    this.cbs.push({ kinds, cb });
    return () => {};
  }
  async ledgerAppend(events: Array<{ kind: string }>) {
    return events.map((_e, i) => ({ event_id: `ev-${i}`, seq: i + 1, hash: "h" }));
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

async function boot(core: FakeCore) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tui-"));
  const errors: unknown[] = [];
  const services = await startServices({
    core: null,
    stateDir: path.join(dir, "state"),
    fleetCore: core,
    missionsCore: core,
    onError: (e) => errors.push(e),
    connectTurns: () => createAuxTurns({ async call() { return { agents: core.agents } as never; }, onNotification() {} }),
  });
  return { services, errors };
}

const sent = (core: FakeCore) => core.calls.filter((c) => c.method === "fleet.send" && c.params.kind === "terminal.out");

test("minion: terminal.run calls core term.run with approved_by and answers terminal.out", async () => {
  const core = new FakeCore([{ agent: "worker" }]);
  const { services, errors } = await boot(core);
  try {
    assert.equal(core.cbs.filter((c) => c.kinds.includes("terminal.run")).length, 1, "registered once");
    core.emit("terminal.run", { request_id: "r1", command: "echo hi", approved_by: "owner" });
    await until(() => sent(core).length === 1, "terminal.out");
    const t = core.calls.find((c) => c.method === "term.run")!;
    assert.equal(t.params.approved_by, "owner");
    assert.equal(t.params.agent, "worker");
    assert.equal(sent(core)[0]!.params.payload.output, "hi\n");
    assert.equal(sent(core)[0]!.params.payload.request_id, "r1");
    assert.deepEqual(errors, []);
  } finally {
    await services.close();
  }
});

test("minion: a redelivered terminal.run runs the command once", async () => {
  const core = new FakeCore([{ agent: "worker" }]);
  const { services } = await boot(core);
  try {
    core.emit("terminal.run", { request_id: "r3", command: "echo hi", approved_by: "owner" });
    await until(() => sent(core).length === 1, "terminal.out");
    core.emit("terminal.run", { request_id: "r3", command: "echo hi", approved_by: "owner" });
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(core.calls.filter((c) => c.method === "term.run").length, 1);
  } finally {
    await services.close();
  }
});

test("minion: no agent answers terminal.out with an error instead of dropping", async () => {
  const core = new FakeCore([]);
  const { services } = await boot(core);
  try {
    core.emit("terminal.run", { request_id: "r2", command: "ls", approved_by: "owner" });
    await until(() => sent(core).length === 1, "terminal.out");
    assert.equal(sent(core)[0]!.params.payload.error, "no agent on this machine");
    assert.ok(!core.calls.some((c) => c.method === "term.run"));
  } finally {
    await services.close();
  }
});

test("wireUiMinion dispose unregisters", async () => {
  const { wireUiMinion } = await import("./wire_ui_minion.ts");
  let off = 0;
  const port = { subscribe: () => () => void off++ } as never;
  const d = wireUiMinion({ port, agent: async () => undefined, onError() {} });
  await d();
  assert.equal(off, 1);
});
