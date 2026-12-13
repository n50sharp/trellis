// Design research/v1.1-memory-skills/07-r205-one-agent-per-minion.md section 2.2: the owner's help mid-mission must reach
// the agent that has the plan. The owner's words typed in mission M's chat go through MissionRunner.steer({task_id, text, by}):
// coded answers first (Stop, approve / deny words, Skip, Change, Retry), then into the running turn of the mission's session, else a
// TALK TURN of that session whose answer is a line in the mission's chat. Rig from steps.test.ts rig() and r205a_one_session.test.ts:
// real mission runner on the real A8 TaskRunner; a fake host, sender, agent and step port at the edge.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { BLOCK_OWNER_STOPPED, createMissionRunner } from "./run.ts";
import { OWNER_ANSWERS } from "./steps.ts";
import { runApprovals, type RunApproval } from "../trust/run_approvals.ts";
import type { MissionAgentPort, MissionTurnOutcome, MissionTurnRequest, TurnIO } from "./types.ts";

const origin = "http://127.0.0.1:42005";
const TALK = "The owner is talking to you in this mission's chat";
const STEPS = ["Show the arrivals board", "Show the departures board", "Show the cargo list", "Show the runway chart"];
const READY = ['page "App"', 'text "ready"'];

type Sent = { kind: string; payload: Record<string, unknown> };
type Steered = { agent: string; session_id: string; text: string; by: string };

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function until(f: () => boolean, what: string, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await sleep(5);
  }
}

async function bounded<T>(p: Promise<T>, what: string, ms = 3000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_r, reject) => (timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

/** A turn held open until the test opens it. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((r) => (open = r));
  return { wait, open };
}

const isTalk = (t: MissionTurnRequest): boolean => t.text.includes(TALK);
const isStep = (t: MissionTurnRequest, n: number): boolean => !isTalk(t) && t.text.includes(`Do ONLY this step now: ${STEPS[n - 1]}`);

interface RigOptions {
  /** A step turn; resolving ends it. */
  onStep?: (req: MissionTurnRequest) => Promise<void>;
  /** A talk turn; answers the agent's reply text. */
  onTalk?: (req: MissionTurnRequest, io: TurnIO) => Promise<string>;
  pauseMs?: number;
  look?: () => string[];
  said?: () => string;
}

