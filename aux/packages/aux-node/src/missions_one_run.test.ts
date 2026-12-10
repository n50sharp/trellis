// v1.1.1 D12 (Cheng 10 Dec: "the mission auto restart again"): the REAL overlord mission service keeps one run per mission.
// take_work is refused while the mission's run is still running (no task assigned), a chat request for a new run becomes one
// plan card for the owner, and the mission's question is always the current run's (a 9 Dec blocked row never comes back).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { FleetTasks, TaskStore } from "../../fleet/src/queue/index.ts";
import { pausedQuestion } from "../../mission/src/runner/steps.ts";
import type { FleetDelivery } from "./fleet.ts";
import { startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";

type Ev = { seq: number; event_id: string; kind: string; ts: string; payload: Record<string, unknown> };

const dirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "d12-one-run-"));
  dirs.push(d);
  return d;
}
process.on("exit", () => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

class FakeCore implements MissionsCorePort {
  ledger: Ev[] = [];
  async hello() {
    return { role: "overlord" };
  }
  async call<T>(method: string, params?: unknown): Promise<T> {
    if (method === "fleet.send") return { msg_id: "msg" } as T;
    if (method === "fleet.status") return { nodes: [] } as T;
    if (method === "ledger.append") return (await this.ledgerAppend((params as { events: Array<{ kind: string; payload: Record<string, unknown> }> }).events)) as T;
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
  async ledgerReadImported() {
    return [];
  }
  async reply() {}
}

const QUESTION = (step: number) => pausedQuestion({ step, steps: 8, instruction: "Turn the live flights layer on", done_when: "Live Flights reads ON", tried: ["skill", "agent"], evidence: "page" });
const STEPS8 = ["open the map", "search Changi", "open flights", "turn the layer on", "read the count", "zoom out", "report", "clean up"];

async function overlord(extra: Record<string, unknown> = {}) {
  const core = new FakeCore();
  const stateDir = tmp();
  const h = (await startMissions({ core: null, missionsCore: core, stateDir, configDir: tmp(), pollMs: 60_000, ...extra } as never)) as MissionsHandle;
  const web = h.web as any;
  const q = new FleetTasks({ store: new TaskStore(path.join(stateDir, "fleet.db")), append: (evs) => core.ledgerAppend(evs) });
  const assigned = () => core.ledger.filter((e) => e.kind === "task_assigned").length;
  return { core, h, web, q, assigned };
}

test("D12: take_work for a mission whose run is still running is refused and no task is assigned (the 12:30:45 restart)", async () => {
  const { h, web, q, assigned } = await overlord();
  try {
    const id = (await web.createMission({ text: "Changi flights" }, "human:owner")).mission.mission_id as string;
    const r = await web.takeWork({ mission_id: id, node: "n_eff", machine_name: "effibit01", request: { instruction: "the steps", steps: STEPS8 }, by: "human:owner" });
    await h.poll();
    await q.record("task_claimed", { task_id: r.task_id, run_id: "r-15", claimed_by: "n_eff" });
    await q.record("task_progress", { task_id: r.task_id, run_id: "r-15", text: "Step 1 of 8: open the map" });
    await h.poll();
    assert.equal(web.getPlan(id).mission.state, "running");
    const before = assigned();
    await assert.rejects(
      () => web.takeWork({ mission_id: id, node: "n_eff", machine_name: "effibit01", request: { instruction: "a new 8-step run", steps: STEPS8 }, by: "human:owner" }),
      (err: Error) => /^Run 1 of .+ is still running; stop it first or wait\.$/.test(err.message),
    );
    assert.equal(assigned(), before, "no new task was assigned");
    // a chat request for a new run while it runs: the same plain answer, no plan, no task
    const said = await web.planRun(id, "human:owner");
    assert.match(said.said, /^Run 1 of .+ is still running; stop it first or wait\.$/);
    assert.equal(assigned(), before);
    assert.match(String(web.runBusy(id)), /still running/, "the chat helper is told before it hands anything out");
  } finally {
    await h.close();
  }
});

test("D12: a chat request for a new run of a planned mission gives one plan card for the owner and no assign", async () => {
  const posted: Array<{ mission_id: string; revision: number }> = [];
  const chatApprovals = {
    postPlan: (p: { mission_id: string; revision: number }) => void posted.push(p),
    messages: () => posted.map((p) => ({ approval: { kind: "plan", mission_id: p.mission_id, revision: p.revision, state: "pending" } })),
    setPlanHandler: () => {},
  };
  const { core, h, web, assigned } = await overlord({ chatApprovals });
  try {
    const id = (await web.createMission({ text: "Changi flights" }, "human:owner")).mission.mission_id as string;
    await core.ledgerAppend([
      { kind: "mission_planned", payload: { mission_id: id, revision: 1, by: "overlord", steps: [{ step_no: 1, instruction: "open the map", assignee: "minion:n_eff", app_origin: "https://app.test", criterion_refs: [] }] } },
      { kind: "mission_state_change", payload: { mission_id: id, from: "draft", to: "planned", by: "overlord" } },
    ]);
    await h.poll();
    const a = await web.planRun(id, "human:owner");
    const b = await web.planRun(id, "human:owner");
    assert.equal(posted.length, 1, "one plan card");
    assert.equal(posted[0]!.mission_id, id, "in that mission's chat");
    assert.match(a.said, /approv/i);
    assert.equal(a.said, b.said);
    assert.equal(assigned(), 0, "nothing was assigned before the owner approves");
    assert.equal(web.getPlan(id).mission.state, "planned");
  } finally {
    await h.close();
  }
});

test("D12: after a new run starts, the 9 Dec blocked row is final and the mission's block is the new run's question", async () => {
  const { core, h, web, q } = await overlord();
  try {
    const id = (await web.createMission({ text: "Changi flights" }, "human:owner")).mission.mission_id as string;
    // run 1 (9 Dec): its step asks the owner Retry / Skip / Stop
    const old = await web.takeWork({ mission_id: id, node: "n_eff", machine_name: "effibit01", request: { instruction: "the steps", steps: STEPS8 }, by: "human:owner" });
    await h.poll();
    await q.record("task_claimed", { task_id: old.task_id, run_id: "r-old", claimed_by: "n_eff" });
    await core.ledgerAppend([{ kind: "task_progress", payload: { task_id: old.task_id, run_id: "r-old", text: QUESTION(3), at: "2026-12-09T09:00:00Z" } }]); // its own time (FleetTasks.record stamps now)
    await h.poll();
    assert.equal(web.getPlan(id).mission.block?.task_id, old.task_id, "run 1 is blocked on its question");
    // it ended without its task closing (stopped across a restart), and the owner set it up again: run 2
    await core.ledgerAppend([{ kind: "mission_state_change", payload: { mission_id: id, from: "blocked", to: "failed", by: "human:owner" } }]);
    await h.poll();
    await web.rerunMission(id, "human:owner");
    await h.poll();
    const cur = await web.takeWork({ mission_id: id, node: "n_eff", machine_name: "effibit01", request: { instruction: "the steps", steps: STEPS8 }, by: "human:owner" });
    await h.poll();
    await q.record("task_claimed", { task_id: cur.task_id, run_id: "r-new", claimed_by: "n_eff" });
    await q.record("task_progress", { task_id: cur.task_id, run_id: "r-new", text: "Step 1 of 8: open the map" });
    await h.poll();
    assert.equal(web.getPlan(id).mission.state, "running", "the old question does not hold the new run blocked");
    await q.record("task_progress", { task_id: cur.task_id, run_id: "r-new", text: QUESTION(5) });
    await h.poll();
    const m = web.getPlan(id).mission;
    assert.equal(m.state, "blocked");
    assert.equal(m.block?.task_id, cur.task_id, `the block is the current run's question, not the 9 Dec one: ${JSON.stringify(m.block)}`);
    assert.equal(m.block?.step, 5);
    // the old question cannot be stopped in place of the current one
    await web.stopMission(id, "human:owner");
    assert.equal(web.getPlan(id).mission.state, "failed");
  } finally {
    await h.close();
  }
});

test("D12: two blocked rows of the current run: the block is the newest one by time, not by text (a +08:00 time and a Z time)", async () => {
  const { core, h, web, q } = await overlord();
  try {
    const id = (await web.createMission({ text: "Changi flights" }, "human:owner")).mission.mission_id as string;
    const a = await web.takeWork({ mission_id: id, node: "n_eff", machine_name: "effibit01", request: { instruction: "step on effibit01" }, by: "human:owner" });
    const b = await web.takeWork({ mission_id: id, node: "n-local", machine_name: "main machine", request: { instruction: "step on the main machine" }, by: "human:owner" });
    await h.poll();
    await q.record("task_claimed", { task_id: a.task_id, run_id: "r-a", claimed_by: "n_eff" });
    await q.record("task_claimed", { task_id: b.task_id, run_id: "r-b", claimed_by: "n-local" });
    // a at 05:00Z; b at 12:30+08:00 = 04:30Z: a is the newer one, though b's text sorts later (blockOf shows the newest)
    await core.ledgerAppend([{ kind: "task_progress", payload: { task_id: a.task_id, run_id: "r-a", text: QUESTION(2), at: "2026-12-10T05:00:00Z" } }]); // its own time (FleetTasks.record stamps now)
    await core.ledgerAppend([{ kind: "task_progress", payload: { task_id: b.task_id, run_id: "r-b", text: QUESTION(4), at: "2026-12-10T12:30:00+08:00" } }]); // its own time (FleetTasks.record stamps now)
    await h.poll();
    assert.equal(web.getPlan(id).mission.block?.task_id, a.task_id);
  } finally {
    await h.close();
  }
});
