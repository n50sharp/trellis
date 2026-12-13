// T163: minion trust wiring on the real startFleet path (fake core, fake controller capturing the gate).
// R73 (Cheng 30 Nov): approval is per RUN (runner/run.ts, run_approvals.ts), never per act: in every mode the minion's
// pane gate allows the act and only records the mode. Apprentice asks before the task starts, Operator and Supervisor never.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { PaneController } from "../../pane/src/controller/pane.ts";
import { fakeBrowser, fakeCore } from "../../pane/src/controller/fake.ts";

import type { ActInfo, ModeGate } from "../../pane/src/index.ts";
import { runApprovals } from "../../mission/src/trust/run_approvals.ts";
import { startFleet } from "./fleet.ts";
import { FakeMissionsCore, paneCall, spawnMain, startFakeCore, tempEndpoint, waitFor, writeConfig } from "./testutil.ts";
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
  const port = new FakeMissionsCore("minion");
  return {
    port,
    emit: (kind: string, payload: unknown) => port.deliver(kind, "ov", payload),
  };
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
  const d = gate()(act({ mission_id: "m1" }));
  assert.deepEqual([d.decision, d.mode, d.rule], ["allow", "operator", "mode_operator"], "Operator: no approval on the minion");
  assert.equal(runApprovals.modeOf("m1"), "operator", "the node remembers the mode for the runner and the page");
});

test("supervisor + sop_allow allows a covered act", () => {
  const { emit, gate } = setup();
  emit("task.assign", { task_id: "t1", mission_id: "m1", body: { mode: "supervisor", sop_allow: [{ kinds: ["click"], app_origins: ["https://app.example.test"] }] } });
  assert.equal(gate()(act({ mission_id: "m1" })).decision, "allow");
});

test("R73 every mode allows every act on a minion: no per-act confirm, no draft", () => {
  const { emit, gate } = setup();
  for (const mode of ["advisor", "operator", "supervisor"]) {
    emit("mission.mode", { mission_id: `m-${mode}`, mode, sop_allow: [], seq: 1 });
    for (const a of [act({ mission_id: `m-${mode}` }), act({ mission_id: `m-${mode}`, irreversible: true, irreversible_class: "payment" as never, label: "Pay now" })]) {
      const d = gate()(a);
      assert.equal(d.decision, "allow", `${mode} ${a.label}`);
      assert.equal(d.mode, mode);
    }
  }
});

test("mission.mode updates the next act; older seq ignored", () => {
  const { emit, gate } = setup();
  emit("mission.mode", { mission_id: "m1", mode: "advisor", sop_allow: [], seq: 5 });
  assert.equal(gate()(act({ mission_id: "m1" })).mode, "advisor");
  emit("mission.mode", { mission_id: "m1", mode: "operator", sop_allow: [], seq: 3 });
  assert.equal(gate()(act({ mission_id: "m1" })).mode, "advisor", "older seq ignored");
  emit("mission.mode", { mission_id: "m1", mode: "supervisor", sop_allow: [], seq: 6 });
  assert.equal(gate()(act({ mission_id: "m1" })).mode, "supervisor", "a newer one applies to the next act");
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
  assert.deepEqual([gate!(act({ mission_id: "m1" })).decision, gate!(act({ mission_id: "m1" })).mode], ["allow", "advisor"]);
  await (h as { stop?: () => Promise<void> }).stop?.();
});

test("a real pane act stamped m1 is no longer drafted after mission.mode advisor (R73: Apprentice asks per run, not per act)", async () => {
  const { port, emit } = fakePort();
  const core = fakeCore({ decision: "approve" });
  const ctl = new PaneController({ api: core.api, minion: "minion-1" });
  wireTrustMinion({ port, paneController: ctl, onError: (e) => assert.fail(String(e)) });
  const res = await ctl.open({ agentId: "agent-a", sessionId: "s-1", url: "https://shop.example.test/orders", stamp: { mission_id: "m1", task_id: "t1" } });
  const id = res.pane.pane_id;
  const ref = (await ctl.get(id)!.actor.driver.snapshot()).refs.find((x) => x.name === "View order")!.ref;
  emit("mission.mode", { mission_id: "m1", mode: "advisor", sop_allow: [], seq: 1 });
  const r = await ctl.act(id, "agent-a", { kind: "click", ref });
  assert.notEqual(r.error?.code, "mode_drafted");
  assert.notEqual(r.error?.code, "mode_confirm");
  await ctl.closeAll("stop");
});

