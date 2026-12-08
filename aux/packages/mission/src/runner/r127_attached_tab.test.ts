// R127 (Kheira v1.0.9 effibit01 Changi run, 6 Dec 2026): a mission step on the machine where the owner attached the app's tab acts IN
// that tab. (1) An older mission's run that never came back no longer scopes the agent to that mission (the attached tab of the new
// mission was hidden from it, so it worked in its own hidden pane). (3) A step that opens the app is done when the pane shows the app.
// Real mission runner on the real TaskRunner; host, agent, sender and step port are fakes at the edge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { scopePanesToMission } from "../browserext/scope.ts";
import { createMissionRunner } from "./run.ts";
import { appOpenStep, appShownOnPage, type StepPort } from "./steps.ts";
import type { AppHost, MissionAgentPort, MissionTurnRequest } from "./types.ts";

const origin = "http://127.0.0.1:42003";
const once = (instruction: string) => ({ instruction, kind: "once" as const });

function task(task_id: string, mission_id: string, body: Record<string, unknown> = {}) {
  return {
    task_id,
    run_id: `run-${task_id}`,
    mission_id,
    app_id: "gev",
    app: { app_id: "gev", source: "web", origin, name: "God's Eye View" },
    body: JSON.stringify({ mission_id, app_origin: origin, instruction: "work on the map", ...body }),
  } as never;
}

test("an older mission's run that never came back does not hide the new mission's attached tab from the agent", async () => {
  const tabs = [{ pane_id: "x-128650724-b85548", source: "browser_ext", mission_id: "mis-new" }];
  let release!: () => void;
  const hung = new Promise<void>((r) => (release = r));
  const seen: Record<string, unknown> = {};
  let started!: () => void;
  const oldStarted = new Promise<void>((r) => (started = r));
  const agent: MissionAgentPort = {
    runTurn: async (req: MissionTurnRequest) => {
      if (req.task_id === "old") {
        started();
        await hung; // the older mission's turn does not come back (a stuck step)
        return { stop_reason: "end", text: "late" };
      }
      seen["missionOf"] = mr.missionOfAgent(req.agent);
      seen["current"] = mr.currentMission()?.id;
      seen["listed"] = (scoped.list(req.agent) as Array<{ pane_id: string }>).map((p) => p.pane_id);
      await scoped.snapshot("x-128650724-b85548", req.agent); // E_FORBIDDEN before R127
      return { stop_reason: "end", text: "done" };
    },
  };
  const host: AppHost = { open: async (p) => ({ pane_id: p.task_id === "old" ? "p-hidden" : "x-128650724-b85548" }), close: async () => {} };
  const mr = createMissionRunner({ stepPauseMs: 0, host, agent, allowOrigin: () => true, storeBlob: async () => "sha256:x", sender: { send: async () => {} } });
  const base = { list: (_agent?: string) => [...tabs, { pane_id: "p-hidden", source: "pane" }], snapshot: async (_id: string, _agent: string) => ({ text: "God's Eye View" }), act: async (_id: string, _agent: string, _req: object) => ({ ok: true }) };
  const scoped = scopePanesToMission(base, { missionOfAgent: (a) => mr.missionOfAgent(a), isExtId: (id) => id.startsWith("x-") });
  // two task runners for the same agent: the old one stays busy with the hung turn, the new mission's task runs on the other
  const make = () => {
    const r = new minion.TaskRunner({
      sender: mr.sender({ send: async () => {} }),
      agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "x" }), cancelTurn: async () => {} }),
      defaultAgent: "m1",
      storeResult: mr.storeResult(async () => "sha256:plain"),
      scheduleEvery: () => () => {},
    });
    mr.install(r);
    return r;
  };
  const a = make();
  const b = make();
  await a.assign(task("old", "mis-old"));
  await oldStarted;
  await b.assign(task("new", "mis-new"));
  await b.idle();
  assert.equal(seen["missionOf"], "mis-new", "the agent's latest running run decides its mission, not the stuck older one");
  assert.equal(seen["current"], "mis-new");
  assert.deepEqual(seen["listed"], ["x-128650724-b85548", "p-hidden"], "the owner's tab is listed to the agent");
  release();
  await a.idle();
});

test("a mission the overlord said ended no longer scopes the agent, even while its stuck turn is still out", async () => {
  let release!: () => void;
  const hung = new Promise<void>((r) => (release = r));
  let started!: () => void;
  const begun = new Promise<void>((r) => (started = r));
  const agent: MissionAgentPort = { runTurn: async () => (started(), await hung, { stop_reason: "end", text: "late" }) };
  const mr = createMissionRunner({ stepPauseMs: 0, host: { open: async () => ({ pane_id: "p-hidden" }), close: async () => {}, closeMission: async () => [] }, agent, allowOrigin: () => true, storeBlob: async () => "sha256:x", sender: { send: async () => {} } });
  const r = new minion.TaskRunner({
    sender: mr.sender({ send: async () => {} }),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "x" }), cancelTurn: async () => {} }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => {},
  });
  mr.install(r);
  await r.assign(task("old", "mis-old"));
  await begun;
  assert.equal(mr.missionOfAgent("m1"), "mis-old");
  await mr.endMission("mis-old");
  assert.equal(mr.missionOfAgent("m1"), undefined);
  assert.equal(mr.currentMission(), undefined);
  release();
  await r.idle();
});

