// R87 (v0.11.2): a mission blocked by a cap or an error can Continue (same machine, from its step) or be stopped.
// The REAL overlord mission service (startMissions on a fake core, real SQLite stores) behind the REAL /mission/api routes.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import type { FleetDelivery } from "./fleet.ts";
import { startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";
import { createMissionHandler } from "../../mission/src/web/routes.ts";
import { runApprovals } from "../../mission/src/trust/run_approvals.ts";

interface Ev {
  seq: number;
  event_id: string;
  kind: string;
  ts: string;
  payload: Record<string, unknown>;
}

class FakeCore implements MissionsCorePort {
  sent: Array<Record<string, unknown>> = [];
  ledger: Ev[] = [];
  subs: Array<{ kinds: string[]; cb: (d: FleetDelivery) => void }> = [];
  async hello() {
    return { role: "overlord" };
  }
  async call<T>(method: string, params?: unknown): Promise<T> {
    if (method === "fleet.send") {
      this.sent.push(params as Record<string, unknown>);
      return { msg_id: `msg-${this.sent.length}` } as T;
    }
    if (method === "fleet.status") return { nodes: [{ node_id: "n1", name: "effibit01" }] } as T;
    if (method === "ledger.append") return (await this.ledgerAppend((params as { events: Array<{ kind: string; payload: Record<string, unknown> }> }).events)) as T;
    throw new Error(`unexpected ${method}`);
  }
  subscribe(kinds: string[], cb: (d: FleetDelivery) => void) {
    const s = { kinds, cb };
    this.subs.push(s);
    return () => {
      this.subs = this.subs.filter((x) => x !== s);
    };
  }
  async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
    return events.map((e) => {
      const seq = this.ledger.length + 1;
      const ev: Ev = { seq, event_id: `ev-${seq}`, kind: e.kind, ts: new Date().toISOString(), payload: (e.payload ?? {}) as Record<string, unknown> };
      this.ledger.push(ev);
      return { event_id: ev.event_id, seq, hash: "h" };
    });
  }
  async ledgerRead(from_seq: number, limit: number) {
    return this.ledger.filter((e) => e.seq >= from_seq).slice(0, limit);
  }
  async reply() {}
}

const STEPS = ["Open the form", "Fill in the form", "Send it", "Check the receipt", "Write it down"];
const LINE = "Ran out of time on step 2 of 5 (Fill in the form) after 10 minutes";

interface World {
  core: FakeCore;
  h: MissionsHandle;
  web: any;
  id: string;
  task_id: string;
  base: string;
  close(): Promise<void>;
}

/** A running mission with ONE task of 5 steps on n1 that stopped on wall_cap at step 2: the mission is blocked. */
async function blockedWorld(reason = "wall_cap", detail = LINE): Promise<World> {
  const core = new FakeCore();
  const h = (await startMissions({ core: null, missionsCore: core, pollMs: 60_000 })) as MissionsHandle;
  const web = h.web as any;
  const created = (await web.createMission({ text: "Fill in the form on effibit01" }, "human:owner")) as { mission: { mission_id: string } };
  const id = created.mission.mission_id;
  const r = await web.takeWork({ mission_id: id, node: "n1", machine_name: "effibit01", request: { instruction: "Do the form", steps: STEPS }, by: "human:owner" });
  await core.ledgerAppend([
    { kind: "task_blocked", payload: { task_id: r.task_id, mission_id: id, block_reason: reason, detail, step: 2, steps: 5 } },
  ]);
  await h.poll();
  const router = createMissionHandler({ service: web });
  const server = http.createServer((req, res) => void router.handle(req, res));
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    core,
    h,
    web,
    id,
    task_id: r.task_id,
    base,
    async close() {
      await new Promise((ok) => server.close(ok));
      await h.close();
    },
  };
}

const post = (w: World, path: string, login?: string) =>
  fetch(`${w.base}/mission/api/${w.id}/${path}`, { method: "POST", headers: login ? { "Trellis-Login": login } : {} });

test("the mission view of a blocked mission carries block: cap, the plain line, the task, the machine and the step", async () => {
  const w = await blockedWorld();
  try {
    assert.equal(w.web.getPlan(w.id).mission.state, "blocked");
    const res = await fetch(`${w.base}/mission/api/missions/${w.id}`);
    const { mission } = (await res.json()) as { mission: Record<string, any> };
    assert.deepEqual(mission.block, { kind: "cap", text: LINE, task_id: w.task_id, node: "n1", step: 2, steps: 5 });
    const list = (await (await fetch(`${w.base}/mission/api/missions`)).json()) as any;
    const row = (list.missions ?? list).find((m: any) => m.mission_id === w.id);
    assert.equal(row.block.kind, "cap");
  } finally {
    await w.close();
  }
});

test("an agent crash is an error block; a running mission has no block", async () => {
  const w = await blockedWorld("agent_crash", "Stopped with an error on step 2 of 5 (Fill in the form): boom");
  try {
    assert.equal(w.web.getPlan(w.id).mission.block.kind, "error");
    assert.equal(w.web.getPlan(w.id).mission.block.text, "Stopped with an error on step 2 of 5 (Fill in the form): boom");
    await post(w, "continue", "alice");
    assert.equal("block" in w.web.getPlan(w.id).mission, false);
  } finally {
    await w.close();
  }
});

