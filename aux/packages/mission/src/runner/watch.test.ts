// A timed watch step on the minion checks the page every every_s seconds for for_min minutes,
// keeps its target while the page still shows it, picks a new one that fits the goal when it is lost and says so, posts ONE short
// line in Agent Chat at every check, takes a small picture at the start, on each target change and at the end, stops at for_min
// (or on the owner's Stop) and never later, and never pauses to ask when the page cannot be read: it keeps checking, and ends without
// a confirmation after 5 minutes with no reading. A watch of "that same X" follows the pick of the earlier pick step, never another one.
// Real mission runner on the real TaskRunner; a fake host, sender, agent, clock and page at the edge (no app, no network, no waiting).
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { BLOCK_OWNER_STOPPED, createMissionRunner } from "./run.ts";
import type { StepPort, StepSkillResult, WatchReading } from "./steps.ts";
import type { MissionAgentPort, MissionTurnRequest } from "./types.ts";

const origin = "http://app.test:4173";

interface Call {
  target: string | undefined;
  t: number;
}

interface Rig {
  sent: Array<{ kind: string; payload: Record<string, unknown> }>;
  turns: MissionTurnRequest[];
  calls: Call[];
  blobs: string[];
  clock: { now: number };
  mr: ReturnType<typeof createMissionRunner>;
  runner: minion.TaskRunner;
  assign(body: Record<string, unknown>): Promise<void>;
}

function rig(o: {
  /** What the page shows for the step's target at this check (t = ms since the watch began). */
  read?: (target: string | undefined, t: number, rig: () => Rig) => WatchReading | Promise<WatchReading>;
  agentText?: (req: MissionTurnRequest) => string;
  pauseWaitMs?: number;
  /** The node's own done-when check says yes (for a once step after the watch). */
  confirm?: boolean;
}): Rig {
  const sent: Rig["sent"] = [];
  const turns: MissionTurnRequest[] = [];
  const calls: Call[] = [];
  const blobs: string[] = [];
  const clock = { now: 1_000_000 };
  const start = clock.now;
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload }) };
  const agent: MissionAgentPort = {
    runTurn: async (req) => {
      turns.push(req);
      return { stop_reason: "end", text: o.agentText ? o.agentText(req) : "Worked on the page." };
    },
  };
  const steps: StepPort = {
    look: async () => ['textbox "Flight: UAL12"'],
    snap: async () => `snap:${clock.now - start}`,
    ...(o.confirm ? { confirm: () => true } : {}),
    ...(o.read
      ? {
          watchRead: async (p) => {
            const t = clock.now - start;
            calls.push({ target: p.target, t });
            return o.read!(p.target, t, () => r);
          },
        }
      : {}),
  };
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: () => true,
    storeBlob: async (t) => (blobs.push(t), "sha256:x"),
    sender,
    steps,
    // a fake clock: sleeping moves time on at once, so a 10 minute watch runs in milliseconds
    watchClock: { now: () => clock.now, sleep: async (ms) => void (clock.now += ms) },
    ...(o.pauseWaitMs !== undefined ? { pauseWaitMs: o.pauseWaitMs } : {}),
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const r: Rig = {
    sent, turns, calls, blobs, clock, mr, runner,
    assign: (body) =>
      runner.assign({
        task_id: "t1",
        run_id: "run-t1",
        mission_id: "mis-1",
        app_id: "app-1",
        app: { app_id: "app-1", source: "web", origin, name: "Map" },
        body: JSON.stringify({ mission_id: "mis-1", app_origin: origin, ...body }),
      } as never),
  };
  return r;
}

const watchStep = {
  step_no: 1,
  instruction: "Follow the aircraft for 10 minutes",
  goal: "Keep following one aircraft leaving Changi",
  done_when: "10 minutes have passed",
  kind: "watch",
  every_s: 30,
  for_min: 10,
  way_hint: "agent",
};

const progress = (r: Rig): string[] => r.sent.filter((s) => s.kind === "task.progress").map((s) => String(s.payload["text"] ?? ""));
const checkLines = (r: Rig): string[] => progress(r).filter((t) => /^Check \d+/.test(t));
const questions = (r: Rig): string[] => progress(r).filter((t) => /Retry/.test(t) && /Skip/.test(t) && /Stop/.test(t));
const resultOf = (r: Rig): { step_results: Array<Record<string, any>>; summary: string } => JSON.parse(r.blobs.at(-1)!);
const until = async (f: () => boolean, what: string): Promise<void> => {
  for (let i = 0; i < 400; i++) {
    if (f()) return;
    await new Promise((res) => setTimeout(res, 5));
  }
  assert.fail(`timed out waiting for ${what}`);
};

