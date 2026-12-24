// K4 reproduction + regression tests for operate-startbar.mjs, operate.mjs, and stop.mjs
// (bridged by src/ui/operate_startbar.static.test.ts).
import assert from "node:assert/strict";
import { test } from "node:test";

import { mountOperate, startAvailability } from "./operate.mjs";
import { mountStop } from "./stop.mjs";
import { makeFakeFetch, makeFakeWindow, makeMemoryStorage, makeOperateDom, tick } from "./test-kit.mjs";

/** Operate DOM matching operate.html's button mission-picker + New mission link. */
function makeStartBarOperateDom() {
  const doc = makeOperateDom();
  doc.querySelector = (sel) => doc.body.querySelector(sel);
  doc.querySelectorAll = (sel) => doc.body.querySelectorAll(sel);
  const oldPicker = doc.getElementById("mission-picker");
  const parent = oldPicker.parentNode;
  const selectWrap = doc.createElement("div");
  selectWrap.id = "mission-select";
  const btn = doc.createElement("button");
  btn.id = "mission-picker";
  btn.type = "button";
  const nameSpan = doc.createElement("span");
  nameSpan.id = "mission-select-name";
  nameSpan.className = "mission-select-name";
  btn.append(nameSpan);
  const list = doc.createElement("div");
  list.id = "mission-list";
  list.hidden = true;
  selectWrap.append(btn, list);
  parent.replaceChildren(
    ...parent.children.map((c) => (c === oldPicker ? selectWrap : c)),
  );
  const startBar = doc.getElementById("start-bar");
  const newBtn = doc.createElement("a");
  newBtn.id = "canvas-new-mission-btn";
  newBtn.className = "btn btn-small";
  newBtn.href = "./mission-setup.html?new=1";
  newBtn.hidden = true;
  newBtn.textContent = "New mission";
  startBar.append(newBtn);
  const noMissionMain = doc.createElement("div");
  noMissionMain.id = "canvas-no-mission-main";
  noMissionMain.hidden = true;
  doc.getElementById("canvas-main").append(noMissionMain);
  return doc;
}

test("K4 repro (a): startAvailability allows Stop whenever a mission is running or blocked (incl. approval and missing block), not judging", () => {
  assert.equal(startAvailability({ mission_id: "m1", state: "running" }).canStop, true);
  assert.equal(startAvailability({ mission_id: "m1", state: "blocked", block: { kind: "question", text: "Retry?", task_id: "t1", node: "ryzen", step: 2, steps: 4 } }).canStop, true);
  assert.equal(startAvailability({ mission_id: "m1", state: "blocked", block: { kind: "cap", text: "Ran out of time", task_id: "t1", node: "ryzen", step: 2, steps: 4 } }).canStop, true);
  assert.equal(startAvailability({ mission_id: "m1", state: "blocked", block: { kind: "approval", text: "Approve?", task_id: "t1", node: "ryzen", step: 1, steps: 4 } }).canStop, true, "approval-blocked mission must be stoppable");
  assert.equal(startAvailability({ mission_id: "m1", state: "blocked" }).canStop, true, "blocked mission without block detail must still be stoppable");
  assert.equal(Boolean(startAvailability({ mission_id: "m1", state: "judging" }).canStop), false);
});

