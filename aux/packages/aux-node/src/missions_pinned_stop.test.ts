// R113m (Kheira v1.0.7): (1) a mission keeps the machine and app the owner picked: created with machines:[effibit01] and an app that is an
// attached tab, every planned step is on effibit01 although the objective never names it; (2) the owner can stop a RUNNING mission: every
// running step ends on every machine, the owner's attached tab is not closed, and the end report (R112f) says it was stopped and what was done.
// A fake fleet at the edge (core ports) only; the planner's reply is canned.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";

const MAP = "https://map.example.test";
const OBJECTIVE = "Find any aircraft leaving Changi airport and track it for 10 minutes";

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
      return {
        node_id: this.nodeId,
        nodes: [
          { node_id: "n-eff", name: "effibit01", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [MAP] },
          { node_id: "n-ryz", name: "ryzen", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [MAP] },
        ],
      } as T;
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
      const ev: Ev = { seq, event_id: `ev-${seq}`, kind: e.kind, ts: "2026-12-05T10:00:00Z", payload: (e.payload ?? {}) as Record<string, unknown> };
      this.ledger.push(ev);
      return { event_id: ev.event_id, seq, hash: "h" };
    });
  }
  async ledgerRead(from: number, limit: number) {
    return this.ledger.filter((e) => e.seq >= from).slice(0, limit);
  }
}

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r113m-"));
  const core = new FakeFleet();
  // the planner picks the OTHER machine for step 1 and no machine at all (a capability) for step 2: the pin must win
  const runTurn = async () => ({
    text: JSON.stringify({
      steps: [
        { instruction: "Open the map and go to Changi", assignee: "minion:n-ryz", app_origin: MAP },
        { instruction: "Find an aircraft leaving and follow it for 10 minutes", assignee: "capability:web", app_origin: MAP, kind: "watch", every_s: 30, for_min: 10 },
      ],
    }),
  });
  const h = (await startMissions({ core: null, missionsCore: core, stateDir: dir, configDir: dir, pollMs: 60_000, abilitiesTimeoutMs: 20, runTurn: runTurn as never, onError: () => {} })) as MissionsHandle;
  // the app is the owner's attached tab of the map (the web address of the tab they attached); no machine name in the objective
  const created = (await h.web!.createMission({ text: OBJECTIVE, objective: OBJECTIVE, fields: { machines: ["effibit01"], systems: [MAP] } as never }, "human:cheng")) as { mission: { mission_id: string } };
  const id = created.mission.mission_id;
  for (let i = 0; i < 100; i++) {
    if ((h.web!.getPlan(id) as { mission: { state: string } } | null)?.mission.state === "planned") break;
    await new Promise((r) => setTimeout(r, 10));
  }
  return { dir, core, h, id };
}

const stateOf = (h: MissionsHandle, id: string) => (h.web!.getPlan(id) as { mission: { state: string } }).mission.state;

