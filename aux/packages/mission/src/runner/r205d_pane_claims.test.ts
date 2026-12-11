// R205-D one session per tab (v1.1.2; research/v1.1-memory-skills/07-r205-one-agent-per-minion.md): the mission runner records which
// mission owns each pane it opens and each app it cannot share (a desktop app). Another mission's session is refused on that pane,
// and another mission that needs that desktop app WAITS for it (one chat line; after a while Operator / Apprentice ask the owner,
// Supervisor stops with a plain report). A web app never makes a mission wait, not even in the owner's attached tab: the second
// mission opens its own tab (R180). Real mission runner on the real A8 TaskRunner and the
// real run approvals; a fake host, sender and agent at the edge (rig from r205a_one_session.test.ts and r205b_owner_words.test.ts).
// pane_claims.ts is imported inside each test, so a missing export fails that test by name and not the whole file.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { BLOCK_APP_UNAVAILABLE, BLOCK_OWNER_DENIED, BLOCK_OWNER_STOPPED, createMissionRunner } from "./run.ts";
import { runApprovals, type RunApproval } from "../trust/run_approvals.ts";
import type { MissionAgentPort, MissionTurnOutcome, RunnerApp } from "./types.ts";

const claimsLib = () => import("./pane_claims.ts");

const origin = "http://127.0.0.1:42007";
const NOTEPAD: RunnerApp = { app_id: "app-np", source: "desktop", command: "notepad", name: "Notepad" };
const MAP: RunnerApp = { app_id: "app-map", source: "web", origin, name: "Flight map" };
const NOTEPAD_KEY = "desktop:app-np";
const CALC_KEY = "desktop:app-calc";
/** What the web app would be claimed under if it were claimed like a desktop app. It never is. */
const MAP_APP_KEY = "desktop:app-map";
const OWNER = "Arrivals count";
const OTHER = "Cargo check";
const REFUSAL = `That tab belongs to mission ${OWNER}. Say it in that mission's chat.`;
const STILL = "still in use";

type Sent = { kind: string; payload: Record<string, unknown> };
type Opened = { mission_id: string; task_id: string; source: string };

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function until(f: () => boolean, what: string, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await sleep(5);
  }
}

