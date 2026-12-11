// T107 tests: the mission runner on the real A8 TaskRunner with a fake core sender, a fake A10 and a fake agent.
import { scopePanesToMission } from "../browserext/scope.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import {
  BLOCK_AGENT_CRASH,
  BLOCK_CAPABILITY_GAP,
  BLOCK_ORIGIN_NOT_ALLOWED,
  BLOCK_OWNER_DENIED,
  MISSION_TOOLS,
  NOT_RUNNING_NOTE,
  createMissionRunner,
} from "./index.ts";
import type { MissionAgentPort, MissionTurnRequest, TurnIO } from "./types.ts";
import { runApprovals } from "../trust/run_approvals.ts";

type Sent = { kind: string; payload: Record<string, unknown> };
type Ledger = { kind: string; payload: Record<string, unknown> };

function setup(agentRun: (req: MissionTurnRequest, io: TurnIO, h: Harness) => Promise<{ stop_reason: string; text?: string; capability_gap?: string }>, extra: Record<string, unknown> = {}) {
  const sent: Sent[] = [];
  const ledger: Ledger[] = [];
  const opened: Array<Record<string, unknown>> = [];
  const closed: string[] = [];
  const cleanups: Array<{ mission_id: string; sessions: Array<{ agent: string; session_id: string }> }> = [];
  const mine = new Map<string, string[]>(); // mission_id -> panes it opened (the test adds the agent-opened ones)
  const turns: MissionTurnRequest[] = [];
  const sender: minion.FleetSender = {
    send: async (kind, payload) => {
      sent.push({ kind, payload });
    },
  };
  const h = {} as Harness;
  const agent: MissionAgentPort = {
    runTurn: (req, io) => {
      turns.push(req);
      return agentRun(req, io, h);
    },
  };
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    ...(extra as object),
    host: {
      open: async (p) => {
        opened.push({ ...p });
        const id = `pane-${opened.length}`;
        mine.set(p.mission_id, [...(mine.get(p.mission_id) ?? []), id]);
        return { pane_id: id };
      },
      close: async (id) => {
        closed.push(id);
      },
      // R68: the clean-up step: closes what this mission opened here (a fake pane list stands in for the controller)
      closeMission: async (p) => {
        cleanups.push(p);
        const ids = (mine.get(p.mission_id) ?? []).filter((id) => !closed.includes(id));
        closed.push(...ids);
        return ids;
      },
    },
    agent,
    allowOrigin: (o) => o === "http://app.test:4173",
    storeBlob: async (text) => `sha256:${Buffer.from(text).toString("hex").slice(0, 16)}`,
    sender,
  });
  const append = mr.wrapAppend((kind, payload) => {
    ledger.push({ kind, payload });
  });
  // Fake A10: an agent action on a pane appends pane_action through the (wrapped) appender.
  h.act = (pane_id: string, step: number) => append("pane_action", { pane_id, step, actor: "agent", kind: "click" });
  const blobs = new Map<string, string>();
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({
      listAgents: async () => [{ agent: "m1" }],
      runTurn: async () => ({ stop_reason: "end", text: "plain" }),
      cancelTurn: async () => {},
    }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async (_t, text) => {
      blobs.set(text, text);
      return "sha256:plain";
    }),
    scheduleEvery: () => () => {},
  });
  mr.install(runner);
  Object.assign(h, { sent, ledger, opened, closed, cleanups, mine, turns, mr, runner });
  return h;
}

interface Harness {
  sent: Sent[];
  ledger: Ledger[];
  opened: Array<Record<string, unknown>>;
  closed: string[];
  cleanups: Array<{ mission_id: string; sessions: Array<{ agent: string; session_id: string }> }>;
  mine: Map<string, string[]>;
  turns: MissionTurnRequest[];
  mr: ReturnType<typeof createMissionRunner>;
  runner: minion.TaskRunner;
  act: (pane_id: string, step: number) => void;
}

