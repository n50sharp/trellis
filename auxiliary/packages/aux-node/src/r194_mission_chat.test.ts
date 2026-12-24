// v1.1.1 D14 (R194, Cheng 10 Dec: "do not have cross talk"; "I talking to the mission not overlord"), on the real overlord wiring
// (missions.ts startMissions) with a fake fleet at the core ports only: two missions, A on effibit01 (n-eff) and B on the Linux minion
// (n-linux). A's step waits for the owner's Retry / Skip / Stop. "try again" in A's chat (missionAct, the mission chat POST) steers A's
// waiting task on n-eff; the same words for B (nothing waits there) steer nothing. missionName / missionMachine / liveMissions /
// missionOnNode answer for the right mission.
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
  hello_from(node: string) {
    for (const s of this.subs) if (s.kinds.includes("hello")) s.cb({ from: node, envelope: { kind: "hello", sender: node, payload: {} } } as never);
  }
  async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
    return events.map((e) => {
      const seq = this.ledger.length + 1;
      const ev: Ev = { seq, event_id: `ev-${seq}`, kind: e.kind, ts: "2026-12-10T10:00:00Z", payload: (e.payload ?? {}) as Record<string, unknown> };
      this.ledger.push(ev);
      return { event_id: ev.event_id, seq, hash: "h" };
    });
  }
  async ledgerRead(from: number, limit: number) {
    return this.ledger.filter((e) => e.seq >= from).slice(0, limit);
  }
}

type Web = NonNullable<MissionsHandle["web"]> & {
  missionAct(mission_id: string, words: string, by: string): Promise<string | null>;
  missionName(mission_id: string): string | undefined;
  missionMachine(mission_id: string): Promise<{ node: string; name: string } | null>;
  liveMissions(): Array<{ mission_id: string; name: string; waiting: boolean }>;
  missionOnNode(node: string | undefined): string | undefined;
};

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r194-"));
  const core = new FakeFleet();
  // the planner: mission "Bravo" runs on the Linux minion, every other on effibit01
  const runTurn = async (req: unknown) => {
    const bravo = JSON.stringify(req ?? "").includes("Bravo");
    return { text: JSON.stringify({ steps: [{ instruction: bravo ? "Open the order list" : "Open the map and go to Changi", assignee: bravo ? "minion:n-linux" : "minion:n-eff", app_origin: MAP }] }) };
  };
  const h = (await startMissions({ core: null, missionsCore: core, stateDir: dir, configDir: dir, pollMs: 60_000, abilitiesTimeoutMs: 20, runTurn: runTurn as never, onError: () => {} })) as MissionsHandle;
  const web = h.web as Web;
  const start = async (text: string, machine: string): Promise<{ id: string; t: string }> => {
    const created = (await web.createMission({ text, objective: text, fields: { machines: [machine], systems: [MAP] } as never }, "human:cheng")) as { mission: { mission_id: string } };
    const id = created.mission.mission_id;
    for (let i = 0; i < 100; i++) {
      if ((web.getPlan(id) as { mission: { state: string } } | null)?.mission.state === "planned") break;
      await new Promise((r) => setTimeout(r, 10));
    }
    await web.startMission(id, "human:cheng");
    const t = String(core.ledger.find((e) => e.kind === "task_assigned" && e.payload.mission_id === id)!.payload.task_id);
    return { id, t };
  };
  const queue = new FleetTasks({ store: new TaskStore(path.join(dir, "fleet.db")), append: (evs) => core.ledgerAppend(evs as never) as never });
  const run = async (task: string, node: string, run_id: string) => {
    await queue.record("task_claimed", { task_id: task, run_id, claimed_by: node, lease_expires: "2026-12-10T10:05:00Z" });
    await queue.record("task_progress", { task_id: task, run_id, text: "Step 1 of 5: Open the map" });
  };
  return { dir, core, h, web, start, queue, run };
}

const QUESTION = pausedQuestion({ step: 2, steps: 5, instruction: "Turn the live flights layer on", done_when: "Live Flights reads ON", tried: ["skill", "agent"], evidence: 'page "God\'s Eye View"' });