async function bounded<T>(p: Promise<T>, what: string, ms = 2000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_r, reject) => (timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

interface RigOptions {
  /** The web app opens in the owner's attached tab. */
  attached?: boolean;
  /** The missions whose agent turns stay open until released or cancelled. */
  holdMissions?: string[];
  askAfterMs?: number;
}

function rig(t: TestContext, o: RigOptions = {}) {
  const sent: Sent[] = [];
  const opens: Opened[] = [];
  const turns: string[] = []; // mission ids
  const held = new Map<string, () => void>(); // session_id -> ends its turn
  const tasks: string[] = [];
  const missions = new Set<string>();
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }) };
  const agent: MissionAgentPort = {
    runTurn: async (req): Promise<MissionTurnOutcome> => {
      turns.push(req.mission_id);
      if (o.holdMissions?.includes(req.mission_id)) await new Promise<void>((res) => held.set(req.session_id, res));
      return { stop_reason: "end", text: "Done." };
    },
  };
  const mr = createMissionRunner({
    node: "effibit01",
    stepPauseMs: 0,
    pauseWaitMs: 30,
    cleanupWaitMs: 500,
    appRecheckMs: 20,
    appAskAfterMs: o.askAfterMs ?? 60_000,
    host: {
      open: async (p) => {
        opens.push({ mission_id: p.mission_id, task_id: p.task_id, source: p.source });
        return {
          pane_id: `pane-${p.mission_id}`,
          ...(p.source === "desktop" ? { window_query: { name: "Notepad" } } : {}),
          ...(p.source === "web" && o.attached ? { attached: true } : {}),
        };
      },
      close: async () => undefined,
      closeMission: async () => [],
    },
    agent,
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender,
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({
      listAgents: async () => [{ agent: "a1" }],
      runTurn: async () => ({ stop_reason: "end", text: "plain" }),
      cancelTurn: async (_agent: string, session_id: string) => void held.get(session_id)?.(),
    }),
    defaultAgent: "a1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const assign = async (task_id: string, mission_id: string, name: string, app: RunnerApp, extra: Record<string, unknown> = {}): Promise<void> => {
    tasks.push(task_id);
    missions.add(mission_id);
    await runner.assign({
      task_id,
      run_id: `run-${task_id}`,
      mission_id,
      app_id: app.app_id,
      app,
      body: JSON.stringify({ mission_id, mission_name: name, instruction: "Look at the app", mode: "supervisor", ...extra }),
    } as never);
  };
  t.after(async () => {
    for (const id of tasks) {
      mr.stopTask(id);
      runApprovals.cancelTask(id);
    }
    for (const end of held.values()) end();
    for (const m of missions) await mr.endMission(m);
    await bounded(runner.idle(), "the runs to end", 1500).catch(() => undefined);
  });
  const progress = (task_id: string): string[] => sent.filter((s) => s.kind === "task.progress" && s.payload["task_id"] === task_id).map((s) => String(s.payload["text"] ?? ""));
  const result = (task_id: string): Sent | undefined => sent.find((s) => s.kind === "task.result" && s.payload["task_id"] === task_id);
  const blocked = (task_id: string): Sent | undefined => sent.find((s) => s.kind === "task.blocked" && s.payload["task_id"] === task_id);
  const opensOf = (mission_id: string): number => opens.filter((x) => x.mission_id === mission_id).length;
  /** m's task ran to its end here (its app stays claimed: the mission has not ended). */
  const ran = async (task_id: string, mission_id: string, name: string, app: RunnerApp): Promise<void> => {
    await assign(task_id, mission_id, name, app);
    await until(() => result(task_id) !== undefined, `the result of ${task_id}`);
  };
  /** Waits for the "Waiting:" line of a task. */
  const waits = async (task_id: string, appName: string): Promise<void> => {
    const line = `Waiting: ${appName} is in use by mission ${OWNER}`;
    await until(() => progress(task_id).includes(line), `"${line}" (got: ${JSON.stringify(progress(task_id))}; opens: ${JSON.stringify(opens.map((x) => x.mission_id))})`);
  };
  const waitingLines = (task_id: string): string[] => progress(task_id).filter((l) => l.startsWith("Waiting: "));
  return { mr, runner, sent, opens, turns, held, assign, ran, waits, waitingLines, progress, result, blocked, opensOf };
}

/** The pending ask of a mission that `match` accepts. */
async function ask(mission_id: string, match: (a: RunApproval) => boolean, what: string): Promise<RunApproval> {
  const find = () => runApprovals.pending(mission_id).find(match);
  await until(() => find() !== undefined, `${what} of ${mission_id} (pending: ${JSON.stringify(runApprovals.pending(mission_id).map((a) => a.what))})`);
  return find()!;
}

const startAsk = (mission_id: string) => ask(mission_id, (a) => !a.what.includes(STILL), "the start approval");
const stillAsk = (mission_id: string, not?: string) => ask(mission_id, (a) => a.what.includes(STILL) && a.id !== not, `the "${STILL}" question`);

// ------------------------------------------------------------------------------------------------------------- the claims table

test("R205-D: sessionIsOfMission: the mission's session and its segments, never another id", async () => {
  const { sessionIsOfMission } = await claimsLib();
  assert.equal(sessionIsOfMission("mission:m1", "m1"), true);
  assert.equal(sessionIsOfMission("mission:m1:2", "m1"), true);
  assert.equal(sessionIsOfMission("mission:m10", "m1"), false);
  assert.equal(sessionIsOfMission("mission:m2", "m1"), false);
  assert.equal(sessionIsOfMission("agent-chat-1", "m1"), false);
  assert.equal(sessionIsOfMission("m1", "m1"), false);
});