test("K4 repro (a): boot without ?mission= sets #estop's target to the selected running mission, and switching via selectMission updates #estop", async () => {
  const doc = makeStartBarOperateDom();
  const fakeWin = makeFakeWindow({ location: { search: "", hash: "", origin: "http://localhost:8080" } });
  const missions = [
    { mission_id: "m-1", objective: "Watch Changi", state: "running" },
    { mission_id: "m-2", objective: "Watch harbour", state: "blocked", block: { kind: "approval", text: "Approve?", task_id: "t-2", node: "ryzen", step: 1, steps: 3 } },
  ];
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "cheng", missions } }),
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false, nodes: [] } }),
    "POST /mission/api/selected": () => ({ status: 200, body: { ok: true } }),
    "POST /mission/api/m-1/stop": () => ({ status: 200, body: { ok: true, mission_id: "m-1", state: "failed" } }),
    "POST /mission/api/m-2/stop": () => ({ status: 200, body: { ok: true, mission_id: "m-2", state: "failed" } }),
    "POST /mission/api/assist/approval": () => ({ status: 200, body: { cancelled: 0 } }),
  }, { anyGet: true });

  // Simulate browser module-load auto-mount on #stop-slot before mountOperate runs
  const slot = doc.getElementById("stop-slot");
  mountStop(slot, { doc, window: fakeWin, fetch, autoRefresh: false });
  assert.ok(slot.querySelector("#estop"), "#estop is present even before mountOperate");

  const op = mountOperate(doc, {
    fetch,
    EventSource: null,
    sessionStorage: makeMemoryStorage(),
    location: { search: "", hash: "" },
    window: fakeWin,
    statePollMs: 0,
    canvasPollMs: 0,
    minionListMs: 0,
    feedSetInterval: () => 0,
    feedClearInterval: () => {},
  });
  await op.ready;

  assert.equal(doc.querySelectorAll("#estop").length, 1, "still only one #estop");
  const stopBtn = doc.querySelector("#estop");
  assert.ok(stopBtn && !stopBtn.hidden && !stopBtn.disabled);

  // Clicking #estop on initial boot without ?mission= must stop m-1, NOT /ops/stop fleet-wide
  stopBtn.click();
  await tick();
  await tick();
  assert.equal(calls.some((c) => c.method === "POST" && c.url === "/mission/api/m-1/stop"), true, "initial #estop stops selected mission m-1");
  assert.equal(calls.some((c) => c.method === "POST" && c.url === "/ops/stop"), false, "initial #estop must not fall back to fleet /ops/stop");

  // Switching to m-2 (approval-blocked) via selectMission re-enables #estop and targets m-2
  calls.length = 0;
  await op.selectMission("m-2");
  assert.equal(doc.querySelector("#estop").disabled, false, "#estop enabled for newly selected blocked mission");
  doc.querySelector("#estop").click();
  await tick();
  await tick();
  assert.equal(calls.some((c) => c.method === "POST" && c.url === "/mission/api/m-2/stop"), true, "#estop stops m-2 after selectMission");
  op.close();
});

test("K4 repro (a): just after Start + plan approval (kheira:chat-needs-you), page reloads state to Running and allows Stop immediately", async () => {
  const doc = makeStartBarOperateDom();
  const docListeners = new Map();
  doc.addEventListener = (type, fn) => {
    if (!docListeners.has(type)) docListeners.set(type, new Set());
    docListeners.get(type).add(fn);
  };
  doc.removeEventListener = (type, fn) => docListeners.get(type)?.delete(fn);
  doc.dispatchEvent = (ev) => {
    for (const fn of docListeners.get(ev.type) ?? []) fn(ev);
    return true;
  };
  const fakeWin = makeFakeWindow({ location: { search: "?mission=m-1", hash: "", origin: "http://localhost:8080" } });
  const mission = { mission_id: "m-1", objective: "Changi", state: "planned" };
  const { fetch } = makeFakeFetch({
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "cheng", missions: [{ ...mission }] } }),
    "GET /mission/api/missions/m-1": () => ({ status: 200, body: { mission: { ...mission } } }),
    "POST /mission/api/m-1/start": () => ({ status: 200, body: { mission_id: "m-1", state: "planned", task_ids: [], awaiting_plan_approval: true } }),
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false, nodes: [] } }),
  }, { anyGet: true });

  const op = mountOperate(doc, {
    fetch,
    EventSource: null,
    sessionStorage: makeMemoryStorage(),
    location: { search: "?mission=m-1", hash: "" },
    window: fakeWin,
    statePollMs: 0,
    canvasPollMs: 0,
    minionListMs: 0,
    feedSetInterval: () => 0,
    feedClearInterval: () => {},
  });
  await op.ready;

  assert.equal(await op.startSelectedMission(), true);
  assert.equal(op.state().selectedMission.state, "planned");

  // Owner approves plan in Agent Chat -> server moves mission to running, assist-panel emits kheira:chat-needs-you (count: 0)
  mission.state = "running";
  doc.dispatchEvent({ type: "kheira:chat-needs-you", detail: { count: 0, text: "" } });
  await tick();
  await tick();

  assert.equal(op.state().selectedMission.state, "running");
  assert.equal(startAvailability(op.state().selectedMission).canStop, true);
  assert.equal(doc.getElementById("start-state").textContent, "Running");
  assert.equal(doc.querySelector("#estop").disabled, false);
  op.close();
});

