// R205-E aux-node live wiring: startMissions + missionAgentPort + createAuxTurns behind a lazy wrapper
// (omitting .warm, like wire_services.ts) + nodeContextMeter() warms on arrival during operator approval wait
// and rolls over to mission:<id>:2 after 3 compaction events without losing task tracking in missions.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import * as minion from "../../fleet/src/minion/index.ts";
import { runApprovals } from "../../mission/src/trust/run_approvals.ts";
import { nodeContextMeter } from "../../mission/src/web/context_meter.ts";
import { workNoteSender, type FleetDelivery } from "./fleet.ts";
import { startMissions, type MissionLedgerEvent, type MissionsCorePort, type MissionsHandle } from "./missions.ts";
import { createAuxTurns, minionAgentsPort, missionAgentPort, type AuxRpc, type AuxTurns } from "./wire_turns.ts";

const ORIGIN = "http://127.0.0.1:42004";
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function until(pred: () => boolean, what: string, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

async function waitIdle(runner: minion.TaskRunner, ms = 2000): Promise<void> {
  let done = false;
  await Promise.race([
    runner.idle().then(() => {
      done = true;
    }),
    sleep(ms),
  ]);
  if (!done) assert.fail(`timed out waiting ${ms}ms for TaskRunner.idle()`);
}

class FakeMissionsCore implements MissionsCorePort {
  role = "minion";
  readonly ledger: MissionLedgerEvent[] = [];
  readonly fleetSent: Array<{ kind: string; payload: Record<string, unknown> }> = [];

  async hello() {
    return { role: this.role, node_id: "n-r205e-warm" };
  }

  async call<T>(method: string, params?: unknown): Promise<T> {
    if (method === "fleet.send") {
      const p = params as { kind?: string; payload?: Record<string, unknown> } | undefined;
      if (p?.kind && p.payload) this.fleetSent.push({ kind: p.kind, payload: p.payload });
      return { msg_id: `msg-${this.fleetSent.length}` } as T;
    }
    if (method === "blob.put") return { sha256: "sha256:blob" } as T;
    if (method === "fleet.status") return { state: "connected", overlord: "ov-1" } as T;
    return {} as T;
  }

  subscribe(_kinds: string[], _cb: (d: FleetDelivery) => void) {
    return () => {};
  }

  async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
    return events.map((e) => {
      const seq = this.ledger.length + 1;
      this.ledger.push({
        seq,
        event_id: `ev-${seq}`,
        kind: e.kind,
        ts: new Date().toISOString(),
        payload: e.payload ?? {},
      });
      return { event_id: `ev-${seq}`, seq, hash: "h" };
    });
  }

  async ledgerRead(from_seq: number, limit: number) {
    return this.ledger.filter((e) => e.seq >= from_seq).slice(0, limit);
  }

  async ledgerReadImported() {
    return [];
  }

  async reply() {}
}

