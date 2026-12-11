// R205-E: mission session warm on arrival, rollover on context usage > 0.6 or >= 3 compactions,
// bounded results digest (<= 40 lines), and ended-session guards.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { missionSessions } from "./mission_session.ts";
import { createMissionRunner, type MissionRunnerOptions } from "./run.ts";
import { runApprovals } from "../trust/run_approvals.ts";
import type { MissionAgentPort, MissionTurnRequest, RunnerApp, TurnIO } from "./types.ts";

test("R205-E: warm on arrival warms current segment once, handles rejection via onError, and warms new segment after rollover", async () => {
  const warmCalls: Array<{ agent: string; session_id: string }> = [];
  const errors: unknown[] = [];
  let shouldReject = false;

  const sessions = missionSessions({
    warmSession: async (agent, session_id) => {
      warmCalls.push({ agent, session_id });
      if (shouldReject) throw new Error("warm failed");
    },
    onError: (err) => void errors.push(err),
  });

  const s = sessions.of("m1");
  assert.equal(await s.warm("a1"), true);
  assert.deepEqual(warmCalls, [{ agent: "a1", session_id: "mission:m1" }]);

  // Second warm on the same segment does not invoke warmSession again.
  await s.warm("a1");
  assert.equal(warmCalls.length, 1);

  // Rejecting warmSession notifies onError and resolves false without throwing.
  shouldReject = true;
  const sErr = sessions.of("m-err");
  assert.equal(await sErr.warm("a1"), false);
  assert.equal(errors.length, 1);

  // Roll over m1 to mission:m1:2 and warm again -> warms the new segment.
  shouldReject = false;
  s.recordUsage({ used: 70_000, window: 100_000 });
  await s.brief("Mission brief: segment 2");
  assert.equal(s.id, "mission:m1:2");

  assert.equal(await s.warm("a1"), true);
  assert.deepEqual(warmCalls.at(-1), { agent: "a1", session_id: "mission:m1:2" });
});

test("R205-E: rollover on fake usage > 0.6 (threshold check, results digest, and async contextUsage)", async () => {
  let usage = { used: 60_000, window: 100_000 };
  const sessions = missionSessions({
    contextUsage: () => usage,
  });

  const s = sessions.of("m1");
  assert.equal(s.id, "mission:m1");
  assert.equal(s.segment, 1);

  // At ratio 0.6 (not > 0.6), brief stays on mission:m1.
  await s.brief("Mission brief: run 1");
  assert.equal(s.id, "mission:m1");
  assert.equal(s.segment, 1);
  assert.deepEqual(s.segments(), ["mission:m1"]);
  // Drain preface from run 1.
  assert.ok(s.preface().join("\n").includes("Mission brief: run 1"));

  // At ratio 0.7 (> 0.6), after recording results/decisions, brief rolls over to mission:m1:2.
  usage = { used: 70_000, window: 100_000 };
  s.recordResult("step 1: confirmed arrivals board");
  s.recordResult("owner decision: prioritize Terminal 3");
  await s.brief(() => "Mission brief: run 2");

  assert.equal(s.id, "mission:m1:2");
  assert.equal(s.segment, 2);
  assert.deepEqual(s.segments(), ["mission:m1", "mission:m1:2"]);
  const prefaceText = s.preface().join("\n");
  assert.ok(prefaceText.includes("Mission brief: run 2"), "preface includes new brief");
  assert.ok(prefaceText.includes("step 1: confirmed arrivals board"), "preface includes recorded step result");
  assert.ok(prefaceText.includes("owner decision: prioritize Terminal 3"), "preface includes owner decision");

  // Async deps.contextUsage returning Promise<{ used: 70_000, window: 100_000 }> with await s.brief + s.step.
  const asyncSessions = missionSessions({
    contextUsage: async () => ({ used: 70_000, window: 100_000 }),
  });
  const sAsync = asyncSessions.of("m-async");
  sAsync.recordResult("step 1: done");
  await sAsync.brief("Mission brief: async run");
  assert.equal(sAsync.id, "mission:m-async:2");
  assert.equal(sAsync.segment, 2);

  let stepSeenId = "";
  let stepPreface = "";
  await sAsync.step(async () => {
    stepSeenId = sAsync.id;
    stepPreface = sAsync.preface().join("\n");
  });
  assert.equal(stepSeenId, "mission:m-async:2");
  assert.ok(stepPreface.includes("Mission brief: async run"));
  assert.ok(stepPreface.includes("step 1: done"));
});