function webTask(id: string, origin = "http://app.test:4173") {
  return {
    task_id: id,
    run_id: `run-${id}`,
    mission_id: "mis-1",
    app_id: "app-1",
    app: { app_id: "app-1", source: "web", origin, name: "Tracker" },
    body: JSON.stringify({
      mission_id: "mis-1",
      app_origin: origin,
      instruction: "track flight SQ-482",
      objective: "know where SQ-482 is",
      interests: ["diversions", "delays"],
    }),
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

test("web task: pane opened on the origin, instruction + objective + interests + tools, progress then result blob", async () => {
  const h = await setup(async (req, io, h) => {
    h.act(req.pane_id, 1);
    await io.step({ summary: "opened the flight list", tools: ["pane_snapshot"] });
    h.act(req.pane_id, 2);
    await io.step({ summary: "x".repeat(400) });
    return { stop_reason: "end", text: "SQ-482 on time" };
  });
  await h.runner.assign(webTask("t1"));
  await h.runner.idle();
  await tick();
  assert.equal(h.opened.length, 1);
  assert.deepEqual(h.opened[0], {
    agentId: "m1",
    sessionId: h.turns[0]!.session_id,
    source: "web",
    url: "http://app.test:4173",
    mission_id: "mis-1",
    task_id: "t1",
  });
  const t = h.turns[0]!;
  assert.deepEqual(t.tools, [...MISSION_TOOLS]);
  assert.match(t.text, /track flight SQ-482/);
  assert.match(t.text, /know where SQ-482 is/);
  assert.match(t.text, /diversions; delays/);
  assert.equal(t.mission_id, "mis-1");
  // pane_action under this run carries the mission ids.
  assert.equal(h.ledger.length, 2);
  for (const e of h.ledger) {
    assert.equal(e.payload["mission_id"], "mis-1");
    assert.equal(e.payload["task_id"], "t1");
  }
  // claim → progress (step 1) → progress (step 2, clipped) → result
  assert.deepEqual(h.sent.map((s) => s.kind), ["task.claim", "task.progress", "task.progress", "task.result"]);
  assert.equal(h.sent[1]!.payload["text"], "step 1: opened the flight list (pane_snapshot)");
  assert.equal((h.sent[2]!.payload["text"] as string).length, 200);
  for (const s of h.sent.slice(1)) assert.equal(s.payload["mission_id"], "mis-1");
  const ref = h.sent[3]!.payload["result_ref"] as string;
  assert.match(ref, /^sha256:/);
  assert.notEqual(ref, "sha256:plain");
  assert.deepEqual(h.closed, [], "R68: a task's end closes nothing; only the owner's clean-up step does");
});

test("desktop task: virtual desktop opened on the launch command, no app name in code", async () => {
  const h = await setup(async () => ({ stop_reason: "end", text: "ok" }));
  await h.runner.assign({
    task_id: "d1",
    run_id: "run-d1",
    mission_id: "mis-1",
    app: { app_id: "cctv", source: "desktop", command: "/opt/some-app --camera 7" },
    body: JSON.stringify({ mission_id: "mis-1", instruction: "watch camera 7" }),
  });
  await h.runner.idle();
  await tick();
  assert.equal(h.opened[0]!["source"], "desktop");
  assert.equal(h.opened[0]!["command"], "/opt/some-app --camera 7");
  assert.equal(h.opened[0]!["url"], undefined);
  assert.equal(h.sent.at(-1)!.kind, "task.result");
});

test("an origin outside policy is refused before launch", async () => {
  const h = await setup(async () => ({ stop_reason: "end" }));
  await h.runner.assign(webTask("t2", "http://other.test:80"));
  await h.runner.idle();
  await tick();
  assert.equal(h.opened.length, 0);
  assert.equal(h.turns.length, 0);
  assert.equal(h.sent.at(-1)!.kind, "task.blocked");
  assert.equal(h.sent.at(-1)!.payload["block_reason"], BLOCK_ORIGIN_NOT_ALLOWED);
});

test("task.steer for a running task lands after the current tool batch as an E28 steer", async () => {
  let inBatch!: () => void;
  const started = new Promise<void>((r) => (inBatch = r));
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const events: Array<{ kind: string; text?: string }> = [];
  const h = await setup(async (_req, io) => {
    events.push({ kind: "tool_batch_1" });
    inBatch();
    await gate;
    for (const s of await io.step({ summary: "batch 1" })) events.push({ kind: "steer", text: s.text });
    events.push({ kind: "tool_batch_2" });
    for (const s of await io.step({ summary: "batch 2" })) events.push({ kind: "steer", text: s.text });
    return { stop_reason: "end", text: "done" };
  });
  await h.runner.assign(webTask("t3"));
  await started;
  assert.equal(await h.mr.steer({ task_id: "t3", text: "look at gate B12", by: "human:owner" }), "steered");
  release();
  await h.runner.idle();
  await tick();
  assert.deepEqual(events, [
    { kind: "tool_batch_1" },
    { kind: "steer", text: "look at gate B12" },
    { kind: "tool_batch_2" },
  ]);
});

test("task.steer for a running task goes straight to the agent's turn.steer when the agents port has one", async () => {
  let started!: () => void;
  const inTurn = new Promise<void>((r) => (started = r));
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const steered: Array<{ agent: string; session_id: string; text: string; by: string }> = [];
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    host: { open: async () => ({ pane_id: "pane-1" }), close: async () => {} },
    agent: {
      runTurn: async (_req, io) => {
        started();
        await gate;
        assert.deepEqual(await io.step({ summary: "batch 1" }), [], "no steer left for the tool batch");
        return { stop_reason: "end", text: "done" };
      },
    },
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender: { send: async () => {} },
  } as never);
  const runner = new minion.TaskRunner({
    sender: mr.sender({ send: async () => {} } as never),
    agents: mr.agents({
      listAgents: async () => [{ agent: "m1" }],
      runTurn: async () => ({ stop_reason: "end", text: "plain" }),
      cancelTurn: async () => {},
      steerTurn: async (agent, session_id, text, by) => {
        steered.push({ agent, session_id, text, by });
      },
    }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => {},
  });
  mr.install(runner);
  await runner.assign(webTask("t5"));
  await inTurn;
  assert.equal(await mr.steer({ task_id: "t5", text: "look at gate B12", by: "human:owner" }), "steered");
  assert.equal(steered.length, 1);
  assert.equal(steered[0]!.agent, "m1");
  assert.equal(steered[0]!.text, "look at gate B12");
  assert.equal(steered[0]!.by, "human:owner");
  release();
  await runner.idle();
});

test("D39: task.result carries the full answer text (the overlord's core never holds the minion's blob)", async () => {
  const long = "Scout runs nous:deepseek/deepseek-v4-pro. " + "y".repeat(5000);
  const h = await setup(async () => ({ stop_reason: "end", text: long }));
  await h.runner.assign(webTask("t9"));
  await h.runner.idle();
  await tick();
  const res = h.sent.find((s) => s.kind === "task.result")!;
  assert.equal(res.payload["text"], long, "the whole answer rides in the task.result payload, untruncated");
  assert.match(res.payload["result_ref"] as string, /^sha256:/);
});

test("task.steer for a task that is not running: 'not running, note kept', text goes to the next turn", async () => {
  const h = await setup(async () => ({ stop_reason: "end", text: "ok" }));
  assert.equal(await h.mr.steer({ task_id: "t4", text: "also check delays", by: "human:owner" }), "kept");
  assert.deepEqual(h.sent.at(-1), { kind: "task.progress", payload: { task_id: "t4", text: NOT_RUNNING_NOTE } });
  await h.runner.assign(webTask("t4"));
  await h.runner.idle();
  await tick();
  assert.match(h.turns[0]!.text, /Owner note: also check delays/);
});

test("agent crash → task.blocked agent_crash, canvas stays open (R68)", async () => {
  const h = await setup(async () => {
    throw new Error("loop died");
  });
  await h.runner.assign(webTask("t5"));
  await h.runner.idle();
  await tick();
  const last = h.sent.at(-1)!;
  assert.equal(last.kind, "task.blocked");
  assert.equal(last.payload["block_reason"], BLOCK_AGENT_CRASH);
  assert.equal(last.payload["mission_id"], "mis-1");
  assert.deepEqual(h.closed, []);
});

test("capability gap → task.blocked capability_gap with the need in plain words", async () => {
  const h = await setup(async (_r, io) => {
    await io.step({ summary: "found the camera list" });
    return { stop_reason: "end", capability_gap: "a tool to read the camera's motion log" };
  });
  await h.runner.assign(webTask("t6"));
  await h.runner.idle();
  await tick();
  const last = h.sent.at(-1)!;
  assert.equal(last.kind, "task.blocked");
  assert.equal(last.payload["block_reason"], BLOCK_CAPABILITY_GAP);
  assert.equal(last.payload["detail"], "a tool to read the camera's motion log");
  assert.deepEqual(h.closed, []);
});

test("capability gap calls onGap once with the need (T148)", async () => {
  const gaps: Array<Record<string, unknown>> = [];
  const h = await setup(async () => ({ stop_reason: "end", capability_gap: "read the pdf" }), { node: "ryzen", onGap: (g: Record<string, unknown>) => void gaps.push(g) });
  await h.runner.assign(webTask("t7"));
  await h.runner.idle();
  await tick();
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0]!["need"], "read the pdf");
  assert.equal(gaps[0]!["task_id"], "t7");
  assert.equal(gaps[0]!["minion"], "ryzen");
});