function rig(t: TestContext, o: RigOptions = {}) {
  const sent: Sent[] = [];
  const turns: MissionTurnRequest[] = [];
  const steered: Steered[] = [];
  const cancelled: string[] = [];
  const assigned: string[] = [];
  const held = new Map<string, () => void>(); // session_id -> ends its turn as cancelled
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }) };
  const agent: MissionAgentPort = {
    runTurn: async (req, io): Promise<MissionTurnOutcome> => {
      turns.push(req);
      const cut = new Promise<MissionTurnOutcome>((resolve) => held.set(req.session_id, () => resolve({ stop_reason: "cancelled" })));
      const work = (async (): Promise<MissionTurnOutcome> => {
        if (isTalk(req)) return { stop_reason: "end", text: (await o.onTalk?.(req, io)) ?? "I am on it." };
        await o.onStep?.(req);
        return { stop_reason: "end", text: o.said?.() ?? "Done. Step done: yes" };
      })();
      return Promise.race([work, cut]);
    },
  };
  const mr = createMissionRunner({
    stepPauseMs: o.pauseMs ?? 0,
    pauseWaitMs: 10_000,
    host: { open: async (p) => ({ pane_id: `pane-${p.mission_id}` }), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender,
    steps: { look: async () => o.look?.() ?? READY },
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({
      listAgents: async () => [{ agent: "a1" }],
      runTurn: async () => ({ stop_reason: "end", text: "plain" }),
      cancelTurn: async (_agent: string, session_id: string) => {
        cancelled.push(session_id);
        held.get(session_id)?.();
      },
      steerTurn: async (agentName: string, session_id: string, text: string, by: string) => void steered.push({ agent: agentName, session_id, text, by }),
    }),
    defaultAgent: "a1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const meta = STEPS.map((instruction, i) => ({ step_no: i + 1, instruction, goal: instruction, done_when: "the page is ready", kind: "once", way_hint: "agent" }));
  const assign = async (task_id: string, mission_id: string, mode?: string): Promise<void> => {
    assigned.push(task_id);
    await runner.assign({
      task_id,
      run_id: `run-${task_id}`,
      mission_id,
      app_id: "app-1",
      app: { app_id: "app-1", source: "web", origin, name: "Flight map" },
      body: JSON.stringify({ mission_id, mission_name: `Mission ${mission_id}`, objective: "Look at the airport", app_origin: origin, instruction: "do the steps", steps: STEPS, steps_meta: meta, ...(mode ? { mode } : {}) }),
    } as never);
  };
  t.after(async () => {
    for (const id of assigned) {
      mr.stopTask(id);
      runApprovals.cancelTask(id);
    }
    for (const end of held.values()) end();
    await bounded(runner.idle(), "the runs to end", 1500).catch(() => undefined);
  });
  const progress = (): string[] => sent.filter((s) => s.kind === "task.progress").map((s) => String(s.payload["text"] ?? ""));
  const lineWith = (part: string): Sent | undefined => sent.find((s) => s.kind === "task.progress" && String(s.payload["text"] ?? "").includes(part));
  const say = (task_id: string, text: string, by = "cheng") => bounded(mr.steer({ task_id, text, by }), `steer(${text}) to return at once`, 1000);
  /** The Apprentice ask of step n, once it waits. */
  const card = async (mission_id: string, n: number): Promise<RunApproval> => {
    const find = () => runApprovals.pending(mission_id).find((a) => a.step === n);
    await until(() => find() !== undefined, `the ask of step ${n} of ${mission_id}`);
    return find()!;
  };
  return {
    mr,
    runner,
    sent,
    turns,
    steered,
    cancelled,
    assign,
    progress,
    lineWith,
    say,
    card,
    talks: () => turns.filter(isTalk),
    stepTurns: () => turns.filter((x) => !isTalk(x)),
    result: (task_id: string) => sent.find((s) => s.kind === "task.result" && s.payload["task_id"] === task_id),
    ended: () => sent.filter((s) => s.kind === "task.result" || s.kind === "task.blocked"),
    done: () => bounded(runner.idle(), "the run to end"),
  };
}

test("R205-B: a. help typed during step 2 of a 4-step mission reaches step 2's turn, and steps 3 and 4 still run", async (t) => {
  const g = gate();
  const r = rig(t, { onStep: async (req) => void (isStep(req, 2) && (await g.wait)) });
  await r.assign("t-a", "m-r205b-a", "supervisor");
  await until(() => r.turns.some((x) => isStep(x, 2)), "step 2's turn");
  assert.equal(await r.say("t-a", "use the search box at the top"), "steered");
  assert.equal(r.steered.length, 1);
  assert.equal(r.steered[0]!.session_id, "mission:m-r205b-a");
  assert.match(r.steered[0]!.text, /use the search box at the top/);
  g.open();
  await r.done();
  assert.equal(r.turns.length, 4, "the four step turns, no extra agent turn");
  assert.ok(isStep(r.turns[2]!, 3) && isStep(r.turns[3]!, 4));
  assert.ok(r.result("t-a"), r.progress().join("\n"));
});

test("R205-B: b. words typed while step 3's Apprentice ask waits get an answer that names step 4; the ask still waits", async (t) => {
  const r = rig(t, {
    // the fake agent knows only what its turn text lists
    onTalk: async (req) => {
      const line = req.text.split("\n").find((l) => l.includes(STEPS[3]!) && /(^|\D)4(\D|$)/.test(l));
      return line ? `Step 4 comes next: ${STEPS[3]}.` : "Step unknown: my turn did not list step 4.";
    },
  });
  const m = "m-r205b-b";
  await r.assign("t-b", m, "advisor");
  for (const n of [1, 2]) runApprovals.decide((await r.card(m, n)).id, "approve", "cheng");
  const third = await r.card(m, 3);
  assert.equal(await r.say("t-b", "what comes after this one?"), "steered");
  await until(() => r.lineWith("comes next") !== undefined || r.lineWith("Step unknown") !== undefined, "the agent's answer in the mission chat");
  assert.equal(r.talks().length, 1);
  const talk = r.talks()[0]!;
  assert.equal(talk.session_id, `mission:${m}`);
  assert.equal(talk.mission_id, m);
  assert.equal(talk.pane_id, `pane-${m}`);
  assert.ok(talk.text.split("\n").includes("The owner (cheng) said: what comes after this one?"), talk.text);
  assert.ok(talk.text.includes(STEPS[2]!) && talk.text.includes(STEPS[3]!), `the steps still to do are listed:\n${talk.text}`);
  const line = r.lineWith("comes next")!;
  assert.ok(line, r.progress().join("\n"));
  assert.equal(line.payload["task_id"], "t-b");
  assert.equal(line.payload["mission_id"], m);
  const text = String(line.payload["text"]);
  assert.ok(text.startsWith(`Answer: Step 4 comes next: ${STEPS[3]}.`), text);
  assert.ok(text.endsWith("Step 3 of 4 still waits for your approval: Approve, Change, Skip or Stop."), text);
  await sleep(40);
  assert.equal(runApprovals.get(third.id)?.state, "pending", "the ask still waits");
  assert.equal(r.stepTurns().length, 2, "step 3 has not run");
  runApprovals.decide(third.id, "approve", "cheng");
  runApprovals.decide((await r.card(m, 4)).id, "approve", "cheng");
  await r.done();
  assert.equal(r.stepTurns().length, 4);
  assert.ok(isStep(r.stepTurns()[2]!, 3) && isStep(r.stepTurns()[3]!, 4));
  assert.ok(r.result("t-b"), r.progress().join("\n"));
});

// R210 (Cheng 12 Dec): what the owner types in a chat asks no card, but the mode still governs a mission: an Apprentice step asks
test("R210: a mission step in Apprentice mode still waits for the owner's approval before it runs", async (t) => {
  const r = rig(t);
  const m = "m-r210";
  await r.assign("t-r210", m, "advisor");
  const first = await r.card(m, 1);
  await sleep(40);
  assert.equal(runApprovals.get(first.id)?.state, "pending", "step 1 waits for the owner");
  assert.equal(r.stepTurns().length, 0, "step 1 has not run");
  runApprovals.decide(first.id, "approve", "cheng");
  for (const n of [2, 3, 4]) runApprovals.decide((await r.card(m, n)).id, "approve", "cheng");
  await r.done();
  assert.equal(r.stepTurns().length, 4);
});

test("R205-B: c. 'approved' typed while a step ask waits answers the card with no agent turn", async (t) => {
  const r = rig(t);
  const m = "m-r205b-c";
  await r.assign("t-c", m, "advisor");
  for (const n of [1, 2, 3, 4]) {
    const a = await r.card(m, n);
    assert.equal(await r.say("t-c", "approved"), "steered");
    await until(() => runApprovals.get(a.id)?.state !== "pending", `'approved' to answer the ask of step ${n}`, 1000);
    assert.equal(runApprovals.get(a.id)?.state, "approved");
  }
  await r.done();
  assert.equal(r.talks().length, 0);
  assert.equal(r.turns.length, 4, "only the step turns");
  assert.deepEqual(r.steered, []);
  assert.ok(r.result("t-c"), r.progress().join("\n"));
});

test("R205-B: d. words for mission m2 never reach mission m1", async (t) => {
  const g = gate();
  const r = rig(t, { onTalk: async () => "Only a few minutes.", onStep: async () => g.wait });
  const m1 = "m-r205b-d1";
  const m2 = "m-r205b-d2";
  await r.assign("t-d1", m1, "advisor");
  await r.assign("t-d2", m2, "advisor");
  const a1 = await r.card(m1, 1);
  const a2 = await r.card(m2, 1);
  await r.say("t-d2", "how long will this take?");
  await until(() => r.lineWith("Only a few minutes.") !== undefined, "the answer in m2's chat");
  assert.deepEqual(r.talks().map((x) => x.session_id), [`mission:${m2}`]);
  assert.equal(r.lineWith("Only a few minutes.")!.payload["mission_id"], m2);
  assert.equal(r.sent.filter((s) => s.payload["task_id"] === "t-d1" && String(s.payload["text"] ?? "").includes("Only a few minutes.")).length, 0);
  await r.say("t-d2", "approved");
  await until(() => runApprovals.get(a2.id)?.state === "approved", "m2's card to be approved", 1000);
  assert.equal(runApprovals.get(a1.id)?.state, "pending", "m1's card is not answered by words typed for m2");
  await until(() => r.turns.some((x) => isStep(x, 1) && x.mission_id === m2), "m2's step 1 turn");
  await r.say("t-d2", "try the top menu");
  assert.deepEqual(r.steered.map((s) => s.session_id), [`mission:${m2}`]);
  assert.equal(r.turns.filter((x) => x.mission_id === m1 || x.session_id === `mission:${m1}`).length, 0, "nothing reached m1");
  assert.equal(runApprovals.get(a1.id)?.state, "pending");
});

test("R205-B: e. the runner waits for a talk turn before the next step starts", async (t) => {
  const PAUSE = 150;
  const g = gate();
  let talkEnd = 0;
  let step2At = 0;
  const r = rig(t, {
    pauseMs: PAUSE,
    onTalk: async () => {
      await g.wait;
      talkEnd = Date.now();
      return "I will look.";
    },
    onStep: async (req) => void (isStep(req, 2) && (step2At = Date.now())),
  });
  await r.assign("t-e", "m-r205b-e", "supervisor");
  await until(() => r.progress().some((l) => l.startsWith("Step 1 of 4 confirmed")), "step 1 to be confirmed");
  assert.equal(await r.say("t-e", "check the gate numbers too"), "steered");
  await until(() => r.talks().length === 1, "the talk turn between the steps", 1000);
  await sleep(PAUSE * 2);
  assert.equal(r.stepTurns().length, 1, "step 2 has not run while the talk turn runs");
  assert.ok(!r.progress().some((l) => l.startsWith("Step 2 of 4")), r.progress().join("\n"));
  g.open();
  await r.done();
  assert.equal(r.stepTurns().length, 4);
  assert.ok(step2At - talkEnd >= PAUSE - 10, `the pause between steps comes after the talk turn (gap ${step2At - talkEnd} ms)`);
  assert.ok(r.result("t-e"), r.progress().join("\n"));
});

test("R205-B: f. words while a step is paused on Retry / Skip / Stop get an agent answer and the question still waits; 'retry' still works", async (t) => {
  let ready = false;
  const r = rig(t, {
    look: () => (ready ? READY : ['page "App"', 'text "loading"']),
    said: () => (ready ? "Done. Step done: yes" : "It did not open. Step done: no"),
    onTalk: async () => "I see a spinner.",
  });
  await r.assign("t-f", "m-r205b-f");
  await until(() => r.progress().some((l) => l.startsWith("I stopped at step 1 of 4")), "the paused question");
  assert.equal(r.turns.length, 2, "the first try and the one extra try");
  assert.equal(await r.say("t-f", "what do you see on the screen?"), "steered");
  await until(() => r.lineWith("I see a spinner.") !== undefined, "the agent's answer", 1000);
  const text = String(r.lineWith("I see a spinner.")!.payload["text"]);
  assert.ok(text.endsWith(OWNER_ANSWERS), `the line stays a waiting question: ${text}`);
  assert.ok(!r.progress().some((l) => l.includes("I did not understand that")), r.progress().join("\n"));
  await sleep(40);
  assert.equal(r.ended().length, 0, "the question still waits");
  assert.equal(r.stepTurns().length, 2);
  ready = true;
  await r.say("t-f", "retry");
  await r.done();
  assert.equal(r.talks().length, 1, "'retry' is answered in code, with no talk turn");
  assert.ok(r.result("t-f"), r.progress().join("\n"));
});

test("R205-B: g. 'skip' and 'change to ...' answer an Apprentice step ask with no agent turn", async (t) => {
  const r = rig(t);
  const m = "m-r205b-g";
  await r.assign("t-g", m, "advisor");
  const answer = async (n: number, words: string, state: string): Promise<RunApproval> => {
    const a = await r.card(m, n);
    assert.equal(await r.say("t-g", words), "steered");
    await until(() => runApprovals.get(a.id)?.state !== "pending", `'${words}' to answer the ask of step ${n}`, 1000);
    assert.equal(runApprovals.get(a.id)?.state, state, words);
    return runApprovals.get(a.id)!;
  };
  await answer(1, "skip", "skipped");
  await answer(2, "skip this step", "skipped");
  assert.equal((await answer(3, "change to Show the freight list", "changed")).edited_text, "Show the freight list");
  assert.equal((await answer(4, "change step 4 to Show the tower view", "changed")).edited_text, "Show the tower view");
  await r.done();
  assert.equal(r.talks().length, 0);
  assert.deepEqual(r.steered, []);
  assert.equal(r.turns.length, 2, "only the two changed steps ran");
  assert.match(r.turns[0]!.text, /Do ONLY this step now: Show the freight list/);
  assert.match(r.turns[1]!.text, /Do ONLY this step now: Show the tower view/);
});

test("R205-B: h. words to an ended run get an answer", async (t) => {
  const r = rig(t, { onTalk: async () => "All four are done." });
  const m = "m-r205b-h";
  await r.assign("t-h", m, "supervisor");
  await r.done();
  assert.ok(r.result("t-h"));
  assert.equal(await r.say("t-h", "how many did you do?", "owner"), "steered");
  await until(() => r.lineWith("All four are done.") !== undefined, "the answer for the ended run", 1000);
  assert.equal(r.talks().length, 1);
  const talk = r.talks()[0]!;
  assert.equal(talk.session_id, `mission:${m}`);
  assert.equal(talk.pane_id, `pane-${m}`);
  assert.ok(talk.text.split("\n").includes("The owner said: how many did you do?"), talk.text);
  const line = r.lineWith("All four are done.")!;
  assert.equal(line.payload["task_id"], "t-h");
  assert.equal(line.payload["mission_id"], m);
});

test("R205-B: i. Stop during a talk turn cancels it and ends the run", async (t) => {
  const r = rig(t, { onTalk: () => new Promise<string>(() => undefined) });
  const m = "m-r205b-i";
  await r.assign("t-i", m, "advisor");
  await r.card(m, 1);
  await r.say("t-i", "tell me about this app");
  await until(() => r.talks().length === 1, "the talk turn", 1000);
  assert.equal(await r.say("t-i", "Stop"), "steered");
  await r.done();
  assert.ok(r.cancelled.includes(`mission:${m}`), `cancelled: ${r.cancelled.join(", ")}`);
  assert.equal(r.sent.find((s) => s.kind === "task.blocked")?.payload["block_reason"], BLOCK_OWNER_STOPPED);
  assert.equal(r.stepTurns().length, 0, "no step ran");
});

test("R205-B: j. a note kept before a planned task arrived reaches its first step turn", async (t) => {
  const r = rig(t);
  assert.equal(await r.say("t-j", "use the search box at the top"), "kept");
  await r.assign("t-j", "m-r205b-j", "supervisor");
  await r.done();
  assert.equal(r.turns.length, 4);
  assert.match(r.turns[0]!.text, /use the search box at the top/);
});

test("R205-B: k. a tool action the agent takes in a talk turn is a chat line starting 'Done at your request'", async (t) => {
  const r = rig(t, {
    onTalk: async (_req, io) => {
      await io.step({ summary: "clicked Departures", action: 'clicked "Departures"', outcome: "ok", ok: true });
      return "The departures are showing.";
    },
  });
  const m = "m-r205b-k";
  await r.assign("t-k", m, "advisor");
  const a = await r.card(m, 1);
  await r.say("t-k", "click departures for me");
  await until(() => r.lineWith("The departures are showing.") !== undefined, "the answer", 1000);
  const did = r.progress().find((l) => l.startsWith("Done at your request"));
  assert.ok(did, r.progress().join("\n"));
  assert.match(did, /Departures/);
  assert.equal(runApprovals.get(a.id)?.state, "pending", "the ask still waits");
});

test("R205-B: words for a mission whose task never got a run are answered", async (t) => {
  const r = rig(t, { onTalk: async () => "You did not approve the start." });
  const m = "m-r205b-l";
  await r.assign("t-l", m, "operator");
  const start = () => runApprovals.pending(m).find((a) => a.kind === "start");
  await until(() => start() !== undefined, "the start ask");
  runApprovals.decide(start()!.id, "deny", "cheng");
  await r.done();
  assert.ok(r.sent.some((s) => s.kind === "task.blocked" && s.payload["task_id"] === "t-l"), r.progress().join("\n"));
  assert.equal(r.turns.length, 0, "nothing ran");
  assert.equal(await r.say("t-l", "why did you stop?", "human:owner"), "steered");
  await until(() => r.lineWith("You did not approve the start.") !== undefined, "the agent's answer in the mission chat", 1000);
  assert.equal(r.talks().length, 1);
  assert.equal(r.talks()[0]!.session_id, `mission:${m}`);
  const line = r.lineWith("You did not approve the start.")!;
  assert.equal(line.payload["task_id"], "t-l");
  assert.equal(line.payload["mission_id"], m);
});

test("R205-B: Stop for a mission with nothing running says so", async (t) => {
  const r = rig(t);
  await r.assign("t-m", "m-r205b-m", "supervisor");
  await r.done();
  assert.ok(r.result("t-m"));
  const turnsBefore = r.turns.length;
  assert.equal(await r.say("t-m", "stop", "human:owner"), "steered");
  await until(() => r.progress().some((l) => /nothing to stop/i.test(l)), "a line saying there is nothing to stop", 1000);
  assert.equal(r.turns.length, turnsBefore, "no agent turn for Stop");
});