test("R205-E: rollover on >= 3 compactions resets segment counter and rolls to :2 then :3", async () => {
  const sessions = missionSessions({
    contextUsage: () => ({ used: 20_000, window: 100_000 }),
  });

  const s = sessions.of("m-compact");
  s.recordCompaction();
  s.recordCompaction();
  await s.brief("brief 1");
  assert.equal(s.id, "mission:m-compact");
  assert.equal(s.segment, 1);

  // 3rd compaction triggers rollover on next brief -> :2 and resets compactions to 0.
  s.recordCompaction();
  await s.brief("brief 2");
  assert.equal(s.id, "mission:m-compact:2");
  assert.equal(s.segment, 2);

  // 2 compactions on :2 stay on :2.
  s.recordCompaction(2);
  await s.brief("brief 2b");
  assert.equal(s.id, "mission:m-compact:2");
  assert.equal(s.segment, 2);

  // 3rd compaction on :2 rolls over to :3.
  s.recordCompaction();
  await s.brief("brief 3");
  assert.equal(s.id, "mission:m-compact:3");
  assert.equal(s.segment, 3);
  assert.deepEqual(s.segments(), ["mission:m-compact", "mission:m-compact:2", "mission:m-compact:3"]);

  // Also verify deps.compactions triggers rollover at >= 3.
  let externalCompactions = 2;
  const depSessions = missionSessions({
    contextUsage: () => ({ used: 20_000, window: 100_000 }),
    compactions: async () => externalCompactions,
  });
  const sDep = depSessions.of("m-dep-compact");
  await sDep.brief("dep brief 1");
  assert.equal(sDep.id, "mission:m-dep-compact");
  externalCompactions = 3;
  await sDep.brief("dep brief 2");
  assert.equal(sDep.id, "mission:m-dep-compact:2");
});

test("R205-E: results digest <= 40 lines includes latest results and mentions omitted earlier items", async () => {
  const sessions = missionSessions();
  const s = sessions.of("m-digest");

  for (let i = 1; i <= 60; i++) {
    s.recordResult(`step ${i}: completed check ${i}`);
  }
  s.recordUsage({ used: 70_000, window: 100_000 });

  const briefText = "Mission brief: digest run";
  await s.brief(briefText);
  assert.equal(s.id, "mission:m-digest:2");

  const prefaceLines = s.preface().flatMap((entry) => entry.split("\n"));
  assert.ok(prefaceLines.includes(briefText), "preface includes the brief text");

  const digestLines = prefaceLines.filter((line) => line.length > 0 && line !== briefText);
  assert.ok(digestLines.length > 0 && digestLines.length <= 40, `expected digest <= 40 lines, got ${digestLines.length}`);

  const digestText = digestLines.join("\n");
  assert.ok(digestText.includes("step 60: completed check 60"), "digest includes latest result (step 60)");
  assert.match(digestText, /omit|earlier/i, "digest mentions omitted earlier items");
});

