// v1.1.2 R203-D: a step ask cancelled because the mission ended says why, and the overlord logs what ended each run.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";

import { consumeTaskEvent } from "../../fleet/src/dispatch/index.ts";
import { TaskRunner } from "../../fleet/src/minion/index.ts";
import { FleetTasks, TaskProjection, TaskStore } from "../../fleet/src/queue/index.ts";
import { runApprovals } from "../../mission/src/trust/run_approvals.ts";
import { startFleet, type FleetDelivery } from "./fleet.ts";
import { startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";

const MAP = "https://map.example.test";

interface Ev {
  seq: number;
  event_id: string;
  kind: string;
  ts: string;
  payload: Record<string, unknown>;
}

interface LogEntry {
  level: string;
  msg: string;
  [k: string]: unknown;
}

class FakeFleet implements MissionsCorePort {
  ledger: Ev[] = [];
  sent: Array<{ kind: string; to: string; payload: Record<string, unknown> }> = [];
  subs: Array<{ kinds: string[]; cb: (d: FleetDelivery) => void }> = [];
  readonly role = "overlord";
  readonly nodeId = "ov-1";
  async hello() {
    return { role: this.role, node_id: this.nodeId };
  }
  async call<T>(method: string, params?: unknown): Promise<T> {
    if (method === "fleet.status") {
      return { node_id: this.nodeId, nodes: [{ node_id: "n-eff", name: "effibit01", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [MAP] }] } as T;
    }
    if (method === "fleet.send") {
      this.sent.push(params as never);
      return { msg_id: `m-${this.sent.length}` } as T;
    }
    if (method === "ledger.append") return (await this.ledgerAppend((params as { events: Array<{ kind: string; payload?: unknown }> }).events)) as T;
    throw new Error(`unexpected ${method}`);
  }
  subscribe(kinds: string[], cb: (d: FleetDelivery) => void) {
    const sub = { kinds, cb };
    this.subs.push(sub);
    return () => {
      const i = this.subs.indexOf(sub);
      if (i >= 0) this.subs.splice(i, 1);
    };
  }
  emit(kind: string, from: string, payload: unknown) {
    for (const s of [...this.subs]) {
      if (s.kinds.includes(kind)) s.cb({ from, envelope: { kind, sender: from, payload } });
    }
  }
  async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
    return events.map((e) => {
      const seq = this.ledger.length + 1;
      const ev: Ev = { seq, event_id: `ev-${seq}`, kind: e.kind, ts: "2026-12-11T10:00:00Z", payload: (e.payload ?? {}) as Record<string, unknown> };
      this.ledger.push(ev);
      return { event_id: ev.event_id, seq, hash: "h" };
    });
  }
  async ledgerRead(from: number, limit: number) {
    return this.ledger.filter((e) => e.seq >= from).slice(0, limit);
  }
  async reply() {}
}

async function getJson(handler: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean>, url: string) {
  const req = new PassThrough() as unknown as http.IncomingMessage;
  req.method = "GET";
  req.url = url;
  req.headers = {};
  let body = "";
  const res = {
    statusCode: 200,
    setHeader() {},
    writeHead(status: number) {
      (this as { statusCode: number }).statusCode = status;
    },
    end(chunk?: string) {
      if (chunk) body += chunk;
    },
  } as unknown as http.ServerResponse;
  await handler(req, res);
  return JSON.parse(body) as Array<{ msg_id: string; text: string; actions?: Array<{ done?: string }> }>;
}