test("main.ts passes the pane controller into the services context", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t163-main-"));
  const browser = fakeBrowser({ log: [], events: [] });
  let releaseTurn: (() => void) | undefined;
  const turnGate = new Promise<void>((r) => {
    releaseTurn = r;
  });
  let turnStarted = false;
  const core = await startFakeCore(dir, {
    role: "minion",
    paneEnabled: true,
    liveEnabled: true,
    ledgerArray: true,
    onPaneCdp: (socket, _p, initialBuf) => {
      if (initialBuf.length > 0) browser.stream.writable.write(initialBuf);
      socket.pipe(browser.stream.writable);
      browser.stream.readable.pipe(socket);
      socket.on("close", () => browser.end());
    },
    onAgent: async (ctx) => {
      ctx.peer.handle("turn.run", async (raw) => {
        const p = raw as { session_id: string; turn_id: string };
        ctx.peer.notify("event", { agent: ctx.agent, session_id: p.session_id, turn_id: p.turn_id, type: "turn_start", data: { model: "claude-sonnet-4-6" } });
        turnStarted = true;
        await turnGate;
        const usage = { input: 1, output: 1, cache_read: 0, cache_write: 0, cost: 0 };
        ctx.peer.notify("event", { agent: ctx.agent, session_id: p.session_id, turn_id: p.turn_id, type: "message_end", data: { content: [{ type: "text", text: '{"summary":"ok"}' }] } });
        ctx.peer.notify("event", { agent: ctx.agent, session_id: p.session_id, turn_id: p.turn_id, type: "turn_end", data: { stop_reason: "end", usage } });
        return { stop_reason: "end", usage };
      });
      await ctx.peer.call("bus.hello", { agent: ctx.agent, launch_id: ctx.launchId, version: "0.1.0" });
    },
  });
  const paneSocket = tempEndpoint(dir, "pane");
  const main = await spawnMain({
    socket: core.endpoint,
    auxSocket: tempEndpoint(dir, "aux"),
    configDir: writeConfig(dir, { "agents/coder.toml": 'schema_version = 1\npersona = "Coder"\nrole = "coder"\nmodel = "claude-sonnet-4-6"\n' }),
    stateDir: path.join(dir, "state"),
    env: { TRELLIS_PANE_SOCKET: paneSocket },
  });
  try {
    await waitFor(
      () =>
        core.requests.some(
          (r) => r.method === "fleet.subscribe" && Array.isArray((r.params as { kinds?: string[] })?.kinds) && (r.params as { kinds: string[] }).kinds.includes("mission.mode"),
        ) &&
        core.requests.some(
          (r) => r.method === "fleet.subscribe" && Array.isArray((r.params as { kinds?: string[] })?.kinds) && (r.params as { kinds: string[] }).kinds.includes("task.assign"),
        ),
      5000,
      "mission.mode and task.assign subscribe",
    );
    core.pushFleet(
      "task.assign",
      {
        task_id: "t1",
        run_id: "r1",
        mission_id: "m1",
        agent: "coder",
        title: "orders",
        instruction: "orders",
        body: JSON.stringify({ mission_id: "m1", app: { app_id: "shop", source: "web", origin: "https://shop.example.test/orders" } }),
      },
      "ov",
    );
    let paneId = "";
    await waitFor(async () => {
      if (!turnStarted) return false;
      const list = await paneCall(paneSocket, "pane.list", { agent_id: "coder" });
      const panes = (list.result as { panes?: Array<{ pane_id: string }> } | undefined)?.panes ?? [];
      if (panes.length === 0) return false;
      paneId = panes[0]!.pane_id;
      return true;
    }, 5000, "mission task opens stamped pane");

    const snap = await paneCall(paneSocket, "pane.snapshot", { agent_id: "coder", pane_id: paneId });
    const ref = /\[(\w+)\]\s+button\s+"?View order"?/.exec(String((snap.result as { text: string }).text))?.[1];
    assert.ok(ref, `expected View order ref in snapshot: ${JSON.stringify(snap)}`);

    let lastAct: unknown;
    await waitFor(async () => {
      core.pushFleet("mission.mode", { mission_id: "m1", mode: "advisor", sop_allow: [], seq: 1 }, "ov");
      await new Promise((r) => setTimeout(r, 25));
      lastAct = await paneCall(paneSocket, "pane.act", { agent_id: "coder", pane_id: paneId, request: { kind: "click", ref } });
      return core.ledger.some((e) => {
        const p = e.payload as { mode?: string; mode_rule?: string };
        return e.kind === "pane_action" && p.mode === "advisor" && p.mode_rule === "mode_advisor";
      });
    }, 5000, `pane_action stamped with mode advisor (lastAct=${JSON.stringify(lastAct)})`);
  } finally {
    releaseTurn?.();
    await main.close();
    await core.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("supervisor: a hit names the SOP the entry came from (mode_rule sop:<name>)", () => {
  const { emit, gate } = setup();
  emit("mission.mode", { mission_id: "m1", mode: "supervisor", sop_names: ["sop-a"], sop_allow: [{ kinds: ["click"], labels: ["Acknowledge"], sop: "sop-a" }], seq: 2 });
  const hit = gate()(act({ mission_id: "m1", label: "Acknowledge" }));
  assert.deepEqual([hit.decision, hit.rule], ["allow", "sop:sop-a"]);
  const miss = gate()(act({ mission_id: "m1", label: "Refresh" }));
  assert.deepEqual([miss.decision, miss.rule], ["allow", "mode_supervisor"], "Supervisor: nothing outside the list is asked either");
});

test("local: true also takes the node's own deliveries (feedLocalMode): the main machine gets mission.mode without a fleet message", () => {
  const { port } = fakePort();
  let g: ModeGate | null = null;
  const off = wireTrustMinion({ port, paneController: { setModeGate: (x: ModeGate | null) => void (g = x) }, onError: (e) => assert.fail(String(e)), local: true });
  feedLocalMode("mission.mode", { mission_id: "m1", mode: "operator", sop_allow: [], seq: 1 });
  assert.equal(g!(act({ mission_id: "m1" })).mode, "operator");
  feedLocalMode("mission.mode", { mission_id: "m1", mode: "advisor", sop_allow: [], seq: 2 });
  assert.equal(g!(act({ mission_id: "m1" })).mode, "advisor");
  off();
  assert.equal(g, null, "disposed: the gate is removed");
  feedLocalMode("mission.mode", { mission_id: "m2", mode: "operator", sop_allow: [], seq: 1 }); // no listener left: must not throw
});