test("R205-E: ended session refuses turns, throws on brief, returns false on warm, and allows fresh rerun", async () => {
  const warmCalls: string[] = [];
  const sessions = missionSessions({
    warmSession: async (_agent, session_id) => void warmCalls.push(session_id),
    talkTurn: async () => ({ stop_reason: "end", text: "ok" }),
  });

  const m1 = sessions.of("m1");
  assert.equal(m1.ended(), false);
  assert.equal(sessions.isEnded("m1"), false);

  sessions.end("m1");

  assert.equal(m1.ended(), true);
  assert.equal(sessions.isEnded("m1"), true);

  await assert.rejects(() => m1.step(async () => "nope"));
  await assert.rejects(() => m1.talk("hello", "owner"));
  await assert.rejects(() => m1.steer("nudge", "owner"));
  assert.throws(() => m1.brief("new brief"));
  assert.equal(await m1.warm("a1"), false);
  assert.equal(warmCalls.length, 0, "warmSession not called for ended session");

  // R205-A rerun semantics: sessions.of("m1") returns a fresh, non-ended session.
  const m1Rerun = sessions.of("m1");
  assert.notEqual(m1Rerun, m1);
  assert.equal(m1Rerun.ended(), false);
  assert.equal(m1Rerun.id, "mission:m1");
});

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function until(pred: () => boolean, what: string, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

test("R205-E live MissionRunner: warm on arrival during approval wait, rollover to mission:<id>:2 with results digest, and endMission", async (t) => {
  const origin = "http://127.0.0.1:42003";
  const warmCalls: Array<{ agent: string; session_id: string }> = [];
  const usageBySession = new Map<string, { used: number; window: number }>();
  const compactionsBySession = new Map<string, number>();
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const turns: MissionTurnRequest[] = [];
  let hostOpenCount = 0;

  const sender: minion.FleetSender = {
    send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }),
  };
  const agent: MissionAgentPort = {
    runTurn: async (req: MissionTurnRequest, _io: TurnIO) => {
      turns.push(req);
      return { stop_reason: "end", text: "Done. Step done: yes" };
    },
  };
  const mrOpts: MissionRunnerOptions & {
    warmSession?: (agent: string, session_id: string) => Promise<void>;
    contextUsage?: (session_id: string, mission_id: string) => { used: number; window: number } | null;
    compactions?: (session_id: string, mission_id: string) => number;
  } = {
    stepPauseMs: 0,
    host: {
      open: async (p) => {
        hostOpenCount++;
        return { pane_id: `pane-${p.mission_id}` };
      },
      close: async () => undefined,
      closeMission: async () => [],
    },
    agent,
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender,
    steps: { look: async () => ['page "App"', 'text "ready"'] },
    pauseWaitMs: 30,
    warmSession: async (agentId, session_id) => {
      warmCalls.push({ agent: agentId, session_id });
    },
    contextUsage: (session_id) => usageBySession.get(session_id) ?? null,
    compactions: (session_id) => compactionsBySession.get(session_id) ?? 0,
  };
  const mr = createMissionRunner(mrOpts);
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({
      listAgents: async () => [{ agent: "a1" }],
      runTurn: async () => ({ stop_reason: "end", text: "plain" }),
      cancelTurn: async () => undefined,
    }),
    defaultAgent: "a1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  const unhook = mr.install(runner);

  t.after(async () => {
    runApprovals.cancelTask("t-live-1");
    runApprovals.cancelTask("t-live-2");
    mr.stopTask("t-live-1");
    mr.stopTask("t-live-2");
    await Promise.race([runner.idle(), sleep(1500)]);
    runner.close();
    unhook();
  });

  const meta1 = [
    { instruction: "Open the arrivals board", goal: "arrivals board is open", done_when: "the page is ready", kind: "once", way_hint: "agent" },
    { instruction: "Filter flights for Changi", goal: "Changi flights shown", done_when: "the page is ready", kind: "once", way_hint: "agent" },
  ];
  await runner.assign({
    task_id: "t-live-1",
    run_id: "run-t-live-1",
    mission_id: "m-live",
    app_id: "app-1",
    app: { app_id: "app-1", source: "web", origin, name: "Flight map" },
    body: JSON.stringify({
      mission_id: "m-live",
      mission_name: "Mission m-live",
      objective: "Check arrivals at Changi",
      app_origin: origin,
      instruction: "do task 1 steps",
      steps: meta1.map((s) => s.instruction),
      steps_meta: meta1,
      mode: "operator",
    }),
  } as never);

  await until(() => runApprovals.pending("m-live").length === 1, "operator start approval");
  await until(() => warmCalls.length >= 1, "warm on arrival during approval wait", 1000);
  assert.equal(runApprovals.pending("m-live").length, 1, "still waiting on operator start approval");
  assert.equal(hostOpenCount, 0, "warmed before host.open");
  assert.equal(turns.length, 0, "warmed before agent.runTurn");
  assert.deepEqual(warmCalls, [{ agent: "a1", session_id: "mission:m-live" }]);

  const approval = runApprovals.pending("m-live")[0]!;
  assert.equal(runApprovals.decide(approval.id, "approve", "owner"), true);
  await runner.idle();

  assert.equal(turns.length, 2);
  assert.deepEqual(turns.map((x) => x.session_id), ["mission:m-live", "mission:m-live"]);
  const task1Result = sent.find((s) => s.kind === "task.result" && s.payload["task_id"] === "t-live-1");
  assert.ok(task1Result, "task 1 completed with task.result");
  const stepResults1 = task1Result.payload["step_results"] as Array<{ step: number; confirmed: boolean }> | undefined;
  assert.equal(stepResults1?.length, 2);
  assert.ok(stepResults1?.every((r) => r.confirmed), "task 1 steps confirmed");

  // Trigger rollover on next brief (> 0.6 usage).
  usageBySession.set("mission:m-live", { used: 70_000, window: 100_000 });

  const turnsBeforeTask2 = turns.length;
  const meta2 = [
    { instruction: "Confirm gate assignments", goal: "gates confirmed", done_when: "the page is ready", kind: "once", way_hint: "agent" },
    { instruction: "Summarize arrivals status", goal: "summary ready", done_when: "the page is ready", kind: "once", way_hint: "agent" },
  ];
  await runner.assign({
    task_id: "t-live-2",
    run_id: "run-t-live-2",
    mission_id: "m-live",
    app_id: "app-1",
    app: { app_id: "app-1", source: "web", origin, name: "Flight map" },
    body: JSON.stringify({
      mission_id: "m-live",
      mission_name: "Mission m-live",
      objective: "Check arrivals at Changi",
      app_origin: origin,
      instruction: "do task 2 steps",
      steps: meta2.map((s) => s.instruction),
      steps_meta: meta2,
      mode: "supervisor",
    }),
  } as never);
  await runner.idle();

  const task2Turns = turns.slice(turnsBeforeTask2);
  assert.equal(task2Turns.length, 2);
  assert.ok(
    warmCalls.some((c) => c.agent === "a1" && c.session_id === "mission:m-live"),
    "warmCalls warmed mission:m-live",
  );
  assert.ok(
    task2Turns.every((x) => x.session_id === "mission:m-live:2"),
    `expected task 2 turns on mission:m-live:2, got ${task2Turns.map((x) => x.session_id).join(", ")}`,
  );
  assert.match(task2Turns[0]!.text, /Mission brief/);
  assert.match(task2Turns[0]!.text, /Previous results and owner decisions digest:/);
  assert.match(task2Turns[0]!.text, /step\s*1/i);
  assert.match(task2Turns[0]!.text, /confirmed/i);

  const ses = mr.missionSession("m-live");
  assert.equal(ses.ended(), false);
  await mr.endMission("m-live");
  assert.equal(ses.ended(), true);
  await assert.rejects(() => ses.step(async () => "nope"));
});