// R180 (3) replaced this R127 rule: the pane is chosen once at the mission's start and kept (the canvas shows it, so it is not hidden);
// a tab attached later is not switched to. A new mission that starts after the tab is attached uses the tab (r180_one_pane.test.ts).
test("R180: a later step keeps the pane the mission chose at its start, even when the owner attached a tab meanwhile", async () => {
  let attached: string | undefined;
  const opened: string[] = [];
  const turns: MissionTurnRequest[] = [];
  const host: AppHost = {
    open: async () => {
      const id = attached ?? "p-hidden";
      opened.push(id);
      return attached ? { pane_id: id, attached: true } : { pane_id: id };
    },
    close: async () => {},
    isOpen: () => true,
    attachedTab: (url) => (new URL(url).origin === origin ? attached : undefined),
  };
  const mr = createMissionRunner({ stepPauseMs: 0, host, agent: { runTurn: async (req) => (turns.push(req), { stop_reason: "end", text: "done" }) }, allowOrigin: () => true, storeBlob: async () => "sha256:x", sender: { send: async () => {} } });
  const r = new minion.TaskRunner({
    sender: mr.sender({ send: async () => {} }),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "x" }), cancelTurn: async () => {} }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => {},
  });
  mr.install(r);
  await r.assign(task("t1", "mis-1"));
  await r.idle();
  attached = "x-128650724-b85548"; // the owner attaches the app's tab in Edge
  await r.assign(task("t2", "mis-1"));
  await r.idle();
  assert.equal(turns[0]!.pane_id, "p-hidden");
  assert.equal(turns[1]!.pane_id, "p-hidden", "the mission's one pane, kept across steps (no switch mid-mission)");
  assert.deepEqual(opened, ["p-hidden"], "chosen once");
  // a new mission that starts after the tab is attached uses the owner's tab from its start
  await r.assign(task("t3", "mis-2"));
  await r.idle();
  assert.equal(turns[2]!.pane_id, "x-128650724-b85548", "the next mission starts in the tab the owner sees");
  assert.match(turns[2]!.text, /attached/i);
});

// ---- (3) a step that opens the app ------------------------------------------------------------------------------------------------

test("appOpenStep: opening the app itself, not something inside it", () => {
  const gev = "God's Eye View";
  assert.equal(appOpenStep(once("On effibit01, open God's Eye View at the attached app address in the browser pane"), gev), true);
  assert.equal(appOpenStep(once("On the assigned minion, open the attached app at http://127.0.0.1:42003 in the browser pane"), gev), true);
  assert.equal(appOpenStep(once("Post a chat line saying you are starting, then open the God's Eye View app at http://127.0.0.1:42003"), gev), true);
  assert.equal(appOpenStep(once("Open the AI chat panel in God's Eye View"), gev), false);
  assert.equal(appOpenStep(once("Open the Changi Airport card"), gev), false);
  assert.equal(appOpenStep(once("Open God's Eye View and turn on Live Flights"), gev), false, "more work after opening it");
  assert.equal(appOpenStep(once("Turn the Live Flights layer on"), gev), false);
  assert.equal(appOpenStep(once("Bring Changi into view using the app's show-in-view command"), gev), false);
  assert.equal(appOpenStep({ ...once("Open God's Eye View"), kind: "watch" }, gev), false);
});

test("appShownOnPage: the page title names the app, or the address is the app's", () => {
  const app = { name: "God's Eye View", origin };
  assert.equal(appShownOnPage(['page "God\u2019s Eye View"', 'button "Clear selected data layers"'], app), 'page "God\u2019s Eye View"');
  assert.equal(appShownOnPage(['address "http://127.0.0.1:42003/#v=2&lat=1.35&lon=104.00"'], app), 'address "http://127.0.0.1:42003/#v=2&lat=1.35&lon=104.00"');
  assert.equal(appShownOnPage(['page "Example Domain"', 'address "https://example.com/"'], app), undefined);
  assert.equal(appShownOnPage(['page "God\'s Eye View"'], { origin }, "the page title reads God's Eye View"), 'page "God\'s Eye View"', "no app name: the done-when's title");
});