/** UAL12 is on the page for the first 5 minutes; then it is gone and the page's pick that fits the goal is SQ21. */
const flights = (target: string | undefined, t: number): WatchReading => {
  if (t < 300_000) return { readable: true, target: "UAL12", detail: `altitude ${3000 + t / 100} ft` };
  return { readable: true, target: target === "UAL12" || target === undefined ? "SQ21" : target, detail: "altitude 5200 ft, climbing" };
};

test("a 10-minute watch posts a line every 30 s, keeps its target, switches and says so when lost, and stops at 10 minutes", async () => {
  const r = rig({ read: flights });
  await r.assign({ instruction: "do the steps", steps_meta: [watchStep] });
  await r.runner.idle();
  const lines = checkLines(r);
  assert.equal(lines.length, 21, "one line at every check: at 0:00, 0:30 ... 10:00");
  assert.deepEqual(r.calls.map((c) => c.t), Array.from({ length: 21 }, (_, i) => i * 30_000), "a check every 30 s on the clock");
  assert.equal(r.clock.now - 1_000_000, 600_000, "the watch ends at 10 minutes, never later");
  // the same target is handed back to the page at each check while it is there
  assert.equal(r.calls[0]!.target, undefined, "the first check takes what the page shows");
  for (const c of r.calls.slice(1, 11)) assert.equal(c.target, "UAL12");
  for (const c of r.calls.slice(11)) assert.equal(c.target, "SQ21", "the new target is kept after the switch");
  // every line names the time and the target; a change says what changed
  assert.match(lines[0]!, /0:00 of 10:00/);
  assert.match(lines[0]!, /following UAL12/);
  assert.match(lines[1]!, /0:30 of 10:00/);
  assert.match(lines[1]!, /UAL12/);
  assert.match(lines[1]!, /altitude 3300 ft/);
  assert.match(lines[1]!, /was altitude 3000 ft/, "what changed since the last check");
  assert.match(lines[10]!, /5:00 of 10:00/);
  assert.match(lines[10]!, /lost UAL12/);
  assert.match(lines[10]!, /now following SQ21/);
  assert.match(lines[11]!, /SQ21/);
  assert.doesNotMatch(lines[11]!, /lost/);
  assert.match(lines[20]!, /10:00 of 10:00/);
  for (const l of lines) assert.ok(l.length <= 200, "a short line");
  // the chat shows the lines: none of them looks like a step trace the chat would hide
  for (const l of lines) assert.doesNotMatch(l, /^step \d+:/i);
  assert.ok(r.sent.some((s) => s.kind === "task.result"));
  // kept for the report: every line, and a picture at the start, at the change and at the end
  const w = resultOf(r).step_results[0]!["watch"];
  assert.equal(w.checks, 21);
  assert.equal(w.lines.length, 21);
  assert.deepEqual(w.pictures, [
    { at_s: 0, why: "start", ref: "snap:0" },
    { at_s: 300, why: "change", ref: "snap:300000" },
    { at_s: 600, why: "end", ref: "snap:600000" },
  ]);
  assert.equal(w.ended, "time");
  assert.equal(w.target, "SQ21");
  assert.equal(resultOf(r).step_results[0]!["confirmed"], true);
  assert.equal(r.turns.length, 0, "no agent turn: the page reading is the port's");
});

test("the owner's Stop ends the watch at once, and no check runs later", async () => {
  const r = rig({
    read: async (target, t, rg) => {
      if (t === 120_000) await rg().mr.steer({ task_id: "t1", text: "Stop", by: "owner" });
      return flights(target, t);
    },
  });
  await r.assign({ instruction: "do the steps", steps_meta: [watchStep] });
  await r.runner.idle();
  assert.equal(r.calls.at(-1)!.t, 120_000, "the last check was the one running when Stop came");
  assert.equal(r.clock.now - 1_000_000, 120_000, "no more waiting after Stop");
  const blocked = r.sent.find((s) => s.kind === "task.blocked");
  assert.equal(blocked?.payload["block_reason"], BLOCK_OWNER_STOPPED);
  assert.match(String(blocked?.payload["detail"]), /watch/i);
});