test("R203-D: stopping a running mission logs mission run ended once, closes step ask with reason, and logs late task.progress at debug", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r203d-"));
  const core = new FakeFleet();
  const logs: LogEntry[] = [];
  const fleetErrors: unknown[] = [];
  const runTurn = async () => ({ text: JSON.stringify({ steps: [{ instruction: "Open the map and click Save", assignee: "minion:n-eff", app_origin: MAP }] }) });

  const h = (await startMissions({
    core: null,
    missionsCore: core,
    stateDir: dir,
    configDir: dir,
    pollMs: 60_000,
    abilitiesTimeoutMs: 20,
    runTurn: runTurn as never,
    onError: () => {},
    log: (e) => logs.push(e),
  })) as MissionsHandle;

  const created = (await h.web!.createMission({ text: "Map", objective: "Save", fields: { machines: ["effibit01"], systems: [MAP] } as never }, "human:cheng")) as {
    mission: { mission_id: string };
  };
  const id = created.mission.mission_id;
  for (let i = 0; i < 100; i++) {
    if ((h.web!.getPlan(id) as { mission: { state: string } } | null)?.mission.state === "planned") break;
    await new Promise((r) => setTimeout(r, 10));
  }
  await h.web!.startMission(id, "human:cheng");
  const t = String(core.ledger.find((e) => e.kind === "task_assigned" && e.payload.mission_id === id)!.payload.task_id);

  // Start fleet on the same fleet.db so we can exercise late task.progress delivery.
  const fleet = await startFleet({
    core: null,
    fleetCore: core,
    stateDir: dir,
    configDir: dir,
    tickMs: 60_000,
    onError: (err) => fleetErrors.push(err),
    log: (e) => logs.push(e),
  });

  try {
    const queue = new FleetTasks({ store: new TaskStore(path.join(dir, "fleet.db")), append: (evs) => core.ledgerAppend(evs as never) as never });
    await queue.record("task_claimed", { task_id: t, run_id: "r1", claimed_by: "n-eff", lease_expires: "2026-12-11T10:05:00Z" });
    await h.poll();

    // Pending minion step ask in runApprovals.
    const { approval, decision } = runApprovals.request({
      mission_id: id,
      task_id: t,
      minion: "n-eff",
      what: "click Save",
      kind: "step",
      mode: "advisor",
      step: 1,
      steps: 1,
      step_text: "click Save",
    });

    await h.web!.stopMission!(id, "human:cheng");
    await h.poll();

    const endedLogs = logs.filter((l) => l.level === "info" && l.msg === "mission run ended" && l.mission_id === id);
    assert.equal(endedLogs.length, 1, "expected exactly one info log for mission run ended");
    const reason = String(endedLogs[0]!.reason ?? "");
    assert.match(reason, /stopped/i);
    assert.equal(endedLogs[0]!.run, 1);
    assert.equal(endedLogs[0]!.by, "human:cheng");

    const cancelSent = core.sent.find((s) => s.kind === "task.cancel" && s.to === "n-eff" && s.payload.task_id === t);
    assert.ok(cancelSent, "expected task.cancel sent to n-eff");
    assert.equal(cancelSent!.payload.reason, reason);

    // Minion side: TaskRunner.cancel forwards reason onto ctx.signal.reason; runApprovals.cancelTask stores reason.
    let signalReason: unknown;
    let cancelResolve: ((out: { stop_reason: string }) => void) | undefined;
    const runner = new TaskRunner({
      sender: { send: async () => ({ msg_id: "m-1" }) },
      agents: {
        listAgents: async () => [{ agent: "a1" }],
        runTurn: async () => new Promise<{ stop_reason: string }>((resolve) => { cancelResolve = resolve; }),
        cancelTurn: async () => { cancelResolve?.({ stop_reason: "cancelled" }); },
      },
      onError: () => {},
    });
    runner.onTask(async (_task, ctx) => {
      ctx.signal.addEventListener("abort", () => {
        signalReason = ctx.signal.reason;
        runApprovals.cancelTask(t, typeof ctx.signal.reason === "string" ? ctx.signal.reason : undefined);
      });
    });
    await runner.assign({ task_id: t, run_id: "r1", agent: "a1", title: "Step", body: "{}" });
    await runner.cancel({ task_id: t, reason });
    assert.equal(signalReason, reason);

    assert.equal(await decision, "deny");
    assert.equal(approval.state, "cancelled");
    assert.equal((approval as { reason?: string }).reason, reason);

    // Chat line reads 'Cancelled: <reason>'.
    const chatRes = await getJson(h.http!, `/mission/api/${id}/chat`);
    const msg = chatRes.find((m) => m.msg_id === approval.id);
    assert.ok(msg, "expected approval message in mission chat");
    assert.equal(msg!.text, `Cancelled: ${reason}`);

    // Late task.progress for the cancelled run logs at debug, not warn.
    const lateConsume = await consumeTaskEvent({ kind: "task.progress", from: "n-eff", payload: { task_id: t, run_id: "r1", text: "late" } }, { queue });
    assert.equal(lateConsume.applied, false);
    assert.equal((lateConsume as { cancelled?: boolean }).cancelled, true);

    const proj = new TaskProjection(new TaskStore(path.join(dir, "fleet.db")));
    const projRes = proj.apply({ seq: 999, event_id: "ev-late", kind: "task_progress", payload: { task_id: t, run_id: "r1", text: "late" } });
    assert.equal(projRes.applied, false);
    assert.equal((projRes as { cancelled?: boolean }).cancelled, true);

    const errsBefore = fleetErrors.length;
    core.emit("task.progress", "n-eff", { task_id: t, run_id: "r1", text: "late" });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(fleetErrors.length, errsBefore, "late task.progress for cancelled run must not warn");
    const debugLogs = logs.filter((l) => l.level === "debug" && l.msg === "late report of a cancelled run");
    assert.equal(debugLogs.length, 1);

    // Other 'not open' cases still warn.
    core.emit("task.progress", "n-eff", { task_id: t, run_id: "r-unknown", text: "bogus" });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(fleetErrors.length, errsBefore + 1, "unknown run must still warn");
  } finally {
    await fleet.close();
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