test("R205-D: tabRefusal: only a mission holder refuses another session, in one plain line", async () => {
  const { tabRefusal } = await claimsLib();
  const holder = { kind: "mission", id: "m1", label: OWNER };
  assert.equal(tabRefusal(holder, "agent-chat-1"), REFUSAL);
  assert.equal(tabRefusal(holder, "mission:m2"), REFUSAL);
  assert.equal(tabRefusal(holder, "mission:m10"), REFUSAL);
  assert.equal(tabRefusal(holder, "mission:m1"), undefined);
  assert.equal(tabRefusal(holder, "mission:m1:2"), undefined);
  assert.equal(tabRefusal(holder, undefined), undefined);
  assert.equal(tabRefusal({ kind: "chat", id: "a1", label: "chat with a1" }, "agent-chat-1"), undefined);
  assert.equal(tabRefusal({ kind: "explore", id: "e1", label: "exploring" }, "agent-chat-1"), undefined);
  assert.equal(tabRefusal(undefined, "agent-chat-1"), undefined);
  assert.equal(tabRefusal(null, "agent-chat-1"), undefined);
  // a default label already says "mission": it is not said twice
  assert.equal(tabRefusal({ kind: "mission", id: "m1", label: "mission m1" }, "agent-chat-1"), "That tab belongs to mission m1. Say it in that mission's chat.");
});

test("R205-D: appWaitLine and claimKeyOf", async () => {
  const { appWaitLine, claimKeyOf } = await claimsLib();
  assert.equal(appWaitLine("Notepad", OWNER), `Waiting: Notepad is in use by mission ${OWNER}`);
  assert.equal(claimKeyOf(NOTEPAD), NOTEPAD_KEY);
  assert.equal(claimKeyOf({ app_id: "", command: "notepad" }), "desktop:notepad");
});

test("R205-D: PaneClaims panes: the owner is recorded, others are refused, releaseMission frees only that mission's", async () => {
  const { PaneClaims } = await claimsLib();
  const c = new PaneClaims();
  assert.equal(c.paneOwner("p1"), undefined);
  assert.equal(c.refusal("p1", "agent-chat-1"), undefined, "an unclaimed pane refuses nobody");
  c.claimPane("p1", { mission_id: "m1", name: OWNER });
  c.claimPane("p2", { mission_id: "m2", name: OTHER });
  assert.deepEqual(c.paneOwner("p1"), { session_id: "mission:m1", mission_id: "m1", name: OWNER });
  assert.equal(c.refusal("p1", "mission:m2"), REFUSAL);
  assert.equal(c.refusal("p1", "agent-chat-1"), REFUSAL);
  assert.equal(c.refusal("p1", "mission:m1"), undefined);
  assert.equal(c.refusal("p1", "mission:m1:2"), undefined);
  c.releaseMission("m1");
  assert.equal(c.paneOwner("p1"), undefined);
  assert.equal(c.refusal("p1", "mission:m2"), undefined);
  assert.equal(c.paneOwner("p2")?.mission_id, "m2");
});

test("R205-D: PaneClaims apps: only the owning mission releases an app; releaseMission frees its apps", async () => {
  const { PaneClaims } = await claimsLib();
  const c = new PaneClaims();
  assert.equal(c.appOwner(NOTEPAD_KEY), undefined);
  c.claimApp(NOTEPAD_KEY, { mission_id: "m1", name: OWNER }, "p1");
  c.claimApp(CALC_KEY, { mission_id: "m2", name: OTHER });
  assert.equal(c.appOwner(NOTEPAD_KEY)?.mission_id, "m1");
  assert.equal(c.appOwner(NOTEPAD_KEY)?.name, OWNER);
  assert.equal(c.appOwner(NOTEPAD_KEY)?.pane_id, "p1");
  c.releaseApp(NOTEPAD_KEY, "m2");
  assert.equal(c.appOwner(NOTEPAD_KEY)?.mission_id, "m1", "another mission cannot release it");
  c.releaseApp(NOTEPAD_KEY, "m1");
  assert.equal(c.appOwner(NOTEPAD_KEY), undefined);
  c.claimApp(NOTEPAD_KEY, { mission_id: "m1", name: OWNER });
  c.releaseMission("m1");
  assert.equal(c.appOwner(NOTEPAD_KEY), undefined);
  assert.equal(c.appOwner(CALC_KEY)?.mission_id, "m2");
});

