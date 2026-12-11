// v1.1.1 D12 (Cheng 10 Dec bugs "the mission auto restart again": a new 8-step run went to effibit01 at 12:30:45 while run 15 ran;
// an old 9 Dec question showed instead of the current run's). One run per mission: take_work refuses while a run of the mission is
// still running, a chat request for a new run becomes ONE plan card for the owner (never a direct assign), and when a new run is set
// up the older runs' open task rows are closed (final, reason superseded) so an old question can never become current again.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createAssist as createAssistReal, readAssistChatsSync } from "../assist/assist.ts";
import { byTime, FindingsConsumer, SUPERSEDED } from "../findings/consume.ts";
import { pausedQuestion } from "../runner/steps.ts";
import type { MissionEvent } from "../store/projection.ts";
import { MissionStore } from "../store/store.ts";
import { runStillRunningText, takeWork } from "./work.ts";

const STEPS8 = ["open the map", "search Changi", "open flights", "turn the layer on", "read the count", "zoom out", "report", "clean up"];

// ---- take_work while run 15 runs ------------------------------------------------------------------------------------

test("D12: take_work for a mission whose run is still running is refused in plain words and no task is assigned", async () => {
  const created: unknown[] = [];
  const deps = {
    missions: {
      get: () => ({ mission: { mission_id: "m-1", state: "running", name: "Changi flights", plan_revision: 1 } }),
      record: async () => {},
      transition: async () => {},
    },
    tasks: { create: async (t: unknown) => (created.push(t), { task: { task_id: `T${created.length}` }, created: true }) },
    fleetStatus: async () => ({ nodes: [] }),
    busyRun: (id: string) => (id === "m-1" ? 15 : undefined),
  };
  await assert.rejects(
    () => takeWork(deps as never, { mission_id: "m-1", assignee: "minion:n_eff", machine_name: "effibit01", instruction: "the 8 steps", steps: STEPS8, nonce: "a" }),
    (err: Error) => err.message === "Run 15 of Changi flights is still running; stop it first or wait.",
  );
  assert.equal(created.length, 0, "no task was assigned");
  assert.equal(runStillRunningText(15, "Changi flights"), "Run 15 of Changi flights is still running; stop it first or wait.");
  // a mission with no run under way still takes the work
  await takeWork({ ...deps, busyRun: () => undefined } as never, { mission_id: "m-1", assignee: "minion:n_eff", instruction: "check the disk", nonce: "b" });
  assert.equal(created.length, 1);
});

// ---- the helper's hand-off ------------------------------------------------------------------------------------------

const createAssist = (d: Parameters<typeof createAssistReal>[0]) => createAssistReal({ agentName: () => "", ...d });
const now = () => new Date("2026-12-10T04:30:45Z");
const MACHINES = [{ node: "n_eff", name: "effibit01 (Windows)", online: true }, { node: "n-local", name: "main machine", online: true }];
const BRIEF = ["Mission: Changi flights (done)", "Objective: count the flights at Changi", "Plan steps (machine = assignee):", ...STEPS8.map((s, i) => `  ${i + 1}. ${s} (effibit01)`)].join("\n");
const stateDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "d12-one-run-"));
function scripted(replies: string[]) {
  const prompts: string[] = [];
  return { prompts, runTurn: async (p: string) => (prompts.push(p), replies.shift() ?? "") };
}
function work(o: { busy?: string | null } = {}) {
  const takes: Array<{ node: string; instruction: string }> = [];
  const plans: Array<{ mission_id: string; by?: string }> = [];
  return {
    takes,
    plans,
    deps: {
      take: async (i: { node: string; request: { instruction: string } }) => {
        takes.push({ node: i.node, instruction: i.request.instruction });
        return { task_id: `t${takes.length}`, moved_to_running: false, was: "running", done: Promise.resolve({ text: "ok", outcome: "done" as const }) };
      },
      stop: async () => 0,
      status: () => "",
      busy: async () => o.busy ?? null,
      planRun: async (mission_id: string, by?: string) => {
        plans.push({ mission_id, ...(by ? { by } : {}) });
        return "I am planning run 16 of Changi flights; its plan card will be in this chat for your approval.";
      },
    },
  };
}

test("D12: a chat request for a new run of the mission gives one plan card for the owner and no assign (handOff never hands out a mission's steps)", async () => {
  const w = work();
  const s = scripted([
    JSON.stringify({ say: "Handing all 8 steps to effibit01.", take_work: { machine: "effibit01", instruction: "run the mission", steps: STEPS8 } }),
    JSON.stringify({ say: "And the main machine too.", take_work: { machine: "main machine", instruction: "run the mission", steps: STEPS8 } }),
    JSON.stringify({ say: "The plan is in this chat for your approval.", patch: null }),
  ]);
  const a = createAssist({ runTurn: s.runTurn, now, stateDir: stateDir(), missionBrief: () => BRIEF, machines: () => MACHINES, work: w.deps as never });
  await a.ask({ screen: "operate", text: "run the mission again", mission_id: "m-1", by: "cheng" });
  assert.equal(w.takes.length, 0, `no task was handed out: ${JSON.stringify(w.takes)}`);
  assert.deepEqual(w.plans.map((p) => p.mission_id), ["m-1"], "one plan card asked for, once");
  assert.match(s.prompts[1]!, /plan card/, "the helper hears that the run waits for the owner's approval");
});