test("a page that cannot be read twice in a row does not pause or ask; the watch goes on to 10 minutes", async () => {
  const r = rig({
    read: (target, t) => (t === 60_000 || t === 90_000 ? { readable: false, detail: "the page shows nothing I can read" } : flights(target, t)),
    pauseWaitMs: 20,
  });
  await r.assign({ instruction: "do the steps", steps_meta: [watchStep] });
  await r.runner.idle();
  assert.equal(questions(r).length, 0);
  assert.equal(checkLines(r).length, 21);
  assert.equal(r.clock.now - 1_000_000, 600_000, "it still ends at 10 minutes");
  assert.ok(!r.sent.some((s) => s.kind === "task.blocked"));
  assert.ok(r.sent.some((s) => s.kind === "task.result"));
  assert.equal(resultOf(r).step_results[0]!["watch"].ended, "time");
});

test("one unreadable check is only noted: the next readable one goes on, no question", async () => {
  const r = rig({ read: (target, t) => (t === 60_000 ? { readable: false, detail: "the page is loading" } : flights(target, t)) });
  await r.assign({ instruction: "do the steps", steps_meta: [watchStep] });
  await r.runner.idle();
  assert.equal(questions(r).length, 0);
  assert.equal(checkLines(r).length, 21);
  assert.ok(r.sent.some((s) => s.kind === "task.result"));
});

test("a watch that cannot be read for 5 minutes ends and the steps after it still run", async () => {
  const r = rig({
    read: (target, t) => (t >= 60_000 ? { readable: false, detail: "nothing" } : flights(target, t)),
    agentText: () => "UAL12 climbed for the first minute, then the page showed nothing. Step done: yes",
    pauseWaitMs: 20,
    confirm: true,
  });
  const report = { step_no: 2, instruction: "Report what the aircraft did", goal: "Report", done_when: "UAL12", kind: "once", way_hint: "agent" };
  await r.assign({ instruction: "do the steps", steps_meta: [watchStep, report] });
  await r.runner.idle();
  assert.equal(questions(r).length, 0);
  assert.ok(!r.sent.some((s) => s.kind === "task.blocked"));
  assert.ok(r.turns.some((t) => /Report what the aircraft did/.test(t.text)), "the report step still runs");
  const watched = resultOf(r).step_results[0]!;
  assert.equal(watched["watch"].ended, "unread");
  assert.equal(watched["confirmed"], false);
});

test("a watch with no page reading of its own asks the agent at each check and follows its JSON answer", async () => {
  const r = rig({
    agentText: (req) => {
      const at = r.clock.now - 1_000_000;
      assert.match(req.text, /Follow the aircraft/);
      return `Looked. ${JSON.stringify({ readable: true, target: "UAL12", detail: `altitude ${at} ft` })}`;
    },
  });
  const short = { ...watchStep, for_min: 1 };
  await r.assign({ instruction: "do the steps", steps_meta: [short] });
  await r.runner.idle();
  assert.equal(r.turns.length, 2, "a check at 0:00, then the last one starts 45 s before the end (0:15) so its read can finish");
  assert.match(r.turns[1]!.text, /UAL12/, "the agent is told the target to keep");
  assert.equal(checkLines(r).length, 2);
  assert.equal(r.clock.now - 1_000_000, 60_000);
});

test("rework: the last check by the agent gets a fixed 45 s to read, starts that long before the end and ends by it, never later", async () => {
  const started: Array<{ t: number; wall_s: number | undefined }> = [];
  const r = rig({
    agentText: (req) => {
      const t = r.clock.now - 1_000_000;
      started.push({ t, wall_s: req.wall_s });
      r.clock.now += 12_000; // a real agent read (model call + pane read) takes seconds
      return JSON.stringify({ readable: true, target: "UAL12", detail: `altitude ${t} ft` });
    },
  });
  await r.assign({ instruction: "do the steps", steps_meta: [{ ...watchStep, for_min: 2 }] });
  await r.runner.idle();
  assert.deepEqual(started.map((s) => s.t), [0, 30_000, 60_000, 75_000], "checks every 30 s while they leave 45 s at the end; the last starts at 1:15 of 2:00");
  const last = started.at(-1)!;
  assert.equal(last.wall_s, 45, "the last read has a fixed 45 s");
  assert.ok(last.t + 45_000 <= 120_000, "its time limit ends by the end time");
  for (const s of started.slice(0, -1)) assert.ok(s.t + (s.wall_s ?? 0) * 1000 <= 75_000, "an earlier read cannot run into the last check's time");
  const lines = checkLines(r);
  assert.equal(lines.length, 4);
  assert.ok(!/could not read/i.test(lines.at(-1)!), "the last line reports the target, not a failed read");
  assert.equal(r.clock.now - 1_000_000, 120_000, "the watch still ends exactly at 2:00");
});

