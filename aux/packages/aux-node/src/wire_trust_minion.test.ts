// T163: minion trust wiring on the real startFleet path (fake core, fake controller capturing the gate).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { PaneController } from "../../pane/src/controller/pane.ts";
import { fakeCore } from "../../pane/src/controller/fake.ts";

import type { ActInfo, ModeGate } from "../../pane/src/index.ts";
import { startFleet, type FleetCorePort, type FleetDelivery } from "./fleet.ts";
import { feedLocalMode, wireTrustMinion } from "./wire_trust_minion.ts";

const act = (o: Partial<ActInfo> = {}): ActInfo => ({
  kind: "click",
  label: "Save",
  origin: "https://app.example.test",
  irreversible: false,
  irreversible_class: "none" as never,
  state_changing: true,
  ...o,
});

function fakePort() {
  const cbs: Array<{ kinds: string[]; cb: (d: FleetDelivery) => void }> = [];
  const port = {
    async hello() {
      return { role: "minion" };
    },
    async call() {
      return {};
    },
    subscribe(kinds: string[], cb: (d: FleetDelivery) => void) {
      cbs.push({ kinds, cb });
      return () => {};
    },
    async ledgerAppend() {
      return [];
    },
    async reply() {},
  } as unknown as FleetCorePort;
  const emit = (kind: string, payload: unknown) =>
    cbs.filter((c) => c.kinds.includes(kind)).forEach((c) => c.cb({ envelope: { kind, payload } } as never));
  return { port, emit };
}

function setup() {
  const { port, emit } = fakePort();
  let gate: ModeGate | null = null;
  const ctl = { setModeGate: (g: ModeGate | null) => void (gate = g) };
  wireTrustMinion({ port, paneController: ctl, onError: (e) => assert.fail(String(e)) });
  return { emit, gate: () => gate! };
}

test("seeds from the task body", () => {
  const { emit, gate } = setup();
  emit("task.assign", { task_id: "t1", mission_id: "m1", body: JSON.stringify({ mode: "operator", sop_allow: [] }) });
  assert.equal(gate()(act({ mission_id: "m1" })).decision, "confirm");
});

test("supervisor + sop_allow allows a covered act", () => {
  const { emit, gate } = setup();
  emit("task.assign", { task_id: "t1", mission_id: "m1", body: { mode: "supervisor", sop_allow: [{ kinds: ["click"], app_origins: ["https://app.example.test"] }] } });
  assert.equal(gate()(act({ mission_id: "m1" })).decision, "allow");
});

test("mission.mode updates the next act; older seq ignored", () => {
  const { emit, gate } = setup();
  emit("mission.mode", { mission_id: "m1", mode: "advisor", sop_allow: [], seq: 5 });
  assert.equal(gate()(act({ mission_id: "m1" })).decision, "draft");
  emit("mission.mode", { mission_id: "m1", mode: "operator", sop_allow: [], seq: 3 });
  assert.equal(gate()(act({ mission_id: "m1" })).decision, "draft");
});

test("unstamped pane gets no mode", () => {
  const { emit, gate } = setup();
  emit("mission.mode", { mission_id: "m1", mode: "advisor", sop_allow: [], seq: 1 });
  const d = gate()(act());
  assert.equal(d.decision, "allow");
  assert.equal(d.mode, undefined);
});

test("startFleet minion branch installs the gate on the passed controller", async () => {
  const { port, emit } = fakePort();
  let gate: ModeGate | null = null;
  const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "t163-"));
  const h = await startFleet({ core: null, fleetCore: port, stateDir: tmp(), configDir: tmp(), tickMs: 60_000, paneController: { setModeGate: (g) => void (gate = g) } } as never);
  assert.ok(gate);
  emit("mission.mode", { mission_id: "m1", mode: "advisor", sop_allow: [], seq: 1 });
  assert.equal(gate!(act({ mission_id: "m1" })).decision, "draft");
  await (h as { stop?: () => Promise<void> }).stop?.();
});

test("a real pane act stamped m1 returns mode_drafted after mission.mode advisor", async () => {
  const { port, emit } = fakePort();
  const core = fakeCore({ decision: "approve" });
  const ctl = new PaneController({ api: core.api, minion: "minion-1" });
  wireTrustMinion({ port, paneController: ctl, onError: (e) => assert.fail(String(e)) });
  const res = await ctl.open({ agentId: "agent-a", sessionId: "s-1", url: "https://shop.example.test/orders", stamp: { mission_id: "m1", task_id: "t1" } });
  const id = res.pane.pane_id;
  const ref = (await ctl.get(id)!.actor.driver.snapshot()).refs.find((x) => x.name === "View order")!.ref;
  emit("mission.mode", { mission_id: "m1", mode: "advisor", sop_allow: [], seq: 1 });
  const r = await ctl.act(id, "agent-a", { kind: "click", ref });
  assert.equal(r.error?.code, "mode_drafted");
  await ctl.closeAll("stop");
});

test("main.ts passes the pane controller into the services context", () => {
  const src = fs.readFileSync(new URL("./main.ts", import.meta.url), "utf8");
  assert.match(src, /startServices\(\{[\s\S]*paneController: panes \? panes\.controller : null/);
});

test("supervisor: a hit names the SOP the entry came from (mode_rule sop:<name>)", () => {
  const { emit, gate } = setup();
  emit("mission.mode", { mission_id: "m1", mode: "supervisor", sop_names: ["sop-a"], sop_allow: [{ kinds: ["click"], labels: ["Acknowledge"], sop: "sop-a" }], seq: 2 });
  const hit = gate()(act({ mission_id: "m1", label: "Acknowledge" }));
  assert.deepEqual([hit.decision, hit.rule], ["allow", "sop:sop-a"]);
  const miss = gate()(act({ mission_id: "m1", label: "Refresh" }));
  assert.deepEqual([miss.decision, miss.rule], ["confirm", "operator_fallback"]);
});

test("local: true also takes the node's own deliveries (feedLocalMode): the main machine gets mission.mode without a fleet message", () => {
  const { port } = fakePort();
  let g: ModeGate | null = null;
  const off = wireTrustMinion({ port, paneController: { setModeGate: (x: ModeGate | null) => void (g = x) }, onError: (e) => assert.fail(String(e)), local: true });
  feedLocalMode("mission.mode", { mission_id: "m1", mode: "operator", sop_allow: [], seq: 1 });
  assert.equal(g!(act({ mission_id: "m1" })).decision, "confirm");
  feedLocalMode("mission.mode", { mission_id: "m1", mode: "advisor", sop_allow: [], seq: 2 });
  assert.equal(g!(act({ mission_id: "m1" })).decision, "draft");
  off();
  assert.equal(g, null, "disposed: the gate is removed");
  feedLocalMode("mission.mode", { mission_id: "m2", mode: "operator", sop_allow: [], seq: 1 }); // no listener left: must not throw
});