// ------------------------------------------------------------------------------------------------------------- the runner claims

test("R205-D: m2's pane_act on m1's pane is refused until m1 ends", async (t) => {
  const r = rig(t);
  await r.ran("t-own-1", "m1", OWNER, MAP);
  await r.ran("t-own-2", "m2", OTHER, MAP);
  const m1Pane = "pane-m1";
  assert.ok(r.mr.claims, "MissionRunner.claims");
  assert.deepEqual(r.mr.claims.paneOwner(m1Pane), { session_id: "mission:m1", mission_id: "m1", name: OWNER });
  assert.equal(r.mr.claims.refusal(m1Pane, "mission:m2"), REFUSAL);
  assert.equal(r.mr.claims.refusal(m1Pane, "mission:m1"), undefined);
  await r.mr.endMission("m1");
  assert.equal(r.mr.claims.paneOwner(m1Pane), undefined);
  assert.equal(r.mr.claims.refusal(m1Pane, "mission:m2"), undefined);
  assert.equal(r.mr.claims.paneOwner("pane-m2")?.mission_id, "m2", "m2 keeps its own pane");
});

test("R205-D: the same desktop app: m2 waits with one line, and gets it when m1 ends", async (t) => {
  const r = rig(t);
  await r.ran("t-desk-1", "desk-m1", OWNER, NOTEPAD);
  await r.assign("t-desk-2", "desk-m2", OTHER, NOTEPAD);
  await r.waits("t-desk-2", "Notepad");
  await sleep(150); // several re-checks
  assert.equal(r.opensOf("desk-m2"), 0, "host.open is not called while the app is claimed");
  assert.deepEqual(r.waitingLines("t-desk-2"), [`Waiting: Notepad is in use by mission ${OWNER}`]);
  assert.equal(r.result("t-desk-2"), undefined);
  assert.equal(r.mr.claims.appOwner(NOTEPAD_KEY)?.mission_id, "desk-m1");
  await r.mr.endMission("desk-m1");
  await until(() => r.result("t-desk-2") !== undefined, "m2's result after m1 ended");
  assert.equal(r.opensOf("desk-m2"), 1);
  assert.ok(r.turns.includes("desk-m2"));
  assert.equal(r.mr.claims.appOwner(NOTEPAD_KEY)?.mission_id, "desk-m2", "now m2's");
  assert.equal(r.waitingLines("t-desk-2").length, 1);
});

test("R205-D: the owner's attached tab: m2 does not wait for it, it opens its own tab (R180)", async (t) => {
  const r = rig(t, { attached: true });
  await r.ran("t-tab-1", "tab-m1", OWNER, MAP);
  await r.ran("t-tab-2", "tab-m2", OTHER, MAP);
  assert.equal(r.opensOf("tab-m2"), 1);
  assert.deepEqual(r.waitingLines("t-tab-2"), []);
  assert.ok(r.turns.includes("tab-m2"));
  assert.equal(r.mr.claims.appOwner(MAP_APP_KEY), undefined);
  assert.equal(r.mr.claims.paneOwner("pane-tab-m1")?.mission_id, "tab-m1");
  assert.equal(r.mr.claims.refusal("pane-tab-m1", "mission:m2"), REFUSAL, "m1's attached pane is still m1's");
});