test("a mission created with machines:[effibit01] plans every step on effibit01, though the objective never names it", async () => {
  const { dir, h, id } = await boot();
  try {
    assert.doesNotMatch(OBJECTIVE, /effibit01/i);
    const plan = h.web!.getPlan(id) as { mission: { state: string; machines?: string[] }; plan: { steps: Array<{ assignee: string }> } };
    assert.equal(plan.mission.state, "planned");
    assert.deepEqual(plan.mission.machines, ["effibit01"], "the pick is kept on the mission");
    assert.deepEqual(plan.plan.steps.map((s) => s.assignee), ["minion:n-eff", "minion:n-eff"]);
  } finally {
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("stopping a running mission cancels its steps on every machine, keeps the attached tab, and writes the end report", async () => {
  const { dir, core, h, id } = await boot();
  try {
    await h.web!.startMission(id, "human:cheng");
    assert.equal(stateOf(h, id), "running");
    const assigned = core.ledger.filter((e) => e.kind === "task_assigned" && e.payload.mission_id === id);
    assert.ok(assigned.length >= 1);
    assert.ok(assigned.every((e) => e.payload.assignee === "minion:n-eff"), "every task is on the picked machine");
    // the step runs on effibit01 in the owner's attached tab (an add-on tab: x-<n>-...), and a second task runs on ryzen
    const first = String(assigned[0]!.payload.task_id);
    await core.ledgerAppend([
      { kind: "task_claimed", payload: { task_id: first, run_id: "r1", claimed_by: "n-eff" } },
      { kind: "pane_opened", payload: { mission_id: id, task_id: first, pane_id: "x-7-attached" } },
      { kind: "task_assigned", payload: { task_id: "t-ryz", mission_id: id, assignee: "minion:n-ryz", title: "step on ryzen", idempotency_key: "k-ryz" } },
      { kind: "task_claimed", payload: { task_id: "t-ryz", run_id: "r2", claimed_by: "n-ryz" } },
    ]);
    await h.poll();

    const stopped = (await h.web!.stopMission!(id, "human:cheng")) as { state: string; reason: string };
    assert.equal(stopped.state, "failed");
    assert.match(stopped.reason, /stopped by cheng/);
    assert.equal(stateOf(h, id), "failed");

    const cancelled = core.sent.filter((s) => s.kind === "task.cancel");
    assert.deepEqual(new Set(cancelled.map((c) => c.to)), new Set(["n-eff", "n-ryz"]), "the cancel reaches every machine that runs a step");
    assert.ok(cancelled.some((c) => c.payload.task_id === first));
    assert.ok(cancelled.some((c) => c.payload.task_id === "t-ryz"));
    assert.ok(
      !core.sent.some((s) => s.kind === "terminal.run" && (s.payload as { close_app?: { pane_id?: string } }).close_app?.pane_id === "x-7-attached"),
      "the owner's attached tab is not closed",
    );

    await h.poll();
    await h.poll(); // once
    const reports = h.chat!.list(id).filter((m) => m.msg_id === `report:${id}`);
    assert.equal(reports.length, 1, "exactly one end report");
    assert.match(reports[0]!.text, /stopped/i);
    assert.match(reports[0]!.text, /Changi/, "it names the objective");
  } finally {
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("'stop mission' in chat stops the running mission the same way; on a mission that is not running it only says so", async () => {
  const { dir, core, h, id } = await boot();
  try {
    const said = await h.chat!.post(id, { text: "stop mission" }, "human:cheng");
    assert.equal(said.text, "stop mission");
    assert.equal(stateOf(h, id), "planned", "a planned mission is not running: nothing was stopped");
    assert.match(h.chat!.list(id).at(-1)!.text, /not running/i);

    await h.web!.startMission(id, "human:cheng");
    const t = String(core.ledger.find((e) => e.kind === "task_assigned" && e.payload.mission_id === id)!.payload.task_id);
    await core.ledgerAppend([{ kind: "task_claimed", payload: { task_id: t, run_id: "r1", claimed_by: "n-eff" } }]);
    await h.poll();
    await h.chat!.post(id, { text: "Stop the mission" }, "human:cheng");
    assert.equal(stateOf(h, id), "failed");
    assert.ok(core.sent.some((s) => s.kind === "task.cancel" && s.to === "n-eff" && s.payload.task_id === t));
    assert.match(h.chat!.list(id).at(-1)!.text, /attached tabs/i, "the owner is told their tabs stay");
  } finally {
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("archiving a running mission does not close the owner's attached tab either", async () => {
  const { dir, core, h, id } = await boot();
  try {
    await h.web!.startMission(id, "human:cheng");
    const t = String(core.ledger.find((e) => e.kind === "task_assigned" && e.payload.mission_id === id)!.payload.task_id);
    await core.ledgerAppend([
      { kind: "task_claimed", payload: { task_id: t, run_id: "r1", claimed_by: "n-eff" } },
      { kind: "pane_opened", payload: { mission_id: id, task_id: t, pane_id: "x-9-attached" } },
      { kind: "pane_opened", payload: { mission_id: id, task_id: t, pane_id: "p-own" } },
    ]);
    await h.poll();
    await h.web!.archiveMission!(id, "human:cheng");
    const closed = core.sent.filter((s) => s.kind === "terminal.run").map((s) => (s.payload as { close_app?: { pane_id?: string } }).close_app?.pane_id);
    assert.ok(!closed.includes("x-9-attached"), "the attached tab stays");
    assert.ok(closed.includes("p-own"), "a window the mission opened itself is still closed");
  } finally {
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