test("continue moves blocked -> running with ONE audit row, and the task goes back to the same machine from step 2", async () => {
  const w = await blockedWorld();
  try {
    const before = w.core.ledger.length;
    const res = await post(w, "continue", "alice");
    assert.equal(res.status, 200);
    const out = (await res.json()) as Record<string, unknown>;
    assert.equal(out.state, "running");
    assert.equal(out.node, "n1");
    assert.equal(out.step, 2);
    assert.equal(out.steps, 5);
    // one new task, same machine, same steps, resume_from_step 2
    const made = w.core.ledger.slice(before).filter((e) => e.kind === "task_assigned");
    assert.equal(made.length, 1);
    assert.equal(made[0]!.payload.assignee, "minion:n1");
    assert.equal(made[0]!.payload.mission_id, w.id);
    const body = JSON.parse(String(made[0]!.payload.body));
    assert.equal(body.resume_from_step, 2);
    assert.deepEqual(body.steps, STEPS);
    assert.equal(body.resume_of, w.task_id);
    assert.notEqual(made[0]!.payload.task_id, w.task_id);
    // one audit row: the mission's state change with the owner's words
    const rows = w.core.ledger.slice(before).filter((e) => e.kind === "mission_state_change");
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.payload.from, "blocked");
    assert.equal(rows[0]!.payload.to, "running");
    assert.equal(rows[0]!.payload.reason, "alice continued the mission from step 2 on effibit01");
    assert.equal(rows[0]!.payload.by, "human:alice");
    // the old blocked task no longer holds the mission: the next ledger read keeps it running
    await w.h.poll();
    assert.equal(w.web.getPlan(w.id).mission.state, "running");
    assert.equal("block" in w.web.getPlan(w.id).mission, false);
    assert.equal(w.core.ledger.filter((e) => e.kind === "mission_state_change" && e.payload.to === "blocked").length, 1, "blocked only once");
    // nothing left to continue
    assert.equal((await post(w, "continue", "alice")).status, 409);
  } finally {
    await w.close();
  }
});

test("stop moves blocked -> failed with the reason, writes the row and pushes the ended flag to the machine", async () => {
  const w = await blockedWorld();
  try {
    const before = w.core.ledger.length;
    const res = await post(w, "stop", "alice");
    assert.equal(res.status, 200);
    const out = (await res.json()) as Record<string, unknown>;
    assert.equal(out.state, "failed");
    assert.equal(out.reason, `stopped by alice: ${LINE}`);
    const rows = w.core.ledger.slice(before).filter((e) => e.kind === "mission_state_change");
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.payload.to, "failed");
    assert.equal(rows[0]!.payload.reason, `stopped by alice: ${LINE}`);
    assert.equal(rows[0]!.payload.by, "human:alice");
    assert.equal(w.core.ledger.slice(before).filter((e) => e.kind === "task_assigned").length, 0, "nothing is dispatched");
    // the D48 mission-ended push: the machine that ran the task is told, so its panes close
    await w.h.poll();
    await new Promise((r) => setTimeout(r, 50));
    const pushed = w.core.sent.filter((s) => (s.payload as Record<string, unknown> | undefined)?.ended === true);
    assert.equal(pushed.length, 1);
    assert.equal(pushed[0]!.to, "n1");
    assert.equal((pushed[0]!.payload as Record<string, unknown>).mission_id, w.id);
    assert.equal(w.web.getPlan(w.id).mission.state, "failed");
    assert.equal((await post(w, "stop", "alice")).status, 409);
  } finally {
    await w.close();
  }
});

test("no owner login: 401 and nothing changes", async () => {
  const w = await blockedWorld();
  try {
    const before = w.core.ledger.length;
    for (const what of ["continue", "stop"]) {
      const res = await post(w, what);
      assert.equal(res.status, 401);
      assert.equal(((await res.json()) as any).error.code, "E_UNAUTHENTICATED");
    }
    assert.equal(w.core.ledger.length, before);
    assert.equal(w.web.getPlan(w.id).mission.state, "blocked");
  } finally {
    await w.close();
  }
});

test("an approval block answers 409 with the plain line for both Continue and Stop", async () => {
  const w = await blockedWorld();
  const { approval } = runApprovals.request({ mission_id: w.id, task_id: w.task_id, minion: "n1", what: "Fill in the form" });
  try {
    assert.equal(w.web.getPlan(w.id).mission.block.kind, "approval");
    const before = w.core.ledger.length;
    for (const what of ["continue", "stop"]) {
      const res = await post(w, what, "alice");
      assert.equal(res.status, 409);
      assert.equal(((await res.json()) as any).error.message, "This mission is waiting for an approval: approve or deny it in Agent Chat.");
    }
    assert.equal(w.core.ledger.length, before, "nothing was written");
    assert.equal(w.web.getPlan(w.id).mission.state, "blocked");
  } finally {
    runApprovals.cancelTask(approval.task_id);
    await w.close();
  }
});

test("a mission that is not blocked refuses both with 409", async () => {
  const core = new FakeCore();
  const h = (await startMissions({ core: null, missionsCore: core, pollMs: 60_000 })) as MissionsHandle;
  const web = h.web as any;
  const router = createMissionHandler({ service: web });
  const server = http.createServer((req, res) => void router.handle(req, res));
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const created = (await web.createMission({ text: "Nothing blocked" }, "human:owner")) as { mission: { mission_id: string } };
    const id = created.mission.mission_id;
    for (const what of ["continue", "stop"]) {
      const res = await fetch(`${base}/mission/api/${id}/${what}`, { method: "POST", headers: { "Trellis-Login": "alice" } });
      assert.equal(res.status, 409);
    }
  } finally {
    await new Promise((ok) => server.close(ok));
    await h.close();
  }
});