test("R205-D: a web app in the mission's own pane claims no app: a second mission on the same origin does not wait", async (t) => {
  const r = rig(t);
  await r.ran("t-web-1", "web-m1", OWNER, MAP);
  await r.ran("t-web-2", "web-m2", OTHER, MAP);
  assert.equal(r.opensOf("web-m2"), 1);
  assert.deepEqual(r.waitingLines("t-web-2"), []);
  assert.ok(r.mr.claims, "MissionRunner.claims");
  assert.equal(r.mr.claims.appOwner(MAP_APP_KEY), undefined);
  assert.equal(r.mr.claims.paneOwner("pane-web-m1")?.mission_id, "web-m1");
  assert.equal(r.mr.claims.paneOwner("pane-web-m2")?.mission_id, "web-m2");
});

for (const how of ["stopTask", "a bare stop steer"] as const) {
  test(`R205-D: the owner stops m1 here (${how}): its pane and app are released and the waiting m2 gets the app`, async (t) => {
    const k = how === "stopTask" ? "st" : "bs";
    const r = rig(t, { holdMissions: [`${k}-m1`] });
    await r.assign(`t-${k}-1`, `${k}-m1`, OWNER, NOTEPAD);
    await until(() => r.turns.includes(`${k}-m1`), "m1's turn to start");
    await r.assign(`t-${k}-2`, `${k}-m2`, OTHER, NOTEPAD);
    await r.waits(`t-${k}-2`, "Notepad");
    assert.equal(r.mr.claims.paneOwner(`pane-${k}-m1`)?.mission_id, `${k}-m1`);
    if (how === "stopTask") assert.equal(r.mr.stopTask(`t-${k}-1`), true);
    else await bounded(r.mr.steer({ task_id: `t-${k}-1`, text: "stop", by: "cheng" }), "steer(stop)");
    assert.equal(r.mr.claims.paneOwner(`pane-${k}-m1`), undefined);
    assert.notEqual(r.mr.claims.appOwner(NOTEPAD_KEY)?.mission_id, `${k}-m1`);
    await until(() => r.result(`t-${k}-2`) !== undefined, "m2's result after m1 was stopped");
    assert.equal(r.opensOf(`${k}-m2`), 1);
  });
}

test("R205-D: m1's clean-up step closes its apps: they are released and the waiting m2 gets the app", async (t) => {
  const r = rig(t);
  await r.ran("t-cl-1", "cl-m1", OWNER, NOTEPAD);
  await r.assign("t-cl-2", "cl-m2", OTHER, NOTEPAD);
  await r.waits("t-cl-2", "Notepad");
  await r.assign("t-cl-1c", "cl-m1", OWNER, NOTEPAD, { cleanup: true });
  await until(() => r.result("t-cl-1c") !== undefined, "the clean-up step's result");
  assert.equal(r.mr.claims.paneOwner("pane-cl-m1"), undefined);
  await until(() => r.result("t-cl-2") !== undefined, "m2's result after the clean-up");
  assert.equal(r.mr.claims.appOwner(NOTEPAD_KEY)?.mission_id, "cl-m2");
});

// ------------------------------------------------------------------------------------------------------------- still in use

test("R205-D Supervisor: still in use after the limit: no question, the task stops with a plain report", async (t) => {
  const r = rig(t, { askAfterMs: 150 });
  const asked: string[] = [];
  const off = runApprovals.onChange(() => asked.push(...runApprovals.pending("sup-m2").map((a) => a.what)));
  t.after(() => void off());
  await r.ran("t-sup-1", "sup-m1", OWNER, NOTEPAD);
  const from = Date.now();
  await r.assign("t-sup-2", "sup-m2", OTHER, NOTEPAD);
  await r.waits("t-sup-2", "Notepad");
  await until(() => r.blocked("t-sup-2") !== undefined, "m2's task.blocked");
  assert.ok(Date.now() - from >= 140, "not before appAskAfterMs");
  const p = r.blocked("t-sup-2")!.payload;
  assert.equal(p["block_reason"], BLOCK_APP_UNAVAILABLE);
  assert.match(String(p["detail"]), /Notepad/);
  assert.match(String(p["detail"]), new RegExp(OWNER));
  assert.deepEqual(asked, []);
  assert.equal(r.opensOf("sup-m2"), 0);
});