test("agents() wrapper forwards steerTurn of the inner port for non-mission turns", async () => {
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    host: { open: async () => ({ pane_id: "p" }), close: async () => {} },
    agent: { runTurn: async () => ({ stop_reason: "end" }) },
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender: { send: async () => {} },
  });
  const got: string[] = [];
  const wrapped = mr.agents({
    listAgents: async () => [],
    runTurn: async () => ({ stop_reason: "end" }),
    cancelTurn: async () => {},
    steerTurn: async (a, s, t, by) => {
      got.push(`${a}|${s}|${t}|${by}`);
    },
  });
  await wrapped.steerTurn!("m1", "s1", "hello", "owner");
  assert.deepEqual(got, ["m1|s1|hello|owner"]);
});

test("attached browser tabs: the step agent lists and drives its mission's tab, another mission's is hidden, task end leaves it open (card t_88ec307b)", async () => {
  const tabs = [
    { pane_id: "x-1-aaaaaa", app: "mail", url: "https://mail/", source: "browser_ext", mission_id: "mis-1" },
    { pane_id: "x-2-aaaaaa", app: "docs", url: "https://docs/", source: "browser_ext", mission_id: "mis-2" },
  ];
  const acted: string[] = [];
  const base = {
    list: (_agent: string) => tabs,
    snapshot: async (id: string, _agent: string) => (acted.push(`snap ${id}`), { text: "inbox", url: "https://mail/" }),
    act: async (id: string, _agent: string, _req: object) => (acted.push(`act ${id}`), { ok: true }),
  };
  let seen: string[] = [];
  let current: { id: string; name: string } | undefined;
  let missionOf: string | undefined;
  const h = await setup(async (req, io) => {
    missionOf = h.mr.missionOfAgent(req.agent);
    current = h.mr.currentMission();
    seen = scoped.list(req.agent).map((p) => p.pane_id);
    await scoped.snapshot("x-1-aaaaaa", req.agent);
    await scoped.act("x-1-aaaaaa", req.agent, { kind: "click" });
    await assert.rejects(() => scoped.snapshot("x-2-aaaaaa", req.agent), { code: "E_FORBIDDEN" });
    await io.step({ summary: "read the inbox tab" });
    return { stop_reason: "end", text: "done" };
  });
  const scoped = scopePanesToMission(base, { missionOfAgent: (a) => h.mr.missionOfAgent(a), isExtId: (id) => id.startsWith("x-") });
  await h.runner.assign(webTask("t9"));
  await h.runner.idle();
  await tick();
  assert.equal(missionOf, "mis-1");
  assert.deepEqual(current, { id: "mis-1", name: "mis-1" });
  assert.deepEqual(seen, ["x-1-aaaaaa"]);
  assert.deepEqual(acted, ["snap x-1-aaaaaa", "act x-1-aaaaaa"]);
  assert.deepEqual(h.closed, []); // R68: nothing closes at task end; the attached tab is never the runner's to close
  assert.equal(h.mr.missionOfAgent("m1"), undefined); // the run is over
  assert.equal(h.mr.currentMission(), undefined);
});