test("K4 repro (b): a stopped mission offers Continue with a one-line hint and posts /continue; a really failed mission keeps New mission", async () => {
  const stoppedMission = {
    mission_id: "m-stop",
    objective: "Watch Changi",
    state: "failed",
    stopped: true,
    state_reason: "stopped by cheng: the mission was stopped while it was running",
    block: { kind: "error", text: "stopped by cheng: the mission was stopped while it was running", task_id: "t-1", node: "ryzen", step: 2, steps: 5 },
  };
  const availStopped = startAvailability(stoppedMission);
  assert.equal(availStopped.word, "Stopped");
  assert.equal(availStopped.canStart, false);
  assert.equal(availStopped.canContinue, true, "stopped mission can Continue");
  assert.equal(availStopped.continueHint, "Runs again on ryzen from step 2 with a fresh time limit");

  const realFailed = { mission_id: "m-fail", objective: "Broken", state: "failed", state_reason: "Objective not met." };
  const availFailed = startAvailability(realFailed);
  assert.equal(availFailed.word, "Failed");
  assert.equal(Boolean(availFailed.canContinue), false);
  assert.match(availFailed.reason, /new mission/i);

  const doc = makeStartBarOperateDom();
  const fakeWin = makeFakeWindow({ location: { search: "", hash: "", origin: "http://localhost:8080" } });
  const missions = [
    { mission_id: "m-stop", objective: "Watch Changi", state: "running" },
    realFailed,
  ];
  const calls = [];
  const { fetch } = makeFakeFetch({
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "cheng", missions: missions.map((m) => ({ ...m })) } }),
    "GET /mission/api/missions/m-stop": () => ({ status: 200, body: { mission: { ...missions[0] } } }),
    "GET /mission/api/missions/m-fail": () => ({ status: 200, body: { mission: { ...missions[1] } } }),
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false, nodes: [] } }),
    "POST /mission/api/m-stop/stop": () => {
      calls.push("stop");
      missions[0] = { ...stoppedMission };
      return { status: 200, body: { mission_id: "m-stop", state: "failed", reason: stoppedMission.state_reason } };
    },
    "POST /mission/api/assist/approval": () => ({ status: 200, body: { cancelled: 0 } }),
    "POST /mission/api/m-stop/continue": () => {
      calls.push("continue");
      missions[0] = { mission_id: "m-stop", objective: "Watch Changi", state: "running" };
      return { status: 200, body: { mission_id: "m-stop", state: "running", task_id: "t-2", node: "ryzen", step: 2, steps: 5 } };
    },
  }, { anyGet: true });

  const op = mountOperate(doc, {
    fetch,
    EventSource: null,
    sessionStorage: makeMemoryStorage(),
    location: { search: "", hash: "" },
    window: fakeWin,
    statePollMs: 0,
    canvasPollMs: 0,
    minionListMs: 0,
    feedSetInterval: () => 0,
    feedClearInterval: () => {},
  });
  await op.ready;

  // Stop the running mission via #estop
  doc.querySelector("#estop").click();
  await tick();
  await tick();
  await tick();

  assert.deepEqual(calls, ["stop"]);
  const contBtn = doc.getElementById("continue-mission-btn");
  const newBtn = doc.getElementById("canvas-new-mission-btn");
  assert.equal(contBtn.hidden, false, "Continue is visible after stopping");
  assert.equal(contBtn.getAttribute("title"), "Runs again on ryzen from step 2 with a fresh time limit");
  assert.equal(newBtn.hidden, true, "New mission stays hidden while Continue is offered");

  // Click Continue -> posts /continue, moves mission back to Running, clears Stop banner & re-enables #estop
  contBtn.click();
  await tick();
  await tick();
  await tick();

  assert.deepEqual(calls, ["stop", "continue"]);
  assert.equal(doc.getElementById("start-state").textContent, "Running");
  assert.equal(contBtn.hidden, true);
  assert.equal(doc.querySelector("#estop").disabled, false, "#estop re-enabled once mission continues");
  assert.equal(doc.querySelector("#stop-banner").hidden, true, "stop banner hides once mission continues");

  // Really failed mission still shows New mission, no Continue
  await op.selectMission("m-fail");
  assert.equal(contBtn.hidden, true);
  assert.equal(newBtn.hidden, false);
  assert.match(doc.getElementById("start-reason").textContent, /new mission/i);
  op.close();
});
