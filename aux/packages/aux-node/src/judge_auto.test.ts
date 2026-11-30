// v0.11.1 D45/D48: a mission left in judging (all goals met, or no goals) ends done by itself when the overlord starts.
// Real mission store and queue in a temp dir; only the fleet core is a fake ledger that survives the "restart".
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { FleetDelivery } from "./fleet.ts";
import { FleetTasks, TaskStore } from "../../fleet/src/queue/index.ts";
import { startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";

interface Ev {
  seq: number;
  event_id: string;
  kind: string;
  ts: string;
  payload: Record<string, unknown>;
}

class FakeCore implements MissionsCorePort {
  readonly role = "overlord";
  ledger: Ev[] = [];
  async hello() {
    return { role: this.role };
  }
  async call<T>(method: string, params?: unknown): Promise<T> {
    if (method === "fleet.send") return { msg_id: "msg-1" } as T;
    if (method === "fleet.status") return { nodes: [] } as T;
    if (method === "ledger.append") return (await this.ledgerAppend((params as { events: Array<{ kind: string; payload?: unknown }> }).events)) as T;
    throw new Error(`unexpected ${method}`);
  }
  subscribe(_kinds: string[], _cb: (d: FleetDelivery) => void) {
    return () => {};
  }
  async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
    return events.map((e) => {
      const seq = this.ledger.length + 1;
      this.ledger.push({ seq, event_id: `ev-${seq}`, kind: e.kind, ts: new Date().toISOString(), payload: (e.payload ?? {}) as Record<string, unknown> });
      return { event_id: `ev-${seq}`, seq, hash: "h" };
    });
  }
  async ledgerRead(from_seq: number, limit: number) {
    return this.ledger.filter((e) => e.seq >= from_seq).slice(0, limit);
  }
  async reply() {}
}

const row = (criterion: number, verdict: string) => ({ criterion, text: `goal ${criterion}`, verdict, evidence_refs: [], reason: "" });

/** A mission that sits in judging with the given judgement on the ledger, then the overlord restarts on the same state. */
async function restartWith(criteria: unknown[]): Promise<{ state: string; core: FakeCore; h2: MissionsHandle; id: string }> {
  const core = new FakeCore();
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "judge-auto-"));
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "judge-auto-cfg-"));
  const h1 = (await startMissions({ core: null, missionsCore: core, stateDir, configDir, pollMs: 60_000 })) as MissionsHandle;
  const web1 = h1.web as any;
  let id = "";
  try {
    id = ((await web1.createMission({ text: "Watch the load" }, "human:owner")) as { mission: { mission_id: string } }).mission.mission_id;
    const r = await web1.takeWork({ mission_id: id, node: "n1", machine_name: "box", request: { instruction: "Monitor the load", watch: { every_minutes: 5 } } });
    const q = new FleetTasks({ store: new TaskStore(path.join(stateDir, "fleet.db")), append: (evs) => core.ledgerAppend(evs) });
    await q.record("task_claimed", { task_id: r.task_id, run_id: "run-1", mission_id: id, claimed_by: "n1" });
    await q.record("task_progress", { task_id: r.task_id, run_id: "run-1", mission_id: id, text: "First look done; watching." });
    await h1.poll();
    await web1.cancelWorkTask(r.task_id, "n1");
    await h1.poll();
    assert.equal(web1.getPlan(id).mission.state, "judging", "no agent turn runs here, so the mission is left judging");
    await core.ledgerAppend([{ kind: "mission_goal_judgement", payload: { mission_id: id, judgement_id: "j-1", criteria, by: "overlord" } }]);
    await h1.poll();
    assert.equal(web1.getPlan(id).mission.state, "judging", "still stuck: the first handle already ran its start check");
  } finally {
    await h1.close();
  }
  const h2 = (await startMissions({ core: null, missionsCore: core, stateDir, configDir, pollMs: 60_000 })) as MissionsHandle;
  await h2.poll();
  return { state: (h2.web as any).getPlan(id).mission.state, core, h2, id };
}

test("a stuck mission whose latest judgement is all met ends done on start (actor overlord, 'all goals met')", async () => {
  const { state, core, h2, id } = await restartWith([row(1, "met"), row(2, "met")]);
  try {
    assert.equal(state, "done");
    const c = core.ledger.find((e) => e.kind === "mission_goal_confirmed")!;
    assert.deepEqual([c.payload.mission_id, c.payload.by, c.payload.note, c.payload.outcome], [id, "overlord", "all goals met", "done"]);
    const change = core.ledger.filter((e) => e.kind === "mission_state_change").at(-1)!;
    assert.deepEqual([change.payload.to, change.payload.by], ["done", "overlord"]);
  } finally {
    await h2.close();
  }
});

test("a stuck mission whose latest judgement has 0 rows (Testrun 5) ends done on start", async () => {
  const { state, core, h2 } = await restartWith([]);
  try {
    assert.equal(state, "done");
    assert.equal(core.ledger.find((e) => e.kind === "mission_goal_confirmed")!.payload.note, "no success goals");
  } finally {
    await h2.close();
  }
});

test("a stuck mission with one unmet goal keeps waiting for the owner; a second start does nothing more", async () => {
  const { state, core, h2 } = await restartWith([row(1, "met"), row(2, "unmet")]);
  try {
    assert.equal(state, "judging");
    assert.ok(!core.ledger.some((e) => e.kind === "mission_goal_confirmed"));
    await h2.poll();
    assert.equal((h2.web as any).getPlan(Object.values((h2.web as any).listMissions()).map((m: any) => m.mission_id)[0]).mission.state, "judging");
  } finally {
    await h2.close();
  }
});