test("D12: while run 15 is still running the helper hands nothing out and the chat says so in plain words", async () => {
  const busy = "Run 15 of Changi flights is still running; stop it first or wait.";
  const w = work({ busy });
  const s = scripted([
    JSON.stringify({ say: "Handing it to effibit01.", take_work: { machine: "effibit01", instruction: "check the flights again" } }),
    JSON.stringify({ say: "It is still running.", patch: null }),
  ]);
  const dir = stateDir();
  const a = createAssist({ runTurn: s.runTurn, now, stateDir: dir, missionBrief: () => BRIEF, machines: () => MACHINES, work: w.deps as never });
  await a.ask({ screen: "operate", text: "check the flights again", mission_id: "m-1" });
  assert.equal(w.takes.length, 0, "no task while the run runs");
  assert.equal(w.plans.length, 0, "no new plan while the run runs");
  assert.ok(s.prompts[1]!.includes(busy), "the helper hears why");
  // R200 F9: the mission's chat is its own file under assist-chats/
  assert.ok(readAssistChatsSync(dir)["assist-operate-m-1"]!.some((m) => m.text.includes(busy)), "the owner reads it in the mission's chat");
});

// ---- the findings consumer: older runs' open rows are closed when a new run is set up --------------------------------

let seq = 0;
function ev(kind: string, payload: Record<string, unknown>, ts = `2026-12-10T04:00:${String(seq + 1).padStart(2, "0")}Z`): MissionEvent {
  seq++;
  return { seq, event_id: `e-${seq}`, kind, ts, payload };
}
const QUESTION = (step: number) => pausedQuestion({ step, steps: 8, instruction: "Turn the live flights layer on", done_when: "Live Flights reads ON", tried: ["skill", "agent"], evidence: "page" });

test("D12: when a new run is set up, the 9 Dec blocked row of the old run is final (superseded); a late line from it never opens it again", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "d12-consume-"));
  const store = new MissionStore(path.join(dir, "mission.db"));
  try {
    const c = new FindingsConsumer(store);
    seq = 0;
    for (const e of [
      ev("mission_created", { mission_id: "m-1", text: "Changi", interests: [] }),
      ev("mission_state_change", { mission_id: "m-1", from: "draft", to: "planned" }),
      ev("mission_planned", { mission_id: "m-1", revision: 1, steps: [{ step_no: 1, instruction: "open", assignee: "minion:eff", app_origin: "https://app.example", task_id: "t-old" }] }),
      ev("task_assigned", { op: "create", task_id: "t-old", run_id: "queue:t-old", mission_id: "m-1", assignee: "minion:eff" }),
      ev("task_claimed", { task_id: "t-old", run_id: "r-old", claimed_by: "eff" }),
      ev("task_progress", { task_id: "t-old", run_id: "r-old", text: QUESTION(3), at: "2026-12-09T09:00:00Z" }),
    ]) c.apply(e);
    assert.equal(store.get("m-1")!.state, "blocked", "the 9 Dec question blocks the old run");
    // the old run ended without its task closing (stopped across a restart), then the owner set it up again: a new run
    c.apply(ev("mission_state_change", { mission_id: "m-1", from: "blocked", to: "failed" }));
    c.apply(ev("mission_state_change", { mission_id: "m-1", from: "failed", to: "draft" }));
    const old = c.taskStates("m-1").find((r) => r.task_id === "t-old")!;
    assert.equal(old.final, true, "the old run's open row is final");
    assert.equal(old.block_reason, SUPERSEDED);
    // a late line from the old task does not open its row again
    c.apply(ev("task_progress", { task_id: "t-old", run_id: "r-old", text: QUESTION(4) }));
    assert.equal(c.taskStates("m-1").find((r) => r.task_id === "t-old")!.final, true, "still final after a late line");
    // the new run: its task runs and the mission is running, not held blocked by the old question
    for (const e of [
      ev("mission_state_change", { mission_id: "m-1", from: "draft", to: "planned" }),
      ev("mission_planned", { mission_id: "m-1", revision: 2, steps: [{ step_no: 1, instruction: "open", assignee: "minion:eff", app_origin: "https://app.example", task_id: "t-new" }] }),
      ev("mission_state_change", { mission_id: "m-1", from: "planned", to: "running" }),
      ev("task_assigned", { op: "create", task_id: "t-new", run_id: "queue:t-new", mission_id: "m-1", assignee: "minion:eff" }),
      ev("task_claimed", { task_id: "t-new", run_id: "r-new", claimed_by: "eff" }),
      ev("task_progress", { task_id: "t-new", run_id: "r-new", text: "Step 1 of 8: open the map" }),
    ]) c.apply(e);
    assert.equal(store.get("m-1")!.state, "running", "the new run runs; the old question does not block it");
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("D12: updated_at is compared as times, not text (a +08:00 time and a Z time)", () => {
  const rows = ["2026-12-10T05:00:00Z", "2026-12-10T12:30:00+08:00", "2026-12-09T23:59:00Z"];
  assert.deepEqual([...rows].sort(byTime), ["2026-12-09T23:59:00Z", "2026-12-10T12:30:00+08:00", "2026-12-10T05:00:00Z"]);
});