test("R112e review: owner Stop during a running agent-read watch check cancels the turn and ends the watch within 5 s", async () => {
  const cancelled: Array<{ agent: string; session_id: string }> = [];
  let releaseTurn: ((out: { stop_reason: string; text?: string }) => void) | undefined;
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const sender = { send: async (kind: string, payload: Record<string, unknown>) => { sent.push({ kind, payload }); } };
  const clock = { now: 1_000_000 };
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] },
    agent: {
      runTurn: () => new Promise((res) => { releaseTurn = res; }),
    },
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender,
    steps: { look: async () => [], snap: async () => "snap:0" },
    watchClock: { now: () => clock.now, sleep: async (ms) => void (clock.now += ms) },
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({
      listAgents: async () => [{ agent: "m1" }],
      runTurn: async () => ({ stop_reason: "end", text: "plain" }),
      cancelTurn: async (agent, session_id) => {
        cancelled.push({ agent, session_id });
        releaseTurn?.({ stop_reason: "cancelled" });
      },
    }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const t0 = Date.now();
  await runner.assign({
    task_id: "t1",
    run_id: "run-t1",
    mission_id: "mis-1",
    app_id: "app-1",
    app: { app_id: "app-1", source: "web", origin, name: "Map" },
    body: JSON.stringify({ mission_id: "mis-1", app_origin: origin, instruction: "watch", steps_meta: [{ ...watchStep, for_min: 5 }] }),
  } as never);
  await until(() => Boolean(releaseTurn), "the agent-read watch check turn starts");
  await mr.steer({ task_id: "t1", text: "stop", by: "owner" });
  await runner.idle();
  assert.ok(Date.now() - t0 < 5_000, "watch ends within 5 s");
  assert.equal(cancelled.length, 1, "cancelTurn was called for the running check turn");
  assert.equal(cancelled[0]!.agent, "m1");
  const blocked = sent.find((s) => s.kind === "task.blocked");
  assert.ok(blocked, "task.blocked was sent");
  assert.equal(blocked!.payload["block_reason"], BLOCK_OWNER_STOPPED);
});

test("R112f: a watch step records target spans with from/to times and what changed in step_results", async () => {
  const r = rig({ read: flights });
  await r.assign({ instruction: "do the steps", steps_meta: [watchStep] });
  await r.runner.idle();
  const w = resultOf(r).step_results[0]!["watch"] as { targets: Array<{ target: string; from_s: number; to_s: number; summary: string }> };
  assert.ok(Array.isArray(w.targets) && w.targets.length === 2, "two target spans recorded");
  assert.equal(w.targets[0]!.target, "UAL12");
  assert.equal(w.targets[0]!.from_s, 0);
  assert.equal(w.targets[0]!.to_s, 270);
  assert.match(w.targets[0]!.summary, /3000 ft.*5700 ft/);
  assert.equal(w.targets[1]!.target, "SQ21");
  assert.equal(w.targets[1]!.from_s, 300);
  assert.equal(w.targets[1]!.to_s, 600);
  assert.match(w.targets[1]!.summary, /5200 ft/);
});

// ---- a watch of the aircraft an earlier step picked (t_f2031db7: SIA203 picked at Changi, then an empty track) --------------------

const sia = { callsign: "SIA203", icao24: "76b453" };
const pickStep = {
  step_no: 1,
  instruction: "Pick any aircraft that is leaving Changi and select it so its details show, then post its flight number, airline and destination in the chat",
  goal: "Pick any aircraft that is leaving Changi and select it so its details show, then post its flight number, airline and destination in the chat",
  done_when: "one aircraft is selected and its details show",
  kind: "once",
  way_hint: { skill: "command:Aircraft in area", inputs: { "area.lat": "1.3644", "area.lon": "103.9915", "area.radius_km": "30" } },
};
const followStep = {
  step_no: 2,
  instruction: "Follow that same aircraft for ten minutes, reading its position and track every 30 seconds and posting a short chat line each time",
  goal: "Follow that same aircraft for ten minutes, reading its position and track every 30 seconds and posting a short chat line each time",
  done_when: "ten minutes have passed",
  kind: "watch",
  every_s: 30,
  for_min: 10,
  way_hint: { skill: "command:Get aircraft track", inputs: { icao24: "@icao24" } },
};
const emptyTrack: WatchReading = {
  readable: false,
  detail: 'No recent track is available for 76b453. {"view":null,"icao24":"76b453","total":0,"returned":0,"thinned":false,"points":[]}',
};
const pickedSia = { status: "done", message: "picked SIA203", confirmed: "picked SIA203", picked: "SIA203", pickIds: { ...sia } } as StepSkillResult;
const watchTurns = (turns: MissionTurnRequest[]): MissionTurnRequest[] => turns.filter((t) => /You are watching:/.test(t.text));

