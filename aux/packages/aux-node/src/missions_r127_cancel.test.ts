// R127 (Kheira v1.0.9 effibit01, 6 Dec 2026): archiving or stopping a mission ends every task of it for good. Before, the overlord only
// asked the machine (task.cancel); a task whose turn never came back stayed "running" in the overlord's queue, so after the machine's aux
// restart its lease ran out, the queue sent the archived mission's task again, and a live mission's task waited behind it.
// A fake fleet at the edge (core ports) only; the planner's reply is canned.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { FleetTasks, TaskStore } from "../../fleet/src/queue/index.ts";
import { startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";

const MAP = "https://map.example.test";

interface Ev {
  seq: number;
  event_id: string;
  kind: string;
  ts: string;
  payload: Record<string, unknown>;
}

class FakeFleet implements MissionsCorePort {
  ledger: Ev[] = [];
  sent: Array<{ kind: string; to: string; payload: Record<string, unknown> }> = [];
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
  subscribe() {
    return () => {};
  }
  async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
    return events.map((e) => {
      const seq = this.ledger.length + 1;
      const ev: Ev = { seq, event_id: `ev-${seq}`, kind: e.kind, ts: "2026-12-06T10:00:00Z", payload: (e.payload ?? {}) as Record<string, unknown> };
      this.ledger.push(ev);
      return { event_id: ev.event_id, seq, hash: "h" };
    });
  }
  async ledgerRead(from: number, limit: number) {
    return this.ledger.filter((e) => e.seq >= from).slice(0, limit);
  }
}

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r127-"));
  const core = new FakeFleet();
  const runTurn = async () => ({ text: JSON.stringify({ steps: [{ instruction: "Open the map and go to Changi", assignee: "minion:n-eff", app_origin: MAP }] }) });
  const h = (await startMissions({ core: null, missionsCore: core, stateDir: dir, configDir: dir, pollMs: 60_000, abilitiesTimeoutMs: 20, runTurn: runTurn as never, onError: () => {} })) as MissionsHandle;
  const created = (await h.web!.createMission({ text: "Changi", objective: "Changi", fields: { machines: ["effibit01"], systems: [MAP] } as never }, "human:cheng")) as { mission: { mission_id: string } };
  const id = created.mission.mission_id;
  for (let i = 0; i < 100; i++) {
    if ((h.web!.getPlan(id) as { mission: { state: string } } | null)?.mission.state === "planned") break;
    await new Promise((r) => setTimeout(r, 10));
  }
  await h.web!.startMission(id, "human:cheng");
  const t = String(core.ledger.find((e) => e.kind === "task_assigned" && e.payload.mission_id === id)!.payload.task_id);
  return { dir, core, h, id, t };
}

/** The fleet service's own view of the same queue file (it applies the machines' task events there). */
const fleetQueue = (dir: string, core: FakeFleet) => new FleetTasks({ store: new TaskStore(path.join(dir, "fleet.db")), append: (evs) => core.ledgerAppend(evs as never) as never });

const stateIn = (dir: string, task: string): string | undefined => {
  const s = new TaskStore(path.join(dir, "fleet.db"));
  try {
    return s.get(task)?.state;
  } finally {
    s.close();
  }
};

test("archiving a running mission ends its running task in the queue (never sent again) and tells the machine", async () => {
  const { dir, core, h, id, t } = await boot();
  try {
    await fleetQueue(dir, core).record("task_claimed", { task_id: t, run_id: "r1", claimed_by: "n-eff", lease_expires: "2026-12-06T10:05:00Z" });
    await h.poll();
    assert.equal(stateIn(dir, t), "claimed");
    await h.web!.archiveMission!(id, "human:cheng");
    await h.poll();
    const blocked = core.ledger.filter((e) => e.kind === "task_blocked" && e.payload.task_id === t);
    assert.equal(blocked.length, 1);
    assert.equal(blocked[0]!.payload.block_reason, "cancelled");
    assert.equal(blocked[0]!.payload.run_id, "r1", "the machine's run ends with it");
    assert.equal(stateIn(dir, t), "blocked", "the queue will not send it again after the machine restarts");
    assert.ok(core.sent.some((s) => s.kind === "task.cancel" && s.to === "n-eff" && s.payload.task_id === t));
  } finally {
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a queued task of a mission that already ended is ended too when the mission is archived", async () => {
  const { dir, core, h, id, t } = await boot();
  try {
    // the mission was stopped earlier, but its task is still out (its turn never came back); then the owner archives it
    await h.web!.stopMission!(id, "human:cheng");
    const late = (await fleetQueue(dir, core).create({ idempotency_key: "k-late", title: "late step", body: "{}", assignee: "minion:n-eff", mission_id: id } as never)).task.task_id;
    await h.poll();
    assert.equal(stateIn(dir, late), "ready");
    const before = core.sent.length;
    await h.web!.archiveMission!(id, "human:cheng");
    await h.poll();
    assert.equal(stateIn(dir, late), "blocked");
    assert.equal(stateIn(dir, t), "blocked", "the first task was ended by the stop");
    assert.ok(core.sent.slice(before).some((s) => s.kind === "task.cancel" && s.to === "n-eff" && s.payload.task_id === late));
    assert.ok(core.sent.slice(before).some((s) => s.kind === "task.cancel" && s.payload.task_id === t), "a blocked task is told again: its machine may still run it");
  } finally {
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
