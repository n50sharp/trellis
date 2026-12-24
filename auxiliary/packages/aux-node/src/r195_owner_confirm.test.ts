// v1.1.1 D19 (R195, Cheng 10 Dec: "I should be able to say the mission is successful thru the chat agent and not always saying cannot
// confirm mission objectives which will not learn"). Design 05-v1.1.1-design.md D19, the overlord side, on the real wiring (missions.ts
// startMissions) with a fake fleet at the core ports only (as r194_mission_chat.test.ts):
//  - "the mission is done" in the mission's chat while it is judged (the judge could not confirm a goal) ends it done; the ledger has the
//    owner's mission_goal_confirmed (way owner), the end report says "confirmed by the owner", and the planner journal has the run's
//    doubted step as a confirmed try while the skipped step stays skipped;
//  - said while a step waits for the owner: that step is answered "step N worked" first (so the runner learns from it), then the task is
//    cancelled and the mission ends done;
//  - "step 3 worked" while step 2 waits steers nothing;
//  - the mission chat POST of the same words ends the mission too.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { FleetTasks, TaskStore } from "../../fleet/src/queue/index.ts";
import { PlanJournalStore } from "../../mission/src/learn/plan_journal.ts";
import { pausedQuestion } from "../../mission/src/runner/steps.ts";
import { startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";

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
      return { node_id: this.nodeId, nodes: [{ node_id: "n-eff", name: "effibit01", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [MAP] }] } as T;
    }
    if (method === "fleet.send") {
      this.sent.push(params as never);
      return { msg_id: `m-${this.sent.length}` } as T;
    }
    if (method === "ledger.append") return (await this.ledgerAppend((params as { events: Array<{ kind: string; payload?: unknown }> }).events)) as T;
    if (method === "blob.put") return { sha256: "sha256:" + "b".repeat(64) } as T;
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
  ownerConfirm(mission_id: string, by: string): Promise<{ said: string } | null>;
};

const STEPS = [
  { step: 1, instruction: "Open the map", way: "agent", tried: ["agent"], confirmed: true, evidence: "map open" },
  { step: 2, instruction: "Go to Changi", way: "agent", tried: ["agent"], confirmed: true, doubt: true, evidence: "with doubt: Changi Airport" },
  { step: 3, instruction: "List the departures", way: "agent", tried: ["agent"], confirmed: false, skipped: true, evidence: "skipped by the owner" },
];

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r195-"));
  const core = new FakeFleet();
  const runTurn = async (req: unknown) => {
    const text = JSON.stringify(req ?? "");
    // the judge cannot confirm the goal from the findings: "unknown" (it waits for the owner)
    if (text.includes("overlord judge")) return { text: JSON.stringify({ rows: [{ criterion: 1, verdict: "unknown", evidence_refs: [], reason: "no finding shows it" }] }) };
    return { text: JSON.stringify({ steps: [{ instruction: "Open the map and list Changi departures", assignee: "minion:n-eff", app_origin: MAP }] }) };
  };
  const h = (await startMissions({ core: null, missionsCore: core, stateDir: dir, configDir: dir, pollMs: 60_000, abilitiesTimeoutMs: 20, runTurn: runTurn as never, onError: () => {} })) as MissionsHandle;
  const web = h.web as Web;
  const queue = new FleetTasks({ store: new TaskStore(path.join(dir, "fleet.db")), append: (evs) => core.ledgerAppend(evs as never) as never });
  const start = async (): Promise<{ id: string; t: string }> => {
    const created = (await web.createMission(
      { text: "Changi departures", objective: "List Changi departures", fields: { machines: ["effibit01"], systems: [MAP], success_criteria: ["The Changi departures are listed"] } as never },
      "human:cheng",
    )) as { mission: { mission_id: string } };
    const id = created.mission.mission_id;
    for (let i = 0; i < 100; i++) {
      if ((web.getPlan(id) as { mission: { state: string } } | null)?.mission.state === "planned") break;
      await new Promise((r) => setTimeout(r, 10));
    }
    await web.startMission(id, "human:cheng");
    const t = String(core.ledger.find((e) => e.kind === "task_assigned" && e.payload.mission_id === id)!.payload.task_id);
    await queue.record("task_claimed", { task_id: t, run_id: "rA", claimed_by: "n-eff", lease_expires: "2026-12-10T10:05:00Z" });
    await queue.record("task_progress", { task_id: t, run_id: "rA", text: "Step 1 of 3: Open the map" });
    return { id, t };
  };
  const state = (id: string): string => (web.getPlan(id) as { mission: { state: string } }).mission.state;
  /** The task ends done with its step results; the mission goes to judging and the judge answers "unknown". */
  const toJudging = async (id: string, t: string): Promise<void> => {
    await core.ledgerAppend([{ kind: "mission_step_results", payload: { mission_id: id, task_id: t, step_results: STEPS } }]);
    await queue.record("task_result", { task_id: t, run_id: "rA", mission_id: id, outcome: "done", result_ref: "sha256:" + "a".repeat(64) });
    for (let i = 0; i < 200; i++) {
      await h.poll();
      if (state(id) === "judging" && core.ledger.some((e) => e.kind === "mission_goal_judgement" && e.payload.mission_id === id)) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail(`never judged: ${state(id)} ${JSON.stringify(core.ledger.map((e) => e.kind))}`);
  };
  const reportText = (id: string): string => String(core.ledger.find((e) => e.kind === "mission_msg" && String(e.payload.msg_id ?? "").startsWith(`report:${id}`))?.payload.text ?? "");
  return { dir, core, h, web, queue, start, state, toJudging, reportText };
}