// card t_05039a98 (R50): work taken from Agent Chat has no planned app; the agent gets the steps and the watch note and runs without a pane
test("chat work task: no app is needed, the agent turn gets the steps, the watch note and the report-when line, and no pane is opened or closed", async () => {
  const h = await setup(async () => ({ stop_reason: "end", text: "load is 1.2" }));
  await h.runner.assign({
    task_id: "w1",
    run_id: "run-w1",
    mission_id: "mis-1",
    body: JSON.stringify({ mission_id: "mis-1", chat_work: true, instruction: "Monitor the Linux machine", steps: ["Open the VAOS apps", "Watch the load"], watch: { every_minutes: 5 }, report_when: "the load is above 8" }),
  } as never);
  await h.runner.idle();
  await tick();
  assert.equal(h.opened.length, 0);
  assert.equal(h.turns.length, 1);
  assert.deepEqual(h.turns[0]!.tools, [...MISSION_TOOLS]);
  const prompt = String((h.turns[0] as { prompt?: string; text?: string }).prompt ?? (h.turns[0] as { text?: string }).text ?? JSON.stringify(h.turns[0]));
  assert.match(prompt, /Instruction: Monitor the Linux machine/);
  assert.match(prompt, /1\. Open the VAOS apps/);
  assert.match(prompt, /2\. Watch the load/);
  assert.match(prompt, /re-checks every 5 minutes/);
  // D40: canvas-drawn apps are found and checked on a screenshot, never judged by URL/snapshot alone.
  assert.match(prompt, /draws its own controls/);
  assert.match(prompt, /screenshot and find the target on it with vision BEFORE you click/);
  assert.match(prompt, /screenshot AFTER the click/);
  assert.match(prompt, /Never judge a canvas click only by the URL or the snapshot changing/);
  assert.match(prompt, /the load is above 8/);
  assert.deepEqual(h.closed, []);
  // a watch job's first look is progress, not the end: the mission stays running while the watch lives
  assert.ok(!h.sent.some((s) => s.kind === "task.result"));
  assert.ok(h.sent.some((s) => s.kind === "task.progress" && /watching/.test(String(s.payload["text"]))));
});

test("chat work task without watch: the result is sent as done (a one-off job ends)", async () => {
  const h = await setup(async () => ({ stop_reason: "end", text: "disk is fine" }));
  await h.runner.assign({ task_id: "w2", run_id: "run-w2", mission_id: "mis-1", body: JSON.stringify({ mission_id: "mis-1", chat_work: true, instruction: "check the disk" }) } as never);
  await h.runner.idle();
  await tick();
  const r = h.sent.find((s) => s.kind === "task.result");
  assert.ok(r);
  assert.equal(r!.payload["outcome"], "done");
});

test("a task without an app and without chat_work is still blocked (app_unavailable)", async () => {
  const h = await setup(async () => ({ stop_reason: "end", text: "x" }));
  await h.runner.assign({ task_id: "w2", run_id: "run-w2", mission_id: "mis-1", body: JSON.stringify({ mission_id: "mis-1", instruction: "do it" }) } as never);
  await h.runner.idle();
  await tick();
  assert.equal(h.turns.length, 0);
  assert.ok(h.sent.some((s) => s.kind === "task.blocked"));
});

// R69 (v0.10.15): the mission turn's prompt carries the plain-reply rule, in code (not only in a machine's config file)
test("R69: a mission task's prompt carries the plain-reply rule and the result keeps the agent's whole answer", async () => {
  const long = `Scout runs on nous:deepseek/deepseek-v4-pro. ${"more words ".repeat(300)}END`;
  const h = await setup(async () => ({ stop_reason: "end", text: long }));
  await h.runner.assign({ task_id: "w9", run_id: "run-w9", mission_id: "mis-1", body: JSON.stringify({ mission_id: "mis-1", chat_work: true, instruction: "get Scout's model" }) } as never);
  await h.runner.idle();
  await tick();
  const prompt = String((h.turns[0] as { prompt?: string; text?: string }).prompt ?? (h.turns[0] as { text?: string }).text ?? JSON.stringify(h.turns[0]));
  assert.match(prompt, /Plain-reply rule: start with the outcome in one short plain line/);
  assert.match(prompt, /Leave out ids, file paths and error codes unless the owner asks/);
  assert.ok(h.sent.some((s) => s.kind === "task.result"));
});

// R73 (Cheng 30 Nov): Apprentice = every task waits for the owner's approval ON THIS machine before it is carried out.
// R197 (Cheng 10 Dec): Operator = ONE approval on this machine at the start of each run; Supervisor = no approval on a minion.
function modeTask(id: string, mode: string) {
  const t = webTask(id);
  return { ...t, mission_id: `mis-${mode}`, body: JSON.stringify({ ...JSON.parse(t.body), mission_id: `mis-${mode}`, mode }) };
}