test("the Changi step 1 is confirmed by the attached tab showing the app, without demanding every panel or running an agent turn", async () => {
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const turns: MissionTurnRequest[] = [];
  // the page read the live run got: the title and two buttons (a canvas-drawn app names few of its panels)
  const steps: StepPort = { look: async () => ['page "God\'s Eye View"', 'button "Clear selected data layers"', 'button "Tilt map to oblique view"'] };
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    host: { open: async () => ({ pane_id: "x-128650724-b85548", attached: true }), close: async () => {} },
    agent: { runTurn: async (req) => (turns.push(req), { stop_reason: "end", text: "Step done: yes" }) },
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender: { send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }) },
    steps,
  });
  const r = new minion.TaskRunner({
    sender: mr.sender({ send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }) }),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "x" }), cancelTurn: async () => {} }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => {},
  });
  mr.install(r);
  const step1 = {
    step_no: 1,
    instruction: "On effibit01, open God's Eye View at the attached app address in the browser pane",
    goal: "God's Eye View is open",
    done_when: "the page title reads God's Eye View, the map canvas is shown and the left DATA LIBRARY panel lists the layers",
    kind: "once",
  };
  await r.assign(task("t1", "mis-1", { instruction: "do the steps", steps_meta: [step1] }));
  await r.idle();
  const lines = sent.filter((s) => s.kind === "task.progress").map((s) => String(s.payload["text"]));
  assert.ok(lines.some((l) => /Step 1 of 1 confirmed \(already so\): the app is open: page "God's Eye View"/.test(l)), lines.join("\n"));
  assert.equal(turns.length, 0, "no agent turn for an app that is already open");
  assert.ok(sent.some((s) => s.kind === "task.result"));
});

test("a step to open the app on a pane that shows another page is not confirmed by that page", async () => {
  const turns: MissionTurnRequest[] = [];
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  let page = ['page "Example Domain"', 'address "https://example.com/"'];
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    host: { open: async () => ({ pane_id: "p-1" }), close: async () => {} },
    agent: { runTurn: async (req) => (turns.push(req), (page = ['page "God\'s Eye View"', `address "${origin}/"`]), { stop_reason: "end", text: "Opened it. Step done: yes" }) },
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender: { send: async () => {} },
    steps: { look: async () => [...page] },
  });
  const r = new minion.TaskRunner({
    sender: mr.sender({ send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }) }),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "x" }), cancelTurn: async () => {} }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => {},
  });
  mr.install(r);
  await r.assign(task("t1", "mis-1", { instruction: "do the steps", steps_meta: [{ step_no: 1, instruction: "Open God's Eye View", done_when: "the map canvas and the DATA LIBRARY panel show", kind: "once" }] }));
  await r.idle();
  assert.equal(turns.length, 1, "the agent opens it");
  assert.ok(sent.some((s) => s.kind === "task.result"), "then the app's title confirms the step");
});

// ---- (4) a stopped or archived mission's task really ends on the machine ---------------------------------------------------------

function pausedRig() {
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    host: { open: async () => ({ pane_id: "x-128650724-b85548", attached: true }), close: async () => {} },
    agent: { runTurn: async (req) => ({ stop_reason: "end", text: req.task_id === "t1" ? "Tried. Step done: no" : "done" }) },
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender: { send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }) },
    steps: { look: async () => ['button "Live Flights: OFF"'] },
  });
  const r = new minion.TaskRunner({
    sender: mr.sender({ send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }) }),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "x" }), cancelTurn: async () => {} }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => {},
  });
  mr.install(r);
  const stuck = { step_no: 1, instruction: "Turn the Live Flights layer on", done_when: 'the "Live Flights" switch reads ON', kind: "once", way_hint: "agent" };
  const paused = async () => {
    for (let i = 0; i < 200 && !sent.some((s) => s.kind === "task.progress" && /Retry/.test(String(s.payload["text"]))); i++) await new Promise((res) => setTimeout(res, 5));
  };
  return { sent, mr, r, stuck, paused };
}

test("a task.cancel ends a step that waits on the owner, so the machine's next task runs", async () => {
  const { sent, r, stuck, paused } = pausedRig();
  await r.assign(task("t1", "mis-old", { instruction: "do the steps", steps_meta: [stuck] }));
  await paused();
  await r.assign(task("t2", "mis-new")); // queued behind it (one task per agent)
  await r.cancel({ task_id: "t1" });
  await r.idle();
  const ended = sent.find((s) => s.kind === "task.blocked" && s.payload["task_id"] === "t1");
  assert.equal(ended?.payload["block_reason"], "cancelled");
  assert.ok(sent.some((s) => s.kind === "task.result" && s.payload["task_id"] === "t2"), "the live mission's task ran");
});

test("the overlord's word that a mission ended stops its task still running here", async () => {
  const { sent, mr, r, stuck, paused } = pausedRig();
  await r.assign(task("t1", "mis-old", { instruction: "do the steps", steps_meta: [stuck] }));
  await paused();
  await r.assign(task("t2", "mis-new"));
  await mr.endMission("mis-old");
  await r.idle();
  assert.ok(sent.some((s) => s.kind === "task.blocked" && s.payload["task_id"] === "t1"), "the archived mission's task ended");
  assert.ok(sent.some((s) => s.kind === "task.result" && s.payload["task_id"] === "t2"));
  assert.equal(mr.stopTask("t1"), false, "nothing of it is left running");
});