const steersOf = (core: FakeFleet) => core.sent.filter((s) => s.kind === "task.steer");

test("R194: 'try again' answers only mission A's waiting step on effibit01; mission B (nothing waits) is never steered; name, machine and live list per mission", async () => {
  const { dir, core, h, web, start, queue, run } = await boot();
  try {
    core.hello_from("n-eff");
    core.hello_from("n-linux");
    const A = await start("Changi departures", "effibit01");
    const B = await start("Bravo orders", "trellis-demo-mn");
    assert.notEqual(A.t, B.t);
    await run(A.t, "n-eff", "rA");
    await run(B.t, "n-linux", "rB");
    await h.poll();
    await queue.record("task_progress", { task_id: A.t, run_id: "rA", text: QUESTION });
    await h.poll();

    // the live missions: A waits for the owner, B runs
    const live = web.liveMissions();
    const a = live.find((m) => m.mission_id === A.id);
    const b = live.find((m) => m.mission_id === B.id);
    assert.ok(a, JSON.stringify(live));
    assert.equal(a!.waiting, true);
    assert.ok(b, JSON.stringify(live));
    assert.equal(b!.waiting, false);
    assert.match(web.missionName(A.id) ?? "", /Changi/);
    assert.equal(a!.name, web.missionName(A.id));
    assert.match(web.missionName(B.id) ?? "", /Bravo/);
    assert.deepEqual(await web.missionMachine(A.id), { node: "n-eff", name: "effibit01" });
    assert.equal((await web.missionMachine(B.id))?.node, "n-linux");
    assert.equal(web.missionOnNode("n-eff"), A.id);
    assert.equal(web.missionOnNode("n-linux"), B.id);

    // Agent Chat with mission A: "try again" steers A's waiting task on n-eff
    const said = await web.missionAct(A.id, "try again", "human:cheng");
    assert.match(said ?? "", /Retrying step 2 on effibit01/);
    const s1 = steersOf(core);
    assert.equal(s1.length, 1, JSON.stringify(core.sent));
    assert.equal(s1[0]!.to, "n-eff");
    assert.equal(s1[0]!.payload.task_id, A.t);
    assert.equal(s1[0]!.payload.text, "try again");

    // the same words for mission B: nothing waits there, nothing is steered
    assert.equal(await web.missionAct(B.id, "try again", "human:cheng"), null);
    assert.equal(steersOf(core).length, 1, JSON.stringify(core.sent));
    // a question is no answer
    assert.equal(await web.missionAct(A.id, "why did it stop?", "human:cheng"), null);
    assert.equal(steersOf(core).length, 1);
  } finally {
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R194: the mission chat POST 'try again' (no `to`) reaches A's waiting task; the same in B's chat steers nothing of A", async () => {
  const { dir, core, h, start, queue, run } = await boot();
  try {
    core.hello_from("n-eff");
    core.hello_from("n-linux");
    const A = await start("Changi departures", "effibit01");
    const B = await start("Bravo orders", "trellis-demo-mn");
    await run(A.t, "n-eff", "rA");
    await run(B.t, "n-linux", "rB");
    await queue.record("task_progress", { task_id: A.t, run_id: "rA", text: QUESTION });
    await h.poll();

    await h.chat!.post(A.id, { text: "try again" }, "human:cheng");
    const s1 = steersOf(core);
    assert.equal(s1.length, 1, JSON.stringify(core.sent));
    assert.equal(s1[0]!.to, "n-eff");
    assert.equal(s1[0]!.payload.task_id, A.t);
    assert.equal(s1[0]!.payload.text, "try again");
    assert.ok(h.chat!.list(A.id).some((m) => /Retrying step 2 on effibit01/.test(m.text)), JSON.stringify(h.chat!.list(A.id).map((m) => m.text)));

    await h.chat!.post(B.id, { text: "try again" }, "human:cheng");
    assert.equal(steersOf(core).length, 1, JSON.stringify(core.sent));
    assert.ok(!steersOf(core).slice(1).some((s) => s.payload.task_id === A.t));
    assert.ok(!h.chat!.list(B.id).some((m) => /Retrying/.test(m.text)));
  } finally {
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