for (const [mode, label, k] of [["operator", "Operator", "op"], ["advisor", "Apprentice", "ap"]] as const) {
  test(`R205-D ${label}: still in use: the owner is asked; Approve keeps waiting, Deny stops the task`, async (t) => {
    const r = rig(t, { askAfterMs: 150 });
    const m2 = `${k}-m2`;
    await r.ran(`t-${k}-1`, `${k}-m1`, OWNER, NOTEPAD);
    await r.assign(`t-${k}-2`, m2, OTHER, NOTEPAD, { mode });
    assert.ok(runApprovals.decide((await startAsk(m2)).id, "approve", "cheng"));
    await r.waits(`t-${k}-2`, "Notepad");
    const q1 = await stillAsk(m2);
    assert.match(q1.what, /Notepad/);
    assert.match(q1.what, new RegExp(OWNER));
    assert.equal(q1.task_id, `t-${k}-2`);
    const approvedAt = Date.now();
    assert.ok(runApprovals.decide(q1.id, "approve", "cheng"));
    const q2 = await stillAsk(m2, q1.id);
    assert.ok(Date.now() - approvedAt >= 140, "Approve waits another appAskAfterMs");
    assert.equal(r.opensOf(m2), 0);
    assert.equal(r.blocked(`t-${k}-2`), undefined);
    assert.equal(r.waitingLines(`t-${k}-2`).length, 1, "no second Waiting: line");
    assert.ok(runApprovals.decide(q2.id, "deny", "cheng"));
    await until(() => r.blocked(`t-${k}-2`) !== undefined, "m2's task.blocked");
    assert.equal(r.blocked(`t-${k}-2`)!.payload["block_reason"], BLOCK_OWNER_DENIED);
    assert.equal(r.opensOf(m2), 0);
  });
}

test("R205-D: the app frees while the question is open: the question is closed and the task goes on", async (t) => {
  const r = rig(t, { askAfterMs: 150 });
  await r.ran("t-free-1", "free-m1", OWNER, NOTEPAD);
  await r.assign("t-free-2", "free-m2", OTHER, NOTEPAD, { mode: "operator" });
  assert.ok(runApprovals.decide((await startAsk("free-m2")).id, "approve", "cheng"));
  const q = await stillAsk("free-m2");
  await r.mr.endMission("free-m1");
  await until(() => r.result("t-free-2") !== undefined, "m2's result");
  assert.notEqual(runApprovals.get(q.id)?.state, "pending");
  assert.deepEqual(runApprovals.pending("free-m2"), []);
  assert.equal(r.opensOf("free-m2"), 1);
});

for (const how of ["stopTask", "a bare stop steer"] as const) {
  test(`R205-D: the owner stops m2 while it waits (${how}): the wait ends, the app is never opened`, async (t) => {
    const k = how === "stopTask" ? "ws" : "wb";
    const r = rig(t);
    await r.ran(`t-${k}-1`, `${k}-m1`, OWNER, NOTEPAD);
    await r.assign(`t-${k}-2`, `${k}-m2`, OTHER, NOTEPAD);
    await r.waits(`t-${k}-2`, "Notepad");
    if (how === "stopTask") assert.equal(r.mr.stopTask(`t-${k}-2`), true);
    else await bounded(r.mr.steer({ task_id: `t-${k}-2`, text: "stop", by: "cheng" }), "steer(stop)");
    await until(() => r.blocked(`t-${k}-2`) !== undefined, "m2's task.blocked");
    assert.equal(r.blocked(`t-${k}-2`)!.payload["block_reason"], BLOCK_OWNER_STOPPED);
    assert.equal(r.mr.claims.appOwner(NOTEPAD_KEY)?.mission_id, `${k}-m1`, "m1 still has it");
    await r.mr.endMission(`${k}-m1`);
    await sleep(100);
    assert.equal(r.opensOf(`${k}-m2`), 0);
  });
}