test("R195: 'the mission is done' while the judge could not confirm ends it done, confirmed by the owner, and journals the run's steps as confirmed", async () => {
  const { dir, core, h, web, start, state, toJudging, reportText } = await boot();
  try {
    core.hello_from("n-eff");
    const A = await start();
    await toJudging(A.id, A.t);
    const judged = core.ledger.find((e) => e.kind === "mission_goal_judgement")!;
    assert.match(String(judged.payload.text), /0\/1 criteria met/, "the judge could not confirm the goal");

    const said = await web.missionAct(A.id, "the mission is done", "human:cheng");
    assert.match(said ?? "", /is done: confirmed by you/);
    assert.equal(state(A.id), "done");
    const confirmed = core.ledger.filter((e) => e.kind === "mission_goal_confirmed" && e.payload.mission_id === A.id);
    assert.equal(confirmed.length, 1);
    assert.equal(confirmed[0]!.payload.way, "owner");
    assert.equal(confirmed[0]!.payload.verdict, "met");
    assert.equal(confirmed[0]!.payload.outcome, "done");
    assert.equal(confirmed[0]!.payload.by, "human:cheng");

    await h.poll();
    const report = reportText(A.id);
    assert.match(report, /Objective met \(confirmed by the owner\)/, report);
    assert.doesNotMatch(report, /cannot confirm/i);

    const journal = new PlanJournalStore(path.join(dir, "planner")).read(MAP);
    const step2 = journal.entries.filter((e) => e.step === 2 && e.outcome === "confirmed");
    assert.equal(step2.length, 1, JSON.stringify(journal.entries.map((e) => [e.step, e.outcome])));
    assert.match(step2[0]!.evidence, /confirmed by the owner/);
    assert.equal(journal.entries.filter((e) => e.step === 3 && e.outcome === "confirmed").length, 0, "the step the owner skipped stays skipped");
    assert.ok(!journal.entries.some((e) => e.step === 1 && /confirmed by the owner/.test(e.evidence)), "a step the app confirmed is not counted again by the owner's word");

    // said again: the mission already ended, nothing to confirm (an ordinary message for the helper)
    assert.equal(await web.missionAct(A.id, "the mission is done", "human:cheng"), null);
  } finally {
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R195: said while step 2 waits: the waiting step hears 'step 2 worked' first, then the task is cancelled and the mission ends done", async () => {
  const { dir, core, h, web, start, queue, state } = await boot();
  try {
    core.hello_from("n-eff");
    const A = await start();
    const q = pausedQuestion({ step: 2, steps: 3, instruction: "Go to Changi", done_when: "the map shows Changi", tried: ["agent"], evidence: 'page "Map"' });
    await queue.record("task_progress", { task_id: A.t, run_id: "rA", text: q });
    await h.poll();

    // a step that is not the waiting one: nothing is steered
    assert.match((await web.missionAct(A.id, "step 3 worked", "human:cheng")) ?? "", /Only step 2 waits now, not step 3/);
    assert.equal(core.sent.filter((s) => s.kind === "task.steer").length, 0);

    const said = await web.missionAct(A.id, "mission successful", "human:cheng");
    assert.match(said ?? "", /confirmed by you/);
    const steer = core.sent.findIndex((s) => s.kind === "task.steer" && s.payload.task_id === A.t);
    const cancel = core.sent.findIndex((s) => s.kind === "task.cancel" && s.payload.task_id === A.t);
    assert.ok(steer >= 0, JSON.stringify(core.sent));
    assert.equal(core.sent[steer]!.to, "n-eff");
    assert.equal(core.sent[steer]!.payload.text, "step 2 worked");
    assert.ok(cancel > steer, "the step is answered before its task is cancelled");
    assert.equal(state(A.id), "done");
    assert.equal(core.ledger.filter((e) => e.kind === "mission_goal_confirmed" && e.payload.way === "owner").length, 1);
  } finally {
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R195: the mission chat POST 'it worked' while judged ends the mission done and says so in the mission's chat", async () => {
  const { dir, core, h, start, state, toJudging } = await boot();
  try {
    core.hello_from("n-eff");
    const A = await start();
    await toJudging(A.id, A.t);
    await h.chat!.post(A.id, { text: "it worked" }, "human:cheng");
    assert.equal(state(A.id), "done");
    const lines = h.chat!.list(A.id).map((m) => m.text);
    const at = lines.indexOf("it worked");
    assert.ok(at >= 0, JSON.stringify(lines));
    assert.ok(lines.slice(at + 1).some((l) => /confirmed by you/.test(l)), JSON.stringify(lines));
  } finally {
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
