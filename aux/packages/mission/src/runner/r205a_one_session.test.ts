// R205-A (Cheng 11 Dec: "In the minion there should only be a single session and single agent. The step runner and the user shared the
// same agent." refined: "each mission is a separate session with separate canvas and agent"; R204: the owner's help mid-step reached an
// agent that did not have the remaining steps). Design research/v1.1-memory-skills/07-r205-one-agent-per-minion.md sections 1 and 2.1.
// One session per mission on a machine (mission:<mission_id>); each run sends the brief (the WHOLE step list) once, riding its first agent
// step turn; each step turn says "Now do step N of M" with the plan status. Real mission runner on the real A8 TaskRunner; a fake host,
// sender, agent and step port at the edge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { createMissionRunner, DEFAULT_STEP_PAUSE_MS } from "./run.ts";
import { missionSessions } from "./mission_session.ts";
import type { MissionAgentPort, MissionTurnRequest, TurnIO } from "./types.ts";

const origin = "http://127.0.0.1:42003";
type Sent = { kind: string; payload: Record<string, unknown> };

function rig(o: { pauseMs?: number; hold?: (req: MissionTurnRequest) => Promise<void>; look?: () => string[]; said?: string } = {}) {
  const sent: Sent[] = [];
  const turns: MissionTurnRequest[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  const running = new Set<string>();
  let most = 0;
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }) };
  const agent: MissionAgentPort = {
    runTurn: async (req: MissionTurnRequest, _io: TurnIO) => {
      turns.push(req);
      starts.push(Date.now());
      running.add(req.session_id);
      most = Math.max(most, running.size);
      try {
        await o.hold?.(req);
      } finally {
        running.delete(req.session_id);
      }
      ends.push(Date.now());
      return { stop_reason: "end", text: o.said ?? "Done. Step done: yes" };
    },
  };
  const mr = createMissionRunner({
    stepPauseMs: o.pauseMs ?? 0,
    host: { open: async (p) => ({ pane_id: `pane-${p.mission_id}` }), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender,
    steps: { look: async () => o.look?.() ?? ['page "App"', 'text "ready"'] },
    pauseWaitMs: 30,
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "a1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "a1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const meta = [
    { instruction: "Show the arrivals board", goal: "the board is shown", done_when: "the page is ready", kind: "once", way_hint: "agent" },
    { instruction: "Search for Changi", goal: "Changi is in view", done_when: "the page is ready", kind: "once", way_hint: "agent" },
    { instruction: "Post the arrivals count in chat", goal: "count posted", done_when: "the page is ready", kind: "once", way_hint: "agent" },
  ];
  const assign = (task_id: string, mission_id: string) =>
    runner.assign({ task_id, run_id: `run-${task_id}`, mission_id, app_id: "app-1", app: { app_id: "app-1", source: "web", origin, name: "Flight map" }, body: JSON.stringify({ mission_id, mission_name: `Mission ${mission_id}`, objective: "Count the arrivals at Changi", app_origin: origin, instruction: "do the steps", steps: meta.map((s) => s.instruction), steps_meta: meta, mode: "supervisor" }) } as never);
  const progress = (): string[] => sent.filter((s) => s.kind === "task.progress").map((s) => String(s.payload["text"] ?? ""));
  return { mr, runner, turns, starts, ends, assign, progress, sent, most: () => most };
}

test("R205-A: a 3-step task runs its 3 step turns in session mission:m1; the brief (the whole step list) rides the first one only", async () => {
  const r = rig();
  await r.assign("t1", "m1");
  await r.runner.idle();
  assert.equal(r.turns.length, 3, r.progress().join("\n"));
  assert.deepEqual(r.turns.map((t) => t.session_id), ["mission:m1", "mission:m1", "mission:m1"]);
  const [first, second, third] = r.turns.map((t) => t.text);
  // the brief: objective, mode, the whole step list with done-when, the app and pane, the fixed rules
  assert.match(first!, /Mission brief/);
  assert.match(first!, /Count the arrivals at Changi/);
  assert.match(first!, /Supervisor/);
  assert.match(first!, /1\. Show the arrivals board[^\n]*Done when: the page is ready/);
  assert.match(first!, /2\. Search for Changi/);
  assert.match(first!, /3\. Post the arrivals count in chat/);
  assert.match(first!, /pane pane-m1/);
  assert.match(first!, /Now do step 1 of 3/);
  // the brief is sent once per run
  assert.doesNotMatch(second!, /Mission brief/);
  assert.doesNotMatch(third!, /Mission brief/);
  assert.match(second!, /Now do step 2 of 3/);
  assert.match(third!, /Now do step 3 of 3/);
  assert.ok(r.progress().some((l) => /^Step 3 of 3 confirmed/.test(l)), r.progress().join("\n"));
});

test("R205-A: step 2's prompt lists steps 1-3 with 1 confirmed (the plan status), plus the check of step 1 as a runner note", async () => {
  const r = rig();
  await r.assign("t1", "m1");
  await r.runner.idle();
  const p = r.turns[1]!.text;
  assert.match(p, /Plan \(step 2 of 3\)/);
  assert.match(p, /^1 ✓ confirmed: /m);
  assert.match(p, /^2 → now$/m);
  assert.match(p, /^3 ○ next$/m);
  assert.match(p, /Do ONLY this step now: Search for Changi/);
  assert.match(p, /Done when: the page is ready/);
  assert.match(p, /Step 1 was checked: confirmed/);
  const plan = p.split("\n").filter((l) => /^\d+ [✓→○✗]|^Plan \(/.test(l));
  assert.ok(plan.length <= 15);
});

test("R205-A: a second run of m1 uses the same session and gets the brief again (once per run)", async () => {
  const r = rig();
  await r.assign("t1", "m1");
  await r.runner.idle();
  await r.assign("t2", "m1");
  await r.runner.idle();
  assert.equal(r.turns.length, 6);
  assert.ok(r.turns.every((t) => t.session_id === "mission:m1"));
  assert.match(r.turns[3]!.text, /Mission brief/);
  assert.equal(r.turns[3]!.task_id, "t2");
});

test("R205-A: mission m2 at the same time on the same machine runs in mission:m2, alongside m1", async () => {
  let release!: () => void;
  const both = new Promise<void>((res) => (release = res));
  const seen = new Set<string>();
  const r = rig({
    hold: async (req) => {
      seen.add(req.mission_id);
      if (seen.size === 2) release();
      await Promise.race([both, new Promise<void>((res) => setTimeout(res, 1500))]);
    },
  });
  await r.assign("t1", "m1");
  await r.assign("t2", "m2");
  await r.runner.idle();
  assert.equal(r.most(), 2, "the two missions' step turns ran at the same time");
  for (const t of r.turns) assert.equal(t.session_id, `mission:${t.mission_id}`);
  assert.equal(r.turns.filter((t) => t.mission_id === "m2").length, 3);
  assert.equal(r.turns.filter((t) => t.mission_id === "m1").length, 3);
  assert.match(r.turns.find((t) => t.mission_id === "m2")!.text, /pane pane-m2/);
  assert.equal(r.sent.filter((s) => s.kind === "task.result").length, 2);
});

test("R205-A: the done-when check is unchanged: a page that does not show it leaves the step not confirmed", async () => {
  const r = rig({ look: () => ['page "App"', 'text "loading"'], said: "The map did not open. Step done: no" });
  await r.assign("t1", "m1");
  await r.runner.idle();
  // Supervisor: the step had its one extra try (same session), then the run stops with a line
  assert.ok(r.turns.length >= 2 && r.turns.every((t) => t.session_id === "mission:m1"));
  assert.ok(r.progress().some((l) => /^Step 1 of 3 could not be confirmed/.test(l)), r.progress().join("\n"));
  assert.equal(r.sent.find((s) => s.kind === "task.blocked")?.payload["block_reason"], "step_unconfirmed");
});

test("R205-A: the 3 s pause between steps is unchanged", async () => {
  assert.equal(DEFAULT_STEP_PAUSE_MS, 3000);
  const PAUSE = 200;
  const r = rig({ pauseMs: PAUSE });
  await r.assign("t1", "m1");
  await r.runner.idle();
  assert.equal(r.starts.length, 3);
  assert.ok(r.starts[1]! - r.ends[0]! >= PAUSE - 5, `gap ${r.starts[1]! - r.ends[0]!} ms`);
  assert.ok(r.starts[2]! - r.ends[1]! >= PAUSE - 5, `gap ${r.starts[2]! - r.ends[1]!} ms`);
});

test("R205-A: a note kept in the mission's session rides the next step turn, once", async () => {
  const r = rig();
  r.mr.missionSession("m1").note("The owner said: use the search box at the top.");
  await r.assign("t1", "m1");
  await r.runner.idle();
  assert.match(r.turns[0]!.text, /use the search box at the top/);
  assert.doesNotMatch(r.turns[1]!.text, /use the search box at the top/);
});

test("R205-A: missionSessions: one session per mission, id mission:<id>; one turn at a time; steer and cancel", async () => {
  const steered: string[] = [];
  const cancelled: string[] = [];
  const s = missionSessions({
    steerTurn: async (_agent, session_id, text) => void steered.push(`${session_id}:${text}`),
    cancelTurn: async (_agent, session_id) => void cancelled.push(session_id),
    talkTurn: async (ses, text) => ({ stop_reason: "end", text: `answer in ${ses.id} to ${text.includes("owner") ? "the owner" : "?"}` }),
  });
  const m1 = s.of("m1");
  assert.equal(m1.id, "mission:m1");
  assert.equal(s.of("m1"), m1, "the same session every time");
  assert.equal(s.of("m2").id, "mission:m2");
  m1.agent = "a1";
  // ONE turn at a time: a second step waits for the first
  const order: string[] = [];
  let go!: () => void;
  const a = m1.step(async () => {
    order.push("a start");
    await new Promise<void>((res) => (go = res));
    order.push("a end");
  });
  const b = m1.step(async () => void order.push("b"));
  await new Promise((res) => setImmediate(res));
  assert.equal(m1.busy(), true);
  assert.deepEqual(order, ["a start"]);
  // a steer while a turn runs goes into it
  assert.equal(await m1.steer("try the search box", "owner"), "steered");
  assert.deepEqual(steered, ["mission:m1:try the search box"]);
  go();
  await Promise.all([a, b]);
  assert.deepEqual(order, ["a start", "a end", "b"]);
  assert.equal(m1.busy(), false);
  // no turn runs: the words are kept for the next turn
  assert.equal(await m1.steer("then post it", "owner"), "queued");
  assert.ok(m1.preface().some((l) => l.includes("then post it")));
  assert.deepEqual(m1.preface(), [], "taken once");
  assert.match(await m1.talk("how far are you?", "owner"), /answer in mission:m1 to the owner/);
  // cancel: the running turn of the session is cancelled
  let stop!: () => void;
  const c = m1.step(() => new Promise<void>((res) => (stop = res)));
  await new Promise((res) => setImmediate(res));
  await m1.cancel();
  assert.deepEqual(cancelled, ["mission:m1"]);
  stop();
  await c;
  s.end("m1");
  assert.notEqual(s.of("m1"), m1, "an ended mission's session object is forgotten (the ledger keeps its history)");
});
