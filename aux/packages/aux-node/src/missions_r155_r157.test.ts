// R155 + R157 (Changi runs, 7 Dec 2026), on the real overlord wiring with a fake fleet at the edge (core ports) only.
//  R155: a step that waits for the owner's Retry / Skip / Stop shows the mission as blocked (with that question), Continue is refused (the answer
//        goes in the chat), and Stop ends the mission: state failed "stopped by", every task cancelled on its machine. A bare Stop in the mission
//        chat reaches the running step (it ends its own run); when no step can hear it (its machine does not answer, or it stopped on a cap) the
//        overlord ends the mission itself.
//  R157: only machines the mission's steps use may block it as offline; an unused machine (a clean-up task waits there) does not, a used one does,
//        and the main machine itself is never offline while it runs the step.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { FleetTasks, TaskStore } from "../../fleet/src/queue/index.ts";
import { pausedQuestion } from "../../mission/src/runner/steps.ts";
import { startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";

// R183: the runner's 3 s pause between plan steps would slow these runs
process.env["KHEIRA_STEP_PAUSE_MS"] = "0";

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
  subs: Array<{ kinds: string[]; cb: (d: never) => void }> = [];
  failSteer = false; // a minion that does not answer: fleet.send of task.steer fails
  readonly role = "overlord";
  readonly nodeId = "n-local";
  async hello() {
    return { role: this.role, node_id: this.nodeId };
  }
  async call<T>(method: string, params?: unknown): Promise<T> {
    if (method === "fleet.status") {
      return {
        node_id: this.nodeId,
        nodes: [
          { node_id: "n-eff", name: "effibit01", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [MAP] },
          { node_id: "n-linux", name: "trellis-demo-mn", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [MAP] },
        ],
      } as T;
    }
    if (method === "fleet.send") {
      if (this.failSteer && (params as { kind?: string }).kind === "task.steer") throw new Error("n-eff is offline");
      this.sent.push(params as never);
      return { msg_id: `m-${this.sent.length}` } as T;
    }
    if (method === "ledger.append") return (await this.ledgerAppend((params as { events: Array<{ kind: string; payload?: unknown }> }).events)) as T;
    throw new Error(`unexpected ${method}`);
  }
  subscribe(kinds: string[], cb: (d: never) => void) {
    const s = { kinds, cb };
    this.subs.push(s);
    return () => {
      this.subs = this.subs.filter((x) => x !== s);
    };
  }
  /** A machine's heartbeat (or task activity) reaches the overlord. */
  hello_from(node: string) {
    for (const s of this.subs) if (s.kinds.includes("hello")) s.cb({ from: node, envelope: { kind: "hello", sender: node, payload: {} } } as never);
  }
  async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
    return events.map((e) => {
      const seq = this.ledger.length + 1;
      const ev: Ev = { seq, event_id: `ev-${seq}`, kind: e.kind, ts: "2026-12-07T10:00:00Z", payload: (e.payload ?? {}) as Record<string, unknown> };
      this.ledger.push(ev);
      return { event_id: ev.event_id, seq, hash: "h" };
    });
  }
  async ledgerRead(from: number, limit: number) {
    return this.ledger.filter((e) => e.seq >= from).slice(0, limit);
  }
}

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r155-"));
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
  const queue = new FleetTasks({ store: new TaskStore(path.join(dir, "fleet.db")), append: (evs) => core.ledgerAppend(evs as never) as never });
  /** The machine claims the task and starts the step: it is running in the queue. */
  const run = async (task: string, node: string, run_id: string) => {
    await queue.record("task_claimed", { task_id: task, run_id, claimed_by: node, lease_expires: "2026-12-07T10:05:00Z" });
    await queue.record("task_progress", { task_id: task, run_id, text: "Step 1 of 2: Open the map" });
  };
  return { dir, core, h, id, t, queue, run };
}