async function setup(t: TestContext) {
  const prevPause = process.env["KHEIRA_STEP_PAUSE_MS"];
  process.env["KHEIRA_STEP_PAUSE_MS"] = "0";

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r205e-warm-wiring-"));
  const stateDir = path.join(dir, "state");
  const configDir = path.join(dir, "config");
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });

  const rpcCalls: Array<{ method: string; params: unknown }> = [];
  const errors: unknown[] = [];
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  let notifyEvent: (params: unknown) => void = () => {};
  let turnSeq = 0;
  let onTurnStart: (() => void) | undefined;

  const rpc: AuxRpc = {
    async call<T = unknown>(method: string, params?: unknown): Promise<T> {
      rpcCalls.push({ method, params });
      if (method === "events.subscribe") return { ok: true } as T;
      if (method === "agent.list") return { agents: [{ agent: "worker" }] } as T;
      if (method === "session.warm") return { ok: true } as T;
      if (method === "chat.cancel" || method === "chat.steer") return { ok: true } as T;
      if (method === "chat.btw") return { text: "ok" } as T;
      if (method === "chat.send") {
        const p = (params ?? {}) as { agent?: string; session_id?: string };
        const turn_id = `turn-${++turnSeq}`;
        const agent = p.agent ?? "worker";
        const session_id = p.session_id ?? "mission:m-aux-warm";
        setImmediate(() => {
          onTurnStart?.();
          notifyEvent({
            agent,
            session_id,
            turn_id,
            type: "message_end",
            data: { content: [{ type: "text", text: "Done. Step done: yes" }] },
          });
          notifyEvent({
            agent,
            session_id,
            turn_id,
            type: "turn_end",
            data: { stop_reason: "end" },
          });
        });
        return { session_id, turn_id } as T;
      }
      throw new Error(`unexpected RPC method: ${method}`);
    },
    onNotification(method, cb) {
      if (method === "event") notifyEvent = cb;
    },
  };

  const turns = await createAuxTurns(rpc);
  // Intentionally omit `.warm` from the lazy wrapper, matching wire_services.ts:530.
  const lazy: Pick<AuxTurns, "turn" | "cancel" | "listAgents" | "steer"> = {
    turn: (a, text, o) => turns.turn(a, text, o),
    cancel: (a, s) => turns.cancel(a, s),
    listAgents: () => turns.listAgents(),
    steer: (a, s, text, by) => turns.steer(a, s, text, by),
  };

  const missionsCore = new FakeMissionsCore();
  const handle = (await startMissions({
    core: null,
    missionsCore,
    stateDir,
    configDir,
    appHost: {
      open: async (p) => ({ pane_id: `pane-${p.mission_id}` }),
      close: async () => undefined,
      closeMission: async () => [],
    },
    missionAgent: missionAgentPort(lazy),
    missionSteps: { look: async () => ['page "App"', 'text "ready"'] },
    onError: (err) => errors.push(err),
  })) as MissionsHandle;
  assert.equal(handle.role, "minion");
  assert.ok(handle.runner, "startMissions returned minion MissionRunner");

  const baseSender: minion.FleetSender = {
    send: async (kind, payload) => {
      sent.push({ kind, payload: payload as Record<string, unknown> });
    },
  };
  const taskRunner = new minion.TaskRunner({
    sender: handle.runner.sender(workNoteSender(baseSender)),
    agents: handle.runner.agents(minionAgentsPort(lazy)),
    defaultAgent: "worker",
    storeResult: handle.runner.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
    onError: (err) => errors.push(err),
  });

  const assigned: string[] = [];
  t.after(async () => {
    for (const id of assigned) {
      handle.runner?.stopTask(id);
      runApprovals.cancelTask(id);
    }
    await Promise.race([taskRunner.idle(), sleep(1500)]);
    taskRunner.close();
    await handle.close();
    if (prevPause === undefined) delete process.env["KHEIRA_STEP_PAUSE_MS"];
    else process.env["KHEIRA_STEP_PAUSE_MS"] = prevPause;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const assignMissionTask = async (mission_id: string, task_id: string, mode: "operator" | "supervisor") => {
    assigned.push(task_id);
    const meta = [
      {
        step_no: 1,
        instruction: `Run ${task_id} on the app`,
        goal: "page is ready",
        done_when: "the page is ready",
        kind: "once",
        way_hint: "agent",
      },
    ];
    await taskRunner.assign({
      task_id,
      run_id: `run-${task_id}`,
      mission_id,
      app_id: "app-1",
      app: { app_id: "app-1", source: "web", origin: ORIGIN, name: "App" },
      body: JSON.stringify({
        mission_id,
        mission_name: "Aux Warm Mission",
        objective: "Verify warm and rollover",
        app_origin: ORIGIN,
        instruction: "do the step",
        steps: meta.map((s) => s.instruction),
        steps_meta: meta,
        mode,
      }),
    } as never);
  };

  return {
    handle,
    taskRunner,
    rpcCalls,
    sent,
    errors,
    assignMissionTask,
    setOnTurnStart: (fn: (() => void) | undefined) => {
      onTurnStart = fn;
    },
  };
}

test("R205-E aux-node wiring A: lazy createAuxTurns warms mission:m-aux-warm during operator start approval wait", async (t) => {
  const r = await setup(t);
  await r.assignMissionTask("m-aux-warm", "t-aux-warm-a1", "operator");

  await until(() => runApprovals.pending("m-aux-warm").length === 1, "operator start approval");
  await until(
    () =>
      r.rpcCalls.some(
        (c) =>
          c.method === "session.warm" &&
          (c.params as { agent?: string; session_id?: string })?.agent === "worker" &&
          (c.params as { session_id?: string })?.session_id === "mission:m-aux-warm",
      ),
    'RPC "session.warm" with { agent: "worker", session_id: "mission:m-aux-warm" }',
    1000,
  );
  assert.equal(runApprovals.pending("m-aux-warm").length, 1, "still waiting on operator approval when warmed");

  const approval = runApprovals.pending("m-aux-warm")[0]!;
  assert.equal(runApprovals.decide(approval.id, "approve", "owner"), true);
  await waitIdle(r.taskRunner);
  assert.equal(r.taskRunner.state("t-aux-warm-a1"), "done");
  assert.deepEqual(r.errors, [], `unexpected errors: ${r.errors.map(String).join("; ")}`);
});

test("R205-E aux-node wiring B: 3 nodeContextMeter compaction events roll over task 2 to mission:m-aux-warm:2 while keeping missions.ts tracking", async (t) => {
  const r = await setup(t);

  await r.assignMissionTask("m-aux-warm", "t-aux-warm-b1", "supervisor");
  await waitIdle(r.taskRunner);
  assert.equal(r.taskRunner.state("t-aux-warm-b1"), "done");

  const meter = nodeContextMeter();
  for (let i = 0; i < 3; i++) {
    meter.feed({ agent: "worker", session_id: "mission:m-aux-warm", type: "compaction", data: {} });
  }

  const callsBeforeTask2 = r.rpcCalls.length;
  let trackedMissionDuringTurn: string | undefined;
  let currentMissionDuringTurn: string | undefined;
  r.setOnTurnStart(() => {
    trackedMissionDuringTurn = r.handle.runner?.missionOfAgent("worker");
    currentMissionDuringTurn = r.handle.runner?.currentMission()?.id;
  });

  await r.assignMissionTask("m-aux-warm", "t-aux-warm-b2", "supervisor");
  await waitIdle(r.taskRunner);
  r.setOnTurnStart(undefined);

  assert.equal(r.taskRunner.state("t-aux-warm-b2"), "done");
  assert.equal(trackedMissionDuringTurn, "m-aux-warm", "missionOfAgent keeps tracking m-aux-warm during rolled-over turn");
  assert.equal(currentMissionDuringTurn, "m-aux-warm", "currentMission keeps tracking m-aux-warm during rolled-over turn");

  const task2TurnCalls = r.rpcCalls
    .slice(callsBeforeTask2)
    .filter((c) => c.method === "chat.send" || c.method === "turn.run");
  assert.ok(task2TurnCalls.length >= 1, "task 2 ran at least one turn RPC");
  assert.ok(
    task2TurnCalls.every((c) => (c.params as { session_id?: string })?.session_id === "mission:m-aux-warm:2"),
    `expected task 2 turns on mission:m-aux-warm:2, got ${task2TurnCalls.map((c) => JSON.stringify(c.params)).join("; ")}`,
  );
  assert.ok(
    r.sent.some((s) => s.kind === "task.result" && s.payload["task_id"] === "t-aux-warm-b2" && s.payload["mission_id"] === "m-aux-warm"),
    "task 2 emitted task.result with mission_id m-aux-warm",
  );
  assert.deepEqual(r.errors, [], `unexpected errors: ${r.errors.map(String).join("; ")}`);
});