test("R73 apprentice minion: the task waits for the owner's approval on this machine, then runs", async () => {
  const h = await setup(async () => ({ stop_reason: "end", text: "done" }), { node: "effibit01" });
  await h.runner.assign(modeTask("a1", "advisor"));
  await tick();
  await tick();
  assert.equal(h.opened.length, 0, "nothing is opened before the owner approves");
  assert.equal(h.turns.length, 0);
  const waiting = runApprovals.pending("mis-advisor");
  assert.equal(waiting.length, 1);
  assert.equal(waiting[0]!.task_id, "a1");
  assert.equal(waiting[0]!.minion, "effibit01");
  const said = h.sent.filter((s) => s.kind === "task.progress").map((s) => String(s.payload["text"]));
  assert.ok(said.some((t) => /Waiting for the owner's approval on effibit01/.test(t)), `overlord chat is told it waits: ${said.join(" | ")}`);
  assert.equal(runApprovals.decide(waiting[0]!.id, "approve", "owner"), true);
  await h.runner.idle();
  await tick();
  assert.equal(h.opened.length, 1);
  assert.equal(h.turns.length, 1);
  assert.ok(h.sent.some((s) => s.kind === "task.result"));
});

test("R73 apprentice minion: Deny ends the task as blocked, nothing runs", async () => {
  const h = await setup(async () => ({ stop_reason: "end", text: "done" }), { node: "effibit01" });
  await h.runner.assign(modeTask("a2", "advisor"));
  await tick();
  await tick();
  const [w] = runApprovals.pending("mis-advisor");
  assert.ok(w);
  runApprovals.decide(w!.id, "deny");
  await h.runner.idle();
  await tick();
  assert.equal(h.turns.length, 0);
  const blocked = h.sent.find((s) => s.kind === "task.blocked");
  assert.equal(blocked?.payload["block_reason"], BLOCK_OWNER_DENIED);
});

test("R73 supervisor minion: no approval, the agent just carries out the command", async () => {
  const h = await setup(async () => ({ stop_reason: "end", text: "done" }), { node: "effibit01" });
  await h.runner.assign(modeTask("o-supervisor", "supervisor"));
  await h.runner.idle();
  await tick();
  assert.equal(runApprovals.list("mis-supervisor").length, 0, "no approval was requested");
  assert.equal(h.turns.length, 1);
  assert.ok(h.sent.some((s) => s.kind === "task.result"));
});

test("R197 operator minion: ONE approval on this machine at the start of the run, then the agent carries out the command", async () => {
  const h = await setup(async () => ({ stop_reason: "end", text: "done" }), { node: "effibit01" });
  await h.runner.assign(modeTask("o-operator", "operator"));
  await tick();
  await tick();
  assert.equal(h.turns.length, 0, "nothing runs before the owner approves");
  const waiting = runApprovals.pending("mis-operator");
  assert.deepEqual(waiting.map((w) => [w.task_id, w.kind, w.minion]), [["o-operator", "start", "effibit01"]]);
  runApprovals.decide(waiting[0]!.id, "approve", "owner");
  await h.runner.idle();
  await tick();
  assert.equal(runApprovals.list("mis-operator").length, 1, "exactly one approval for the run");
  assert.equal(h.turns.length, 1);
  assert.ok(h.sent.some((s) => s.kind === "task.result"));
});

test("R73 a task without a mode of its own takes the mode this node learnt for the mission", async () => {
  runApprovals.setMissionMode("mis-learnt", "advisor");
  const h = await setup(async () => ({ stop_reason: "end", text: "done" }), { node: "m2" });
  const t = webTask("a3");
  await h.runner.assign({ ...t, mission_id: "mis-learnt", body: JSON.stringify({ ...JSON.parse(t.body), mission_id: "mis-learnt" }) });
  await tick();
  await tick();
  const [w] = runApprovals.pending("mis-learnt");
  assert.ok(w, "waits although the body names no mode");
  runApprovals.decide(w!.id, "approve");
  await h.runner.idle();
});

test("R73 the mode this node learnt later beats the stale mode stamped on a queued task", async () => {
  runApprovals.setMissionMode("mis-switched", "advisor");
  const h = await setup(async () => ({ stop_reason: "end", text: "done" }), { node: "m3" });
  const t = webTask("a4");
  await h.runner.assign({ ...t, mission_id: "mis-switched", body: JSON.stringify({ ...JSON.parse(t.body), mission_id: "mis-switched", mode: "operator" }) });
  await tick();
  await tick();
  const [w] = runApprovals.pending("mis-switched");
  assert.ok(w, "the owner switched to Apprentice after the task was stamped Operator: it waits");
  runApprovals.decide(w!.id, "approve");
  await h.runner.idle();
});

// R68 (v0.10.15): Cheng: "when I put a step to clean-up, not automatically". Only the owner's clean-up step closes the apps.
const cleanupTask = (id: string, mission = "mis-1") =>
  ({ task_id: id, run_id: `run-${id}`, mission_id: mission, body: JSON.stringify({ mission_id: mission, cleanup: true, instruction: "Step 5: clean up" }) }) as never;

test("R68: a run that opened apps and has no clean-up step closes nothing", async () => {
  const h = await setup(async (req) => {
    h.mine.set("mis-1", [...(h.mine.get("mis-1") ?? []), "agent-pane-1"]); // an app the agent opened itself in this turn
    return { stop_reason: "end", text: "done" };
  });
  await h.runner.assign(webTask("t1"));
  await h.runner.assign(webTask("t2"));
  await h.runner.idle();
  await tick();
  assert.equal(h.opened.length, 1, "D48: the second task of the mission reuses the first task's pane on the same app");
  assert.deepEqual(h.closed, []);
  assert.deepEqual(h.cleanups, []);
});

test("R68: the clean-up step closes exactly the panes this mission opened (the runner's and the agent's), opens nothing, runs no agent turn", async () => {
  const h = await setup(async () => {
    h.mine.set("mis-1", [...(h.mine.get("mis-1") ?? []), "agent-pane-1"]);
    return { stop_reason: "end", text: "done" };
  });
  await h.runner.assign(webTask("t1")); // opens pane-1, the agent opens agent-pane-1
  await h.runner.idle();
  await tick();
  h.mine.set("mis-2", ["other-mission-pane"]); // another mission's pane on this machine; a pre-existing pane is in no list at all
  const turnsBefore = h.turns.length;
  await h.runner.assign(cleanupTask("t-clean"));
  await h.runner.idle();
  await tick();
  assert.deepEqual(h.closed, ["pane-1", "agent-pane-1"]);
  assert.equal(h.opened.length, 1, "the clean-up step opens no app");
  assert.equal(h.turns.length, turnsBefore, "and runs no agent turn");
  assert.equal(h.cleanups.length, 1);
  assert.equal(h.cleanups[0]!.mission_id, "mis-1");
  // R205-A: both tasks of the mission ran in its one session (mission:<mission_id>), which names the panes agents opened
  assert.deepEqual(h.cleanups[0]!.sessions, [{ agent: "m1", session_id: "mission:mis-1" }], "the mission's one session names the panes agents opened");
  const last = h.sent.at(-1)!;
  assert.equal(last.kind, "task.result");
  assert.equal(last.payload["outcome"], "done");
  assert.ok(h.sent.some((s) => s.kind === "task.progress" && /Closed 2 apps this mission opened/.test(String(s.payload["text"]))));
});

test("R68: a clean-up step on a machine where the mission opened nothing says so and ends done", async () => {
  const h = await setup(async () => ({ stop_reason: "end", text: "x" }));
  await h.runner.assign(cleanupTask("t-clean"));
  await h.runner.idle();
  await tick();
  assert.deepEqual(h.closed, []);
  assert.equal(h.sent.at(-1)!.kind, "task.result");
  assert.ok(h.sent.some((s) => s.kind === "task.progress" && /Nothing to close here/.test(String(s.payload["text"]))));
});

test("R68: the clean-up step runs after the mission's other task here has ended", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const h = await setup(async () => {
    await gate;
    return { stop_reason: "end", text: "done" };
  });
  const first = h.runner.assign(webTask("t1"));
  await first;
  await tick();
  await h.runner.assign(cleanupTask("t-clean"));
  await new Promise((r) => setTimeout(r, 250));
  assert.deepEqual(h.closed, [], "still waiting: t1 is running");
  release();
  await h.runner.idle();
  await tick();
  assert.deepEqual(h.closed, ["pane-1"]);
});

// ---- v0.11.1 D48 + D49 (Cheng 30 Nov, testrun 6): one approval, one pane per app, the steps of a machine as ONE ordered task ----
const TESTRUN6 = ["Open the console", "Open the Agents page", "Read the #scribe model", "Report to the overlord", "Step 5: clean up"];
function stepsTask(id: string, steps: string[], extra: Record<string, unknown> = {}, mission = "mis-1") {
  return {
    task_id: id,
    run_id: `run-${id}`,
    mission_id: mission,
    app: { app_id: "app-1", source: "web", origin: "http://app.test:4173", name: "Tracker" },
    body: JSON.stringify({ mission_id: mission, app_origin: "http://app.test:4173", instruction: "Do these steps in this order, one after the other.", steps, ...extra }),
  } as never;
}
const promptOf = (h: Harness, i = 0) => String((h.turns[i] as { prompt?: string; text?: string }).prompt ?? (h.turns[i] as { text?: string }).text ?? JSON.stringify(h.turns[i]));

test("R197: approvals are per run (D48's per-mission cache is gone): the second task of the mission asks again", async () => {
  const h = await setup(async () => ({ stop_reason: "end", text: "done" }), { node: "effibit01" });
  await h.runner.assign(modeTask("ap1", "advisor"));
  await tick();
  await tick();
  const [w] = runApprovals.pending("mis-advisor");
  assert.ok(w);
  runApprovals.decide(w!.id, "approve");
  await h.runner.idle();
  await tick();
  await h.runner.assign(modeTask("ap2", "advisor"));
  await tick();
  await tick();
  const [w2] = runApprovals.pending("mis-advisor");
  assert.equal(w2?.task_id, "ap2", "the second run asks again");
  runApprovals.decide(w2!.id, "approve");
  await h.runner.idle();
  await tick();
  assert.equal(h.turns.length, 2, "both tasks ran");
  assert.equal(h.sent.filter((s) => s.kind === "task.progress" && /Waiting for the owner's approval/.test(String(s.payload["text"]))).length, 2);
});

test("R197: tasks that arrive together each ask their own question (no shared per-mission approval)", async () => {
  const h = await setup(async () => ({ stop_reason: "end", text: "done" }), { node: "effibit01" });
  const m = "mis-advisor-2";
  runApprovals.setMissionMode(m, "advisor");
  const t = (id: string) => ({ ...modeTask(id, "advisor"), mission_id: m, body: JSON.stringify({ ...JSON.parse(modeTask(id, "advisor").body), mission_id: m }) });
  await h.runner.assign(t("b1"));
  await h.runner.assign(t("b2"));
  await tick();
  await tick();
  // the machine runs its tasks one after the other: b1 asks first; b2 asks its OWN question once b1 has run (none is shared)
  const asked: string[] = [];
  for (let i = 0; i < 200 && asked.length < 2; i++) {
    for (const w of runApprovals.pending(m)) {
      asked.push(w.task_id);
      runApprovals.decide(w.id, "approve");
    }
    await tick();
  }
  await h.runner.idle();
  await tick();
  assert.deepEqual(asked, ["b1", "b2"]);
  assert.equal(h.turns.length, 2);
});

test("D48: a Deny still blocks, and the next task of the mission asks again", async () => {
  const h = await setup(async () => ({ stop_reason: "end", text: "done" }), { node: "effibit01" });
  const m = "mis-deny-again";
  runApprovals.setMissionMode(m, "advisor");
  const t = (id: string) => ({ ...webTask(id), mission_id: m, body: JSON.stringify({ ...JSON.parse(webTask(id).body), mission_id: m }) });
  await h.runner.assign(t("d1"));
  await tick();
  await tick();
  runApprovals.decide(runApprovals.pending(m)[0]!.id, "deny");
  await h.runner.idle();
  await tick();
  assert.equal(h.sent.find((s) => s.kind === "task.blocked")?.payload["block_reason"], BLOCK_OWNER_DENIED);
  await h.runner.assign(t("d2"));
  await tick();
  await tick();
  assert.equal(runApprovals.pending(m).length, 1, "a Deny is not remembered as an approval");
  runApprovals.decide(runApprovals.pending(m)[0]!.id, "approve");
  await h.runner.idle();
});

test("D48: the approval ends when the mission's mode changes, and when the mission ends", async () => {
  const h = await setup(async () => ({ stop_reason: "end", text: "done" }), { node: "effibit01" });
  const m = "mis-mode-change";
  runApprovals.setMissionMode(m, "advisor");
  const t = (id: string) => ({ ...webTask(id), mission_id: m, body: JSON.stringify({ ...JSON.parse(webTask(id).body), mission_id: m }) });
  await h.runner.assign(t("m1"));
  await tick();
  await tick();
  runApprovals.decide(runApprovals.pending(m)[0]!.id, "approve");
  await h.runner.idle();
  await tick();
  // the owner switches to Operator and back to Apprentice: the next run asks again (R197: every run asks anyway)
  runApprovals.setMissionMode(m, "operator");
  h.mr.modeChanged(m, "operator");
  runApprovals.setMissionMode(m, "advisor");
  h.mr.modeChanged(m, "advisor");
  await h.runner.assign(t("m2"));
  await tick();
  await tick();
  assert.equal(runApprovals.pending(m).length, 1, "asks again after a mode change");
  runApprovals.decide(runApprovals.pending(m)[0]!.id, "approve");
  await h.runner.idle();
  await tick();
  // the mission ends: the approval is forgotten
  await h.mr.endMission(m);
  await h.runner.assign(t("m3"));
  await tick();
  await tick();
  assert.equal(runApprovals.pending(m).length, 1, "asks again after the mission ended");
  runApprovals.decide(runApprovals.pending(m)[0]!.id, "approve");
  await h.runner.idle();
});

test("D48: the second task of a mission reuses the first pane (host.open called once); another mission opens its own", async () => {
  const h = await setup(async () => ({ stop_reason: "end", text: "done" }));
  await h.runner.assign(webTask("p1"));
  await h.runner.idle();
  await tick();
  await h.runner.assign(webTask("p2"));
  await h.runner.idle();
  await tick();
  assert.equal(h.opened.length, 1, "host.open once for two tasks");
  assert.match(promptOf(h, 1), /pane pane-1/, "the second task is given the same pane");
  const t4 = { ...webTask("p4"), mission_id: "mis-2", body: JSON.stringify({ ...JSON.parse(webTask("p4").body), mission_id: "mis-2" }) };
  await h.runner.assign(t4);
  await h.runner.idle();
  await tick();
  assert.equal(h.opened.length, 2, "another mission has its own pane");
});

test("D48: a reused pane the owner closed meanwhile is opened again; so is the app after the clean-up step", async () => {
  const gone = new Set<string>();
  // this harness's host also tells whether a pane is still open
  const h2 = await setupWithIsOpen((id) => !gone.has(id));
  await h2.runner.assign(webTask("q1"));
  await h2.runner.idle();
  await tick();
  gone.add("pane-1");
  await h2.runner.assign(webTask("q2"));
  await h2.runner.idle();
  await tick();
  assert.equal(h2.opened.length, 2, "the first pane was closed: a new one is opened");
  await h2.runner.assign(cleanupTask("q-clean"));
  await h2.runner.idle();
  await tick();
  await h2.runner.assign(webTask("q3"));
  await h2.runner.idle();
  await tick();
  assert.equal(h2.opened.length, 3, "after the clean-up step the mission's apps are gone: a later task opens a new one");
});

function setupWithIsOpen(isOpen: (id: string) => boolean) {
  const opened: Array<Record<string, unknown>> = [];
  const sender: minion.FleetSender = { send: async () => {} };
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    host: {
      open: async (p) => (opened.push({ ...p }), { pane_id: `pane-${opened.length}` }),
      close: async () => {},
      closeMission: async () => [],
      isOpen,
    },
    agent: { runTurn: async () => ({ stop_reason: "end", text: "done" }) },
    allowOrigin: (o) => o === "http://app.test:4173",
    storeBlob: async (text) => `sha256:${Buffer.from(text).toString("hex").slice(0, 16)}`,
    sender,
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => {} }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => {},
  });
  mr.install(runner);
  return { opened, runner, mr };
}