function pickRig(o: {
  agentText: (req: MissionTurnRequest, t: number) => string;
  direct?: StepSkillResult;
  watch?: WatchReading;
  confirm?: (turns: readonly MissionTurnRequest[]) => boolean;
}) {
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const turns: MissionTurnRequest[] = [];
  const blobs: string[] = [];
  const watchCalls: Array<{ target: string | undefined; pick: unknown }> = [];
  const clock = { now: 1_000_000 };
  const start = clock.now;
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload }) };
  const agent: MissionAgentPort = {
    runTurn: async (req) => {
      turns.push(req);
      return { stop_reason: "end", text: o.agentText(req, clock.now - start) };
    },
  };
  const steps: StepPort = {
    look: async () => ['panel "Aircraft details"'],
    snap: async () => `snap:${clock.now - start}`,
    direct: async () => o.direct ?? pickedSia,
    watchCommand: async (p) => {
      watchCalls.push({ target: p.target, pick: (p as { pick?: unknown }).pick });
      return o.watch ?? emptyTrack;
    },
    ...(o.confirm ? { confirm: () => o.confirm!(turns) } : {}),
  };
  const mr = createMissionRunner({
    stepPauseMs: 0,
    host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: () => true,
    storeBlob: async (t) => (blobs.push(t), "sha256:x"),
    sender,
    steps,
    watchClock: { now: () => clock.now, sleep: async (ms) => void (clock.now += ms) },
    pauseWaitMs: 20,
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const progress = (): string[] => sent.filter((s) => s.kind === "task.progress").map((s) => String(s.payload["text"] ?? ""));
  return {
    sent, turns, watchCalls, clock, progress,
    elapsed: (): number => clock.now - start,
    checks: (): string[] => progress().filter((t) => /^Check \d+/.test(t)),
    watchResult: (): Record<string, any> | undefined => {
      const last = blobs.at(-1);
      if (!last) return undefined;
      return (JSON.parse(last) as { step_results: Array<Record<string, any>> }).step_results.find((x) => x["watch"]);
    },
    run: async (steps_meta: unknown[], mode?: "supervisor"): Promise<void> => {
      await runner.assign({
        task_id: "t1",
        run_id: "run-t1",
        mission_id: "mis-1",
        app_id: "app-1",
        app: { app_id: "app-1", source: "web", origin, name: "Map" },
        body: JSON.stringify({ mission_id: "mis-1", app_origin: origin, instruction: "do the steps", steps_meta, ...(mode ? { mode, plan_approved: true } : {}) }),
      } as never);
      await runner.idle();
    },
  };
}

const readsSia = (_req: MissionTurnRequest, t: number): string => JSON.stringify({ readable: true, target: "SIA203", detail: `altitude ${30 + t / 1000} m` });

test("a watch that follows an earlier pick reads THAT pick's icao24 and names it", async () => {
  const r = pickRig({ agentText: readsSia });
  await r.run([pickStep, followStep]);
  assert.deepEqual(r.watchCalls[0], { target: "SIA203", pick: { name: "SIA203", ids: sia } });
  const first = watchTurns(r.turns)[0];
  assert.ok(first, "after the empty track the page is read");
  assert.ok(first.text.includes("The target you follow: SIA203, icao24 76b453"), first.text);
});

test("an empty track answer: the watch reads the app page at once, keeps checking and does not end the mission at check 2 (Supervisor)", async () => {
  const r = pickRig({ agentText: readsSia });
  await r.run([pickStep, followStep], "supervisor");
  const said = r.progress();
  assert.ok(!r.sent.some((s) => s.kind === "task.blocked"), `blocked: ${said.join(" | ")}`);
  assert.ok(r.sent.some((s) => s.kind === "task.result"));
  assert.ok(r.checks().length >= 18, `got ${r.checks().length} check lines`);
  assert.ok(!said.some((t) => /could not read/.test(t)), said.join(" | "));
  assert.ok(!said.some((t) => /needs a decision|Reply Retry/.test(t)), said.join(" | "));
  assert.equal(r.watchCalls.length, 1);
});

test("a machine that has no track command hands over to the page too (09:51 Changi run)", async () => {
  const r = pickRig({ agentText: readsSia, watch: { readable: false, detail: 'this machine has no command "Get aircraft track" for this app' } });
  await r.run([pickStep, followStep], "supervisor");
  const said = r.progress();
  assert.ok(!r.sent.some((s) => s.kind === "task.blocked"), `blocked: ${said.join(" | ")}`);
  assert.ok(r.sent.some((s) => s.kind === "task.result"), said.join(" | "));
  assert.equal(r.watchCalls.length, 1);
  assert.ok(!said.some((t) => /Reply Retry/.test(t)), said.join(" | "));
});

for (const mode of ["supervisor", undefined] as const) {
  test(`a watch with no reading for 5 minutes ends with a plain line and confirmed false, not blocked (${mode ?? "default mode"})`, async () => {
    const r = pickRig({ agentText: () => JSON.stringify({ readable: false, detail: "the panel is empty" }) });
    await r.run([pickStep, followStep], mode);
    const said = r.progress();
    assert.ok(!r.sent.some((s) => s.kind === "task.blocked"), `blocked: ${said.join(" | ")}`);
    assert.ok(!said.some((t) => /Reply Retry/.test(t)), said.join(" | "));
    assert.ok(r.elapsed() >= 300_000 && r.elapsed() < 330_000, `the clock advanced ${r.elapsed()} ms`);
    assert.ok(said.some((t) => /^Watch ended after \d+ checks: could not read SIA203 for 5 minutes/.test(t)), said.join(" | "));
    const res = r.watchResult();
    assert.ok(res, "the watch step has a result");
    assert.equal(res["confirmed"], false);
    assert.equal(res["watch"].ended, "unread");
  });
}

test("another aircraft on the page is never followed in place of the pick", async () => {
  const r = pickRig({ agentText: () => JSON.stringify({ readable: true, target: "TGW684", detail: "climbing" }) });
  await r.run([pickStep, followStep]);
  const said = r.progress();
  assert.ok(!said.some((t) => /following TGW684/.test(t)), said.join(" | "));
  assert.ok(r.checks().some((t) => /not SIA203/.test(t)), said.join(" | "));
  const res = r.watchResult();
  assert.ok(res, "the watch step has a result");
  assert.equal(res["confirmed"], false);
});

test("when the agent ended up picking another aircraft than the app command did, the watch carries the agent's pick", async () => {
  const stepTurn = (t: MissionTurnRequest): boolean => !/You are watching:/.test(t.text);
  const r = pickRig({
    direct: { status: "done", message: "x", picked: "SIA203", pickIds: { ...sia } } as StepSkillResult,
    agentText: (req) => (/You are watching:/.test(req.text) ? JSON.stringify({ readable: true, target: "TGW684", detail: "altitude 900 m" }) : "I selected TGW684. Step done: yes"),
    watch: { readable: true, target: "TGW684", detail: "altitude 900 m" },
    confirm: (turns) => turns.some(stepTurn),
  });
  await r.run([pickStep, { ...followStep, for_min: 1 }]);
  assert.ok(r.turns.some(stepTurn), "the agent worked the pick step");
  assert.ok(r.watchCalls.length > 0, `the watch ran: ${r.progress().join(" | ")}`);
  assert.deepEqual(r.watchCalls[0]!.pick, { name: "TGW684", ids: {} });
});

test("no aircraft leaving: the step says so plainly and no agent takes over", async () => {
  const none = "no aircraft is leaving Changi right now";
  const r = pickRig({
    direct: { status: "failed", message: none, none } as StepSkillResult,
    agentText: () => "I looked at the map. Step done: no",
  });
  await r.run([pickStep], "supervisor");
  assert.equal(r.turns.length, 0, "no agent turn");
  assert.ok(r.progress().some((t) => t.includes(none)), r.progress().join(" | "));
  const blocked = r.sent.find((s) => s.kind === "task.blocked");
  assert.ok(blocked, "the task ends blocked");
  assert.ok(String(blocked.payload["detail"]).includes(none), String(blocked.payload["detail"]));
});