const missionOf = (h: MissionsHandle, id: string) => (h.web!.getPlan(id) as unknown as { mission: { state: string; block?: { kind: string; text: string; task_id: string; step: number; steps: number } } }).mission;

const stateIn = (dir: string, task: string): string | undefined => {
  const s = new TaskStore(path.join(dir, "fleet.db"));
  try {
    return s.get(task)?.state;
  } finally {
    s.close();
  }
};

const QUESTION = pausedQuestion({ step: 2, steps: 5, instruction: "Turn the live flights layer on", done_when: "Live Flights reads ON", tried: ["skill", "agent"], evidence: 'page "God\'s Eye View"' });

// ---- R155 ----------------------------------------------------------------------------------------------------------------------------------

test("R155: a step that waits for the owner's Retry / Skip / Stop shows the mission as blocked with that question; the next line takes it back to running", async () => {
  const { dir, core, h, id, t, queue, run } = await boot();
  try {
    core.hello_from("n-eff");
    await run(t, "n-eff", "r1");
    await h.poll();
    assert.equal(missionOf(h, id).state, "running");
    await queue.record("task_progress", { task_id: t, run_id: "r1", text: QUESTION });
    await h.poll();
    const m = missionOf(h, id);
    assert.equal(m.state, "blocked", "before: the mission stayed running while it waited for the owner");
    assert.equal(m.block?.kind, "question");
    assert.equal(m.block?.task_id, t);
    assert.match(m.block!.text, /step 2 of 5/i);
    assert.match(m.block!.text, /Retry/);
    assert.match(m.block!.text, /Skip/);
    assert.match(m.block!.text, /Stop/);
    // the owner answered Retry in the chat: the machine goes on with the step
    await queue.record("task_progress", { task_id: t, run_id: "r1", text: "Step 2 of 5: Turn the live flights layer on" });
    await h.poll();
    assert.equal(missionOf(h, id).state, "running");
    assert.equal(missionOf(h, id).block, undefined);
  } finally {
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R155: Continue is refused on a question (the answer goes in the chat); Stop ends the mission and cancels the task on its machine", async () => {
  const { dir, core, h, id, t, queue, run } = await boot();
  try {
    core.hello_from("n-eff");
    await run(t, "n-eff", "r1");
    await queue.record("task_progress", { task_id: t, run_id: "r1", text: QUESTION });
    await h.poll();
    assert.equal(missionOf(h, id).state, "blocked");
    await assert.rejects(h.web!.continueMission!(id, "human:cheng"), /Retry|Skip|Stop|chat/i);
    const sentBefore = core.sent.length;
    const r = await h.web!.stopMission!(id, "human:cheng");
    assert.equal(r.state, "failed");
    assert.match(r.reason ?? "", /stopped by cheng/i);
    await h.poll();
    assert.equal(missionOf(h, id).state, "failed");
    assert.equal(stateIn(dir, t), "blocked", "the task ends in the queue (cancelled), never sent again");
    assert.ok(core.sent.slice(sentBefore).some((s) => s.kind === "task.cancel" && s.to === "n-eff" && s.payload.task_id === t));
  } finally {
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R155: a bare Stop in the mission chat tells the running step on its minion (it ends its own run); when the minion does not answer the mission is ended here", async () => {
  const { dir, core, h, id, t, run } = await boot();
  try {
    core.hello_from("n-eff");
    await run(t, "n-eff", "r1");
    await h.poll();
    await h.chat!.post(id, { text: "Stop" }, "human:cheng");
    assert.ok(core.sent.some((s) => s.kind === "task.steer" && s.to === "n-eff"), "the runner hears it");
    assert.equal(missionOf(h, id).state, "running", "the runner ends its own run; the overlord does not cancel over its head");
    // the minion is unreachable: nothing can end the step, so the overlord does
    core.failSteer = true;
    await h.chat!.post(id, { text: "Stop" }, "human:cheng");
    await h.poll();
    assert.equal(missionOf(h, id).state, "failed", "before: the Stop was lost and the mission stayed running until it was archived");
    assert.ok(core.sent.some((s) => s.kind === "task.cancel" && s.to === "n-eff" && s.payload.task_id === t));
    assert.equal(stateIn(dir, t), "blocked");
    const ended = core.ledger.filter((e) => e.kind === "mission_state_change" && e.payload.to === "failed");
    assert.match(String(ended.at(-1)!.payload.reason), /stopped by cheng/);
  } finally {
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R155: a bare Stop in the mission chat ends a mission whose step stopped on a cap (nothing running to hear it); a second Stop changes nothing", async () => {
  const { dir, core, h, id, t, queue, run } = await boot();
  try {
    core.hello_from("n-eff");
    await run(t, "n-eff", "r1");
    await queue.record("task_blocked", { task_id: t, run_id: "r1", block_reason: "wall_cap", detail: "Ran out of time on step 2 of 5" });
    await h.poll();
    assert.equal(missionOf(h, id).state, "blocked");
    await h.chat!.post(id, { text: "Stop" }, "human:cheng");
    await h.poll();
    assert.equal(missionOf(h, id).state, "failed");
    const failedMoves = () => core.ledger.filter((e) => e.kind === "mission_state_change" && e.payload.to === "failed").length;
    const n = failedMoves();
    await h.chat!.post(id, { text: "Stop" }, "human:cheng");
    await h.poll();
    assert.equal(failedMoves(), n);
  } finally {
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- R157 ----------------------------------------------------------------------------------------------------------------------------------

test("R157: an offline machine the mission's steps do not use (a clean-up task waits there) does not block the mission, tick after tick", async () => {
  const { dir, core, h, id, t, queue, run } = await boot();
  try {
    await run(t, "n-eff", "r1");
    // the Linux test minion: the mission has only a clean-up task there, and the machine is offline (never said hello)
    const cleanup = (await queue.create({ idempotency_key: "k-clean", title: "clean up", body: JSON.stringify({ mission_id: id, instruction: "Close what this mission opened", cleanup: true }), assignee: "minion:n-linux", mission_id: id } as never)).task.task_id;
    await run(cleanup, "n-linux", "r2");
    await h.poll();
    for (let i = 0; i < 3; i++) {
      core.hello_from("n-eff");
      await h.degradedTick();
      await h.poll();
      assert.equal(missionOf(h, id).state, "running", `tick ${i}: before, 'A machine is offline' flipped it to blocked`);
    }
    assert.equal(core.ledger.filter((e) => e.kind === "mission_state_change" && e.payload.to === "blocked").length, 0);
  } finally {
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R157: a machine the mission's steps use still blocks it when it is offline, and the mission goes on when it is back", async () => {
  const { dir, core, h, id, t, run } = await boot();
  try {
    await run(t, "n-eff", "r1"); // n-eff runs the step and has never said hello
    await h.poll();
    await h.degradedTick();
    await h.poll();
    const m = missionOf(h, id);
    assert.equal(m.state, "blocked");
    assert.match(m.block!.text, /A machine is offline/);
    core.hello_from("n-eff");
    await h.degradedTick();
    await h.poll();
    assert.equal(missionOf(h, id).state, "running");
  } finally {
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R157: the main machine running a step itself is never offline (it sends no heartbeat to itself)", async () => {
  const { dir, core, h, id, queue, run } = await boot();
  try {
    const own = (await queue.create({ idempotency_key: "k-own", title: "own step", body: JSON.stringify({ mission_id: id, instruction: "Open the map", steps: ["Open the map"] }), assignee: "minion:n-local", mission_id: id } as never)).task.task_id;
    await run(own, "n-local", "r3");
    core.hello_from("n-eff");
    await h.poll();
    await h.degradedTick();
    await h.poll();
    assert.equal(missionOf(h, id).state, "running");
  } finally {
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