test("D48: the agent is told which apps of the mission are already open, so its own pane_open is not needed twice", async () => {
  const opened: Array<Record<string, unknown>> = [];
  const turns: MissionTurnRequest[] = [];
  const sender: minion.FleetSender = { send: async () => {} };
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    host: {
      open: async (p) => (opened.push({ ...p }), { pane_id: `pane-${opened.length}` }),
      close: async () => {},
      openPanes: () => [{ pane_id: "agent-pane-7", app: "https://scribe.example" }, { pane_id: "pane-1", app: "http://app.test:4173" }],
    },
    agent: { runTurn: async (req) => (turns.push(req), { stop_reason: "end", text: "done" }) },
    allowOrigin: (o) => o === "http://app.test:4173",
    storeBlob: async () => "sha256:x",
    sender,
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => {} }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => {},
  });
  mr.install(runner);
  await runner.assign(webTask("r1"));
  await runner.idle();
  await tick();
  const prompt = String((turns[0] as { prompt?: string; text?: string }).prompt ?? (turns[0] as { text?: string }).text);
  assert.match(prompt, /already has these apps open on this machine: https:\/\/scribe\.example \(pane agent-pane-7\)/);
  assert.doesNotMatch(prompt, /pane-1\)/, "its own pane is stated once, on the 'Your app' line");
  assert.match(prompt, /never open the same app a second time with pane_open/);
});