test("R205-E + R205-D: rollover to mission:<id>:2 keeps the mission's pane and app claims while refusing other missions", async (t) => {
  const excelApp: RunnerApp = { app_id: "excel-app", source: "desktop", command: "excel.exe", name: "Excel" };
  const usageBySession = new Map<string, { used: number; window: number }>();
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const turns: MissionTurnRequest[] = [];
  let hostOpenCount = 0;

  const sender: minion.FleetSender = {
    send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }),
  };
  const agent: MissionAgentPort = {
    runTurn: async (req: MissionTurnRequest, _io: TurnIO) => {
      turns.push(req);
      return { stop_reason: "end", text: "Done. Step done: yes" };
    },
  };
  const mrOpts: MissionRunnerOptions & {
    contextUsage?: (session_id: string, mission_id: string) => { used: number; window: number } | null;
  } = {
    stepPauseMs: 0,
    host: {
      open: async () => {
        hostOpenCount++;
        return { pane_id: "pane-excel-m1" };
      },
      close: async () => undefined,
      closeMission: async () => [],
    },
    agent,
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender,
    steps: { look: async () => ['page "Excel"', 'text "ready"'] },
    pauseWaitMs: 30,
    contextUsage: (session_id) => usageBySession.get(session_id) ?? null,
  };
  const mr = createMissionRunner(mrOpts);
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({
      listAgents: async () => [{ agent: "a1" }],
      runTurn: async () => ({ stop_reason: "end", text: "plain" }),
      cancelTurn: async () => undefined,
    }),
    defaultAgent: "a1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  const unhook = mr.install(runner);

  t.after(async () => {
    runApprovals.cancelTask("t-claim-1");
    runApprovals.cancelTask("t-claim-2");
    mr.stopTask("t-claim-1");
    mr.stopTask("t-claim-2");
    await mr.endMission("m-claim").catch(() => undefined);
    await Promise.race([runner.idle(), sleep(1500)]);
    runner.close();
    unhook();
  });

  const step1Meta = [
    { instruction: "Open the workbook", goal: "workbook is open", done_when: "the page is ready", kind: "once", way_hint: "agent" },
  ];
  await runner.assign({
    task_id: "t-claim-1",
    run_id: "run-t-claim-1",
    mission_id: "m-claim",
    app_id: excelApp.app_id,
    app: excelApp,
    body: JSON.stringify({
      mission_id: "m-claim",
      mission_name: "Mission m-claim",
      objective: "Update Excel sheet",
      instruction: "open workbook",
      steps: step1Meta.map((s) => s.instruction),
      steps_meta: step1Meta,
      mode: "supervisor",
    }),
  } as never);
  await runner.idle();

  assert.equal(hostOpenCount, 1);
  assert.equal(turns.length, 1);
  assert.equal(turns[0]!.session_id, "mission:m-claim");
  assert.equal(mr.claims.paneOwner("pane-excel-m1")?.mission_id, "m-claim");
  assert.equal(mr.claims.appOwner("desktop:excel-app")?.mission_id, "m-claim");
  assert.equal(mr.claims.refusal("pane-excel-m1", "mission:m-claim"), undefined);
  assert.match(mr.claims.refusal("pane-excel-m1", "mission:m-other") ?? "", /belongs to mission/i);

  // Trigger rollover on next brief (> 0.6 usage).
  usageBySession.set("mission:m-claim", { used: 70_000, window: 100_000 });

  const turnsBeforeTask2 = turns.length;
  const step2Meta = [
    { instruction: "Check sheet totals", goal: "totals checked", done_when: "the page is ready", kind: "once", way_hint: "agent" },
  ];
  await runner.assign({
    task_id: "t-claim-2",
    run_id: "run-t-claim-2",
    mission_id: "m-claim",
    app_id: excelApp.app_id,
    app: excelApp,
    body: JSON.stringify({
      mission_id: "m-claim",
      mission_name: "Mission m-claim",
      objective: "Update Excel sheet",
      instruction: "check sheet totals",
      steps: step2Meta.map((s) => s.instruction),
      steps_meta: step2Meta,
      mode: "supervisor",
    }),
  } as never);
  await runner.idle();

  const task2Turns = turns.slice(turnsBeforeTask2);
  assert.equal(task2Turns.length, 1);
  assert.equal(task2Turns[0]!.session_id, "mission:m-claim:2");
  assert.equal(hostOpenCount, 1, "task 2 reuses pane-excel-m1 without calling host.open again");
  assert.equal(
    sent.some((s) => s.kind === "task.progress" && String(s.payload["text"] ?? "").startsWith("Waiting:")),
    false,
    "task 2 did not wait on its own app claim",
  );
  assert.equal(mr.claims.paneOwner("pane-excel-m1")?.mission_id, "m-claim");
  assert.equal(mr.claims.appOwner("desktop:excel-app")?.mission_id, "m-claim");
  assert.equal(mr.claims.refusal("pane-excel-m1", "mission:m-claim:2"), undefined);
  assert.match(mr.claims.refusal("pane-excel-m1", "mission:m-other") ?? "", /belongs to mission/i);

  await mr.endMission("m-claim");
  assert.equal(mr.claims.paneOwner("pane-excel-m1"), undefined);
  assert.equal(mr.claims.appOwner("desktop:excel-app"), undefined);
});