test("D48 repro (testrun 6): the 5 owner steps for one machine run as ONE task, in order, one pane, one approval; the clean-up closes the pane at the end", async () => {
  const seen: string[] = [];
  const h = await setup(async (req) => {
    seen.push(String((req as { text?: string }).text ?? ""));
    return { stop_reason: "end", text: "the model is nous:deepseek/deepseek-v4-flash-0731" };
  }, { node: "effibit01" });
  await h.runner.assign(stepsTask("one", TESTRUN6, { cleanup_last: true }));
  await h.runner.idle();
  await tick();
  assert.equal(h.turns.length, 1, "one agent turn for the 5 steps");
  assert.equal(h.opened.length, 1, "one pane");
  const prompt = promptOf(h);
  const at = ["1. Open the console", "2. Open the Agents page", "3. Read the #scribe model", "4. Report to the overlord"].map((s) => prompt.indexOf(s));
  assert.ok(at.every((i) => i >= 0), "the four work steps are in the prompt");
  assert.deepEqual([...at].sort((a, b) => a - b), at, "in the owner's order");
  assert.doesNotMatch(prompt, /5\. Step 5: clean up/, "the clean-up is not left to the agent");
  assert.match(prompt, /last step \("Step 5: clean up"\) is done for you when the steps above end/);
  // the pane closed when the steps ended (the clean-up step)
  assert.deepEqual(h.closed, ["pane-1"]);
  assert.equal(h.cleanups.length, 1);
  const result = h.sent.find((s) => s.kind === "task.result");
  assert.ok(result);
  assert.match(String(result!.payload["text"]), /Clean-up: closed 1 app this mission opened/);
});

test("D48: a task whose steps failed does not run its clean-up (the apps stay for the owner to look at)", async () => {
  const h = await setup(async () => ({ stop_reason: "error", detail: "boom" }));
  await h.runner.assign(stepsTask("two", TESTRUN6, { cleanup_last: true }));
  await h.runner.idle();
  await tick();
  assert.deepEqual(h.closed, []);
  assert.deepEqual(h.cleanups, []);
});

test("D48: endMission closes only that mission's panes and forgets its panes", async () => {
  const h = await setup(async () => ({ stop_reason: "end", text: "done" }));
  await h.runner.assign(webTask("e1"));
  await h.runner.idle();
  await tick();
  h.mine.set("mis-2", ["other-mission-pane"]);
  const closed = await h.mr.endMission("mis-1");
  assert.deepEqual(closed, ["pane-1"]);
  assert.deepEqual(h.cleanups.map((c) => c.mission_id), ["mis-1"]);
  assert.deepEqual(h.closed, ["pane-1"], "mis-2's pane stays");
  await h.runner.assign(webTask("e2"));
  await h.runner.idle();
  await tick();
  assert.equal(h.opened.length, 2, "after the mission ended its pane is not reused");
});
