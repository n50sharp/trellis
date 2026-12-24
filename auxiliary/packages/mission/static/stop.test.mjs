// R198-C2 / T127 DOM-free & FakeDocument tests for stop.mjs and stop.css (run through src/ops/stop.static.test.ts).
import assert from "node:assert/strict";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import {
  APPROVALS_ROUTE,
  POLL_INTERVAL_MS,
  createStopController,
  formatBannerHeadline,
  formatNodeEntry,
  mountStop,
} from "./stop.mjs";
import { domStop, mountFloating } from "./floating.mjs";
import { jsonResponse, makeDoc as makeTestDoc, makeFakeWindow, makeMemoryStorage, tick as flushMicrotasks } from "./test-kit.mjs";

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("R198-C2 state machine: requestStop acts at once (idle -> stopping -> stopped) for fleet and mission, then confirm_resume -> resuming -> resumed", async () => {
  // 1) Fleet stop (missionId empty): POST /ops/stop { kill_inflight: true }, resume via DELETE /ops/stop
  const fleetCalls = [];
  let postDef = null;
  let delDef = null;

  const fleetFetch = (url, init = {}) => {
    if (url === APPROVALS_ROUTE) return Promise.resolve(jsonResponse(200, { cancelled: 0 }));
    fleetCalls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : null });
    if (init.method === "POST") {
      postDef = deferred();
      return postDef.promise;
    }
    if (init.method === "DELETE") {
      delDef = deferred();
      return delDef.promise;
    }
    throw new Error(`unexpected fetch ${init.method ?? "GET"} ${url}`);
  };

  const fleetPhases = [];
  const fleetCtrl = createStopController({
    fetch: fleetFetch,
    onChange: (st) => fleetPhases.push(st.phase),
  });

  assert.equal(fleetCtrl.getState().phase, "idle");
  assert.equal(fleetCtrl.getState().stopped, false);

  const fleetStopPromise = fleetCtrl.requestStop();
  assert.equal(fleetCtrl.getState().phase, "stopping");
  assert.equal(fleetPhases.includes("confirm"), false, "no confirm phase on Stop");
  assert.equal(fleetCalls.length, 1);
  assert.equal(fleetCalls[0].url, "/ops/stop");
  assert.equal(fleetCalls[0].method, "POST");
  assert.deepEqual(fleetCalls[0].body, { kill_inflight: true });

  postDef.resolve(
    jsonResponse(200, {
      stopped: true,
      by: "human:cheng",
      at: "2026-11-24T14:02:05Z",
      kill_inflight: true,
      local: true,
      nodes: [{ node_id: "n-ryzen", host: "ryzen", sent: true }],
    }),
  );
  await fleetStopPromise;

  assert.equal(fleetCtrl.getState().phase, "stopped");
  assert.equal(fleetCtrl.getState().stopped, true);
  assert.equal(fleetCtrl.getState().by, "human:cheng");
  assert.equal(formatBannerHeadline(fleetCtrl.getState()), "Stopped by human:cheng at 14:02:05");

  fleetCtrl.requestResume();
  assert.equal(fleetCtrl.getState().phase, "confirm_resume");
  fleetCtrl.cancelConfirm();
  assert.equal(fleetCtrl.getState().phase, "stopped");

  fleetCtrl.requestResume();
  assert.equal(fleetCtrl.getState().phase, "confirm_resume");

  const fleetResumePromise = fleetCtrl.confirmResume();
  assert.equal(fleetCtrl.getState().phase, "resuming");
  assert.equal(fleetCalls[1].url, "/ops/stop");
  assert.equal(fleetCalls[1].method, "DELETE");

  delDef.resolve(
    jsonResponse(200, {
      stopped: false,
      kill_inflight: false,
      local: false,
      nodes: [{ node_id: "n-ryzen", host: "ryzen", sent: true }],
    }),
  );
  await fleetResumePromise;

  assert.equal(fleetCtrl.getState().phase, "resumed");
  assert.equal(fleetCtrl.getState().stopped, false);
  assert.deepEqual(fleetPhases, [
    "stopping",
    "stopped",
    "confirm_resume",
    "stopped",
    "confirm_resume",
    "resuming",
    "resumed",
  ]);
  fleetCtrl.destroy();

  // 2) Mission stop (missionId set): POST /mission/api/<id>/stop {}, resume via POST /mission/api/<id>/rerun
  const missionCalls = [];
  let mStopDef = null;
  let mRerunDef = null;
  const missionFetch = (url, init = {}) => {
    if (url === APPROVALS_ROUTE) return Promise.resolve(jsonResponse(200, { cancelled: 0 }));
    missionCalls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : null });
    if (url === "/mission/api/m-1/stop" && init.method === "POST") {
      mStopDef = deferred();
      return mStopDef.promise;
    }
    if (url === "/mission/api/missions/m-1") return Promise.resolve(jsonResponse(200, { mission: { archived: false } }));
    if (url === "/mission/api/m-1/rerun" && init.method === "POST") {
      mRerunDef = deferred();
      return mRerunDef.promise;
    }
    throw new Error(`unexpected fetch ${init.method ?? "GET"} ${url}`);
  };

  const missionPhases = [];
  const missionCtrl = createStopController({
    fetch: missionFetch,
    missionId: "m-1",
    missionName: "Order printer paper",
    onChange: (st) => missionPhases.push(st.phase),
  });

  const mStopPromise = missionCtrl.requestStop();
  assert.equal(missionCtrl.getState().phase, "stopping");
  assert.equal(missionPhases.includes("confirm"), false);
  assert.equal(missionCalls.length, 1);
  assert.equal(missionCalls[0].method, "POST");
  assert.equal(missionCalls[0].url, "/mission/api/m-1/stop");
  assert.deepEqual(missionCalls[0].body, {});

  mStopDef.resolve(jsonResponse(200, { ok: true, mission_id: "m-1", state: "failed" }));
  await mStopPromise;
  assert.equal(missionCtrl.getState().phase, "stopped");

  missionCtrl.requestResume();
  assert.equal(missionCtrl.getState().phase, "confirm_resume");

  const mResumePromise = missionCtrl.confirmResume();
  assert.equal(missionCtrl.getState().phase, "resuming");
  await flushMicrotasks();
  assert.equal(missionCalls.find((c) => c.url === "/mission/api/m-1/rerun")?.method, "POST");

  mRerunDef.resolve(jsonResponse(200, { ok: true, mission_id: "m-1", state: "running" }));
  await mResumePromise;
  assert.equal(missionCtrl.getState().phase, "resumed");
  assert.equal(missionCtrl.getState().stopped, false);
  missionCtrl.destroy();
});

test("R198-C2: shown mission Stop acts at once, withdraws open approval, shows banner with Resume and Stop everything too", async () => {
  const doc = makeTestDoc();
  const fakeWin = makeFakeWindow();
  const header = doc.createElement("header");
  header.className = "topbar";
  const slot = doc.createElement("div");
  slot.id = "stop-slot";
  header.append(slot);
  doc.body.append(header);

  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, method, body });
    if (method === "GET" && url === "/ops/stop") {
      return jsonResponse(200, { stopped: false, kill_inflight: true, local: false, nodes: [] });
    }
    if (method === "POST" && url === "/mission/api/m-1/stop") {
      return jsonResponse(200, { ok: true, mission_id: "m-1", state: "failed" });
    }
    if (method === "POST" && url === APPROVALS_ROUTE) {
      return jsonResponse(200, { cancelled: 1 });
    }
    if (method === "POST" && url === "/mission/api/m-1/rerun") {
      return jsonResponse(200, { ok: true, mission_id: "m-1", state: "running" });
    }
    throw new Error(`unexpected fetch ${method} ${url}`);
  };

  const mounted = mountStop(slot, { fetch, window: fakeWin });
  await flushMicrotasks();

  fakeWin.dispatchEvent({
    type: "kheira:mission-selected",
    detail: { missionId: "m-1", missionName: "Order printer paper", source: "picker" },
  });

  const stopBtn = slot.querySelector("#estop");
  const modal = doc.body.querySelector("#stop-confirm-overlay");
  const banner = doc.body.querySelector("#stop-banner");
  assert.ok(stopBtn);
  assert.ok(modal);
  assert.ok(banner);

  // Click #estop -> NO confirm modal opens; stops mission at once then cancels open approvals
  stopBtn.click();
  assert.equal(modal.hidden, true, "Stop acts at once without opening #stop-confirm-overlay");
  await flushMicrotasks();

  assert.equal(modal.hidden, true);
  assert.deepEqual(
    calls.filter((c) => c.method === "POST").map((c) => ({ url: c.url, body: c.body })),
    [
      { url: "/mission/api/m-1/stop", body: {} },
      { url: APPROVALS_ROUTE, body: { decision: "cancel", all: true } },
    ],
  );

  assert.equal(banner.hidden, false);
  assert.match(banner.textContent, /Stopped:\s*Order printer paper/);
  assert.match(banner.textContent, /withdrawn/i);

  const resumeBtn = banner.querySelector(".stop-resume-btn");
  const stopAllBtn = banner.querySelector(".stop-all-btn");
  assert.ok(resumeBtn);
  assert.equal(resumeBtn.textContent, "Resume");
  assert.ok(stopAllBtn);
  assert.equal(stopAllBtn.textContent, "Stop everything too");

  // Clicking Resume opens confirm_resume naming the mission and focuses Cancel
  resumeBtn.click();
  assert.equal(modal.hidden, false);
  assert.match(modal.textContent, /Order printer paper/);
  const cancelBtn = modal.querySelector(".stop-cancel-btn");
  assert.ok(cancelBtn);
  assert.equal(doc.activeElement, cancelBtn);

  // Esc cancels confirm_resume without calling /rerun
  modal.dispatch("keydown", { key: "Escape" });
  doc.dispatchDoc("keydown", { key: "Escape" });
  await flushMicrotasks();
  assert.equal(modal.hidden, true);
  assert.equal(banner.hidden, false);
  assert.equal(calls.some((c) => c.url === "/mission/api/m-1/rerun"), false);

  // Resume -> Confirm sends POST /mission/api/m-1/rerun, hides banner, re-enables #estop
  banner.querySelector(".stop-resume-btn").click();
  assert.equal(modal.hidden, false);
  modal.querySelector(".stop-confirm-resume-btn").click();
  await flushMicrotasks();

  assert.equal(calls.some((c) => c.method === "POST" && c.url === "/mission/api/m-1/rerun"), true);
  assert.equal(modal.hidden, true);
  assert.equal(banner.hidden, true);
  assert.equal(stopBtn.disabled, false);

  mounted.destroy();
});

test('R198-C2: "Stop everything too" acts in one tap without a sheet, then Resume clears fleet stop and reruns mission', async () => {
  const doc = makeTestDoc();
  const fakeWin = makeFakeWindow();
  const slot = doc.createElement("div");
  slot.id = "stop-slot";
  doc.body.append(slot);

  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, method, body });
    if (method === "GET" && url === "/ops/stop") {
      return jsonResponse(200, { stopped: false, kill_inflight: true, local: false, nodes: [] });
    }
    if (method === "POST" && url === "/mission/api/m-1/stop") {
      return jsonResponse(200, { ok: true, mission_id: "m-1", state: "failed" });
    }
    if (method === "POST" && url === APPROVALS_ROUTE) {
      return jsonResponse(200, { cancelled: 0 });
    }
    if (method === "POST" && url === "/ops/stop") {
      return jsonResponse(200, {
        stopped: true,
        by: "human:cheng",
        at: "2026-11-24T14:02:05Z",
        kill_inflight: true,
        local: true,
        nodes: [{ node_id: "n1", host: "effibit01", sent: true }],
      });
    }
    if (method === "DELETE" && url === "/ops/stop") {
      return jsonResponse(200, { stopped: false, kill_inflight: false, local: false, nodes: [] });
    }
    if (method === "POST" && url === "/mission/api/m-1/rerun") {
      return jsonResponse(200, { ok: true, mission_id: "m-1", state: "running" });
    }
    throw new Error(`unexpected fetch ${method} ${url}`);
  };

  const mounted = mountStop(slot, { fetch, window: fakeWin });
  await flushMicrotasks();

  fakeWin.dispatchEvent({
    type: "kheira:mission-selected",
    detail: { missionId: "m-1", missionName: "Order printer paper", source: "picker" },
  });

  slot.querySelector("#estop").click();
  await flushMicrotasks();

  const banner = doc.body.querySelector("#stop-banner");
  const modal = doc.body.querySelector("#stop-confirm-overlay");
  const stopAllBtn = banner.querySelector(".stop-all-btn");
  assert.ok(stopAllBtn);

  // One tap on "Stop everything too": NO modal, immediately POST /ops/stop { kill_inflight: true }
  stopAllBtn.click();
  assert.equal(modal.hidden, true, "Stop everything too acts at once with no modal");
  await flushMicrotasks();

  assert.equal(modal.hidden, true);
  assert.equal(
    calls.some((c) => c.method === "POST" && c.url === "/ops/stop" && c.body?.kill_inflight === true),
    true,
  );
  const nodeEls = banner.querySelectorAll(".stop-node");
  assert.equal(nodeEls.length, 1);
  assert.match(nodeEls[0].textContent, /effibit01/);
  const stopAllAfter = banner.querySelector(".stop-all-btn");
  assert.ok(!stopAllAfter || stopAllAfter.hidden, "Stop everything too is hidden once fleet is stopped");

  // Resume -> Confirm sends DELETE /ops/stop and POST /mission/api/m-1/rerun
  banner.querySelector(".stop-resume-btn").click();
  assert.equal(modal.hidden, false);
  modal.querySelector(".stop-confirm-resume-btn").click();
  await flushMicrotasks();

  assert.equal(calls.some((c) => c.method === "DELETE" && c.url === "/ops/stop"), true);
  assert.equal(calls.some((c) => c.method === "POST" && c.url === "/mission/api/m-1/rerun"), true);
  assert.equal(banner.hidden, true);
  assert.equal(slot.querySelector("#estop").disabled, false);

  mounted.destroy();
});

test("R198-C2: no mission shown -> fleet-wide Stop at once, node errors, 3s poll, and Resume confirm", async () => {
  const doc = makeTestDoc();
  const fakeWin = makeFakeWindow();
  const header = doc.createElement("header");
  header.className = "topbar";
  const slot = doc.createElement("div");
  slot.id = "stop-slot";
  header.append(slot);
  doc.body.append(header);

  const timers = [];
  let nextId = 1;
  const setTimer = (fn, ms) => {
    const id = nextId++;
    timers.push({ id, fn, ms, cleared: false });
    return id;
  };
  const clearTimer = (id) => {
    const t = timers.find((x) => x.id === id);
    if (t) t.cleared = true;
  };

  let getCount = 0;
  let failDelete = true;
  const fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    if (url === APPROVALS_ROUTE) return jsonResponse(200, { cancelled: 0 });
    assert.equal(url, "/ops/stop");
    if (method === "GET") {
      getCount++;
      if (getCount === 1) {
        return jsonResponse(200, { stopped: false, kill_inflight: true, local: false, nodes: [] });
      }
      return jsonResponse(200, {
        stopped: true,
        by: "human:cheng",
        at: "2026-11-24T14:02:05Z",
        kill_inflight: true,
        local: true,
        nodes: [
          { node_id: "n1", host: "ryzen", sent: false, error: "offline: dial timeout" },
          { node_id: "n2", host: "linux-2", sent: true },
        ],
      });
    }
    if (method === "POST") {
      return jsonResponse(200, {
        stopped: true,
        by: "human:cheng",
        at: "2026-11-24T14:02:05Z",
        kill_inflight: true,
        local: true,
        nodes: [
          { node_id: "n1", host: "ryzen", sent: false, error: "offline: no route" },
          { node_id: "n2", host: "linux-2", sent: true },
        ],
      });
    }
    if (method === "DELETE") {
      if (failDelete) {
        return jsonResponse(503, { ok: false, error: "E_UNAVAILABLE", message: "core resume failed" });
      }
      return jsonResponse(200, { stopped: false, kill_inflight: false, local: false, nodes: [] });
    }
    throw new Error(`unexpected ${method}`);
  };

  const mounted = mountStop(slot, { fetch, setTimer, clearTimer, window: fakeWin });
  await flushMicrotasks();

  // Select a mission, then switch back to No mission (empty missionId)
  fakeWin.dispatchEvent({
    type: "kheira:mission-selected",
    detail: { missionId: "m-1", missionName: "One", source: "picker" },
  });
  fakeWin.dispatchEvent({
    type: "kheira:mission-selected",
    detail: { missionId: "", source: "picker" },
  });

  const stopBtn = slot.querySelector("#estop");
  const banner = doc.body.querySelector("#stop-banner");
  const modal = doc.body.querySelector("#stop-confirm-overlay");
  assert.equal(stopBtn.textContent, "Stop");
  assert.equal(stopBtn.disabled, false);
  assert.equal(banner.hidden, true);

  // Tap Stop -> fleet-wide POST /ops/stop at once (no modal)
  stopBtn.click();
  assert.equal(modal.hidden, true);
  await flushMicrotasks();

  assert.equal(modal.hidden, true);
  assert.equal(banner.hidden, false);
  assert.equal(stopBtn.disabled, true);
  assert.match(banner.textContent, /Stopped by human:cheng at 14:02:05/);
  const stopAllBtn = banner.querySelector(".stop-all-btn");
  assert.ok(!stopAllBtn || stopAllBtn.hidden, "fleet stop banner has no Stop everything too button");

  const nodeEls = banner.querySelectorAll(".stop-node");
  assert.equal(nodeEls.length, 2);
  assert.match(nodeEls[0].textContent, /ryzen/);
  assert.match(nodeEls[0].textContent, /offline: no route/);
  assert.equal(nodeEls[0].classList.contains("is-error"), true);
  assert.match(nodeEls[1].textContent, /linux-2/);
  assert.match(nodeEls[1].textContent, /sent/);

  // 3s poll scheduled while stopped
  assert.equal(POLL_INTERVAL_MS, 3000);
  const pollTimer = timers.find((t) => !t.cleared && t.ms === 3000);
  assert.ok(pollTimer);
  await pollTimer.fn();
  assert.equal(getCount, 2);
  assert.match(banner.querySelectorAll(".stop-node")[0].textContent, /offline: dial timeout/);

  // Resume with one confirm, first failing so error text appears in banner
  banner.querySelector(".stop-resume-btn").click();
  assert.equal(modal.hidden, false);
  modal.querySelector(".stop-confirm-resume-btn").click();
  await flushMicrotasks();

  assert.equal(banner.hidden, false);
  assert.match(banner.querySelector(".stop-banner-error").textContent, /core resume failed/);

  // Retry resume -> succeeds
  failDelete = false;
  banner.querySelector(".stop-resume-btn").click();
  modal.querySelector(".stop-confirm-resume-btn").click();
  await flushMicrotasks();

  assert.equal(banner.hidden, true);
  assert.equal(stopBtn.disabled, false);

  for (const el of doc.body.all()) assert.equal(el.innerHTMLWrites, 0);
  mounted.destroy();
});

test("failed POST /ops/stop when idle shows its error text in the banner and formatNodeEntry handles variants", async () => {
  assert.deepEqual(formatNodeEntry({ node_id: "n1", host: "ryzen", sent: false, error: "timeout" }), {
    label: "ryzen",
    ok: false,
    isError: true,
    statusText: "timeout",
  });
  assert.deepEqual(formatNodeEntry({ node_id: "n2", host: "", sent: true }), {
    label: "n2",
    ok: true,
    isError: false,
    statusText: "sent",
  });

  const doc = makeTestDoc();
  const slot = doc.createElement("div");
  slot.id = "stop-slot";
  doc.body.append(slot);

  const fetch = async (url, init = {}) => {
    if (url === APPROVALS_ROUTE) throw new Error("a refused Stop must not close any approval request");
    if (init.method === "POST") {
      return jsonResponse(500, { ok: false, error: "E_UNAVAILABLE", message: "hub unreachable" });
    }
    return jsonResponse(200, { stopped: false, kill_inflight: true, local: false, nodes: [] });
  };

  const mounted = mountStop(slot, { fetch });
  await flushMicrotasks();

  slot.querySelector("#estop").click();
  await flushMicrotasks();

  const banner = doc.body.querySelector("#stop-banner");
  assert.equal(banner.hidden, false);
  assert.match(banner.querySelector(".stop-banner-error").textContent, /hub unreachable/);

  banner.querySelector(".stop-error-dismiss").click();
  assert.equal(banner.hidden, true);
  mounted.destroy();
});

test("D41: an accepted Stop closes every approval request still open in Agent Chat; a refused Stop or a failing chat call does not matter", async () => {
  const calls = [];
  let refuse = false;
  let chatDown = false;
  const fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : null });
    if (url === APPROVALS_ROUTE) {
      if (chatDown) throw new Error("chat route unreachable");
      return jsonResponse(200, { cancelled: 2 });
    }
    if (init.method === "POST") {
      return refuse
        ? jsonResponse(500, { message: "hub unreachable" })
        : jsonResponse(200, { stopped: true, by: "human:cheng", at: "2026-11-30T10:00:00Z", local: true, nodes: [] });
    }
    return jsonResponse(200, { stopped: false, nodes: [] });
  };
  assert.equal(APPROVALS_ROUTE, "/mission/api/assist/approval");

  const ctrl = createStopController({ fetch });
  const st = await ctrl.requestStop();
  assert.equal(st.phase, "stopped");
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.url}`),
    ["POST /ops/stop", `POST ${APPROVALS_ROUTE}`],
    "the fleet stop first, then the close",
  );
  assert.deepEqual(calls[1].body, { decision: "cancel", all: true });

  // the chat route failing never undoes or hides the Stop
  chatDown = true;
  calls.length = 0;
  const c2 = createStopController({ fetch });
  const st2 = await c2.requestStop();
  assert.equal(st2.phase, "stopped");
  assert.equal(st2.error, "");

  // a Stop the hub refused closes nothing
  refuse = true;
  calls.length = 0;
  const c3 = createStopController({ fetch });
  await c3.requestStop();
  assert.deepEqual(
    calls.map((c) => c.url),
    ["/ops/stop"],
  );

  // approvalsRoute: null turns it off (a page without Agent Chat)
  refuse = false;
  chatDown = false;
  calls.length = 0;
  const c4 = createStopController({ fetch, approvalsRoute: null });
  await c4.requestStop();
  assert.deepEqual(
    calls.map((c) => c.url),
    ["/ops/stop"],
  );
});

test("K4: setMission with running state clears a mission-only stop so #estop re-enables and banner hides", async () => {
  const doc = makeTestDoc();
  const fakeWin = makeFakeWindow();
  const slot = doc.createElement("div");
  slot.id = "stop-slot";
  doc.body.append(slot);

  const fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    if (method === "GET" && url === "/ops/stop") return jsonResponse(200, { stopped: false, nodes: [] });
    if (method === "POST" && url === "/mission/api/m-1/stop") return jsonResponse(200, { ok: true, mission_id: "m-1", state: "failed" });
    if (method === "POST" && url === APPROVALS_ROUTE) return jsonResponse(200, { cancelled: 0 });
    throw new Error(`unexpected ${method} ${url}`);
  };

  const mounted = mountStop(slot, { fetch, window: fakeWin, missionId: "m-1", missionName: "Watch Changi" });
  await flushMicrotasks();

  const stopBtn = slot.querySelector("#estop");
  const banner = doc.body.querySelector("#stop-banner");
  stopBtn.click();
  await flushMicrotasks();

  assert.equal(stopBtn.disabled, true);
  assert.equal(banner.hidden, false);

  // Mission continued -> setMission with running state clears mission stop
  mounted.setMission("m-1", "Watch Changi", "running");
  assert.equal(stopBtn.disabled, false, "#estop re-enables when mission runs again");
  assert.equal(stopBtn.querySelector(".stop-label").textContent, "Stop");
  assert.equal(banner.hidden, true, "stop banner hides when mission runs again");
  mounted.destroy();
});

test("K4: mounting Stop on a slot that already auto-mounted replaces it cleanly with one #estop and one #stop-banner", async () => {
  const doc = makeTestDoc();
  const fakeWin = makeFakeWindow();
  const slot = doc.createElement("div");
  slot.id = "stop-slot";
  doc.body.append(slot);

  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    calls.push({ method, url });
    if (method === "GET" && url === "/ops/stop") return jsonResponse(200, { stopped: false, nodes: [] });
    if (method === "POST" && url === "/mission/api/m-1/stop") return jsonResponse(200, { ok: true, mission_id: "m-1", state: "failed" });
    if (method === "POST" && url === APPROVALS_ROUTE) return jsonResponse(200, { cancelled: 0 });
    throw new Error(`unexpected ${method} ${url}`);
  };

  mountStop(slot, { doc, fetch, autoRefresh: false });
  const mounted = mountStop(slot, { doc, window: fakeWin, fetch, missionId: "m-1", missionName: "Changi", autoRefresh: false });

  assert.equal(doc.body.querySelectorAll("#estop").length, 1, "one #estop");
  assert.equal(doc.body.querySelectorAll("#stop-banner").length, 1, "one #stop-banner");
  slot.querySelector("#estop").click();
  await flushMicrotasks();
  assert.equal(calls.some((c) => c.method === "POST" && c.url === "/mission/api/m-1/stop"), true);
  mounted.destroy();
});

// K14: the stopped banner's three choices (Resume, Cancel mission, Lift stop only)

const DEL = "DELETE /ops/stop";
const GET_STOP = "GET /ops/stop";
const GET_MISSION = "GET /mission/api/missions/m-1";
const ARCHIVE = "POST /mission/api/missions/m-1/archive";
const RERUN = "POST /mission/api/m-1/rerun";

async function settle() {
  for (let i = 0; i < 5; i++) await flushMicrotasks();
}

/**
 * A mounted Stop with mission m-1 stopped (fleet: true also taps "Stop everything too"; mission: false is a fleet stop
 * with no mission shown). `server` is the fake hub: change it to archive/delete the mission or make a call fail.
 */
async function stoppedPage({ fleet = false, mission = true } = {}) {
  const server = { fleet: false, mission: "live", failDelete: "", failArchive: "", failRerun: "" };
  const calls = [];
  const status = () => jsonResponse(200, { stopped: server.fleet, by: "owner", at: "2026-11-24T14:02:05Z", nodes: [] });
  const fail = (message) => jsonResponse(503, { ok: false, message });
  const ok = () => jsonResponse(200, { ok: true });
  const routes = {
    "GET /ops/stop": status,
    "POST /ops/stop": () => ((server.fleet = true), status()),
    [DEL]: () => (server.failDelete ? fail(server.failDelete) : ((server.fleet = false), status())),
    [`POST ${APPROVALS_ROUTE}`]: () => jsonResponse(200, { cancelled: 0 }),
    "POST /mission/api/m-1/stop": ok,
    [GET_MISSION]: () =>
      server.mission === "gone"
        ? jsonResponse(404, { error: { code: "E_NOT_FOUND", message: "not found" } })
        : jsonResponse(200, { mission: { archived: server.mission === "archived" } }),
    [ARCHIVE]: () => (server.failArchive ? fail(server.failArchive) : ok()),
    [RERUN]: () => (server.failRerun ? fail(server.failRerun) : ok()),
  };
  const bodies = {};
  const fetch = async (url, init = {}) => {
    const key = `${init.method ?? "GET"} ${url}`;
    calls.push(key);
    if (init.body) bodies[key] = JSON.parse(init.body);
    if (!routes[key]) throw new Error(`unexpected fetch ${key}`);
    return routes[key]();
  };

  const timers = new Map();
  let nextTimer = 1;
  const setTimer = (fn, ms) => (timers.set(nextTimer, { fn, ms }), nextTimer++);
  const clearTimer = (id) => timers.delete(id);
  const poll = async () => {
    const due = [...timers].find(([, t]) => t.ms === POLL_INTERVAL_MS);
    assert.ok(due, "a 3 s poll is scheduled");
    timers.delete(due[0]);
    await due[1].fn();
    await settle();
  };

  const doc = makeTestDoc();
  const win = makeFakeWindow();
  const slot = doc.createElement("div");
  slot.id = "stop-slot";
  doc.body.append(slot);
  const mounted = mountStop(slot, { fetch, setTimer, clearTimer, window: win });
  await settle();
  if (mission) mounted.setMission("m-1", "Order printer paper");
  slot.querySelector("#estop").click();
  await settle();
  const banner = doc.body.querySelector("#stop-banner");
  if (fleet && mission) {
    banner.querySelector(".stop-all-btn").click();
    await settle();
  }
  calls.length = 0;
  win.dispatched.length = 0;

  const q = (sel) => banner.querySelector(sel);
  const tap = async (sel) => {
    assert.ok(q(sel), `banner has ${sel}`);
    q(sel).click();
    await settle();
  };
  const modal = doc.body.querySelector("#stop-confirm-overlay");
  const resume = async () => {
    await tap(".stop-resume-btn");
    modal.querySelector(".stop-confirm-resume-btn").click();
    await settle();
  };
  const estop = slot.querySelector("#estop");
  return { doc, win, mounted, server, calls, bodies, banner, modal, estop, q, tap, resume, poll };
}

test("stop banner: Resume, Cancel mission and Lift stop only all work; archiving the mission clears the banner's mission", async () => {
  for (const fleet of [false, true]) {
    // the choices, and Resume still asks first
    let p = await stoppedPage({ fleet });
    assert.equal(p.q(".stop-resume-btn")?.textContent, "Resume");
    assert.equal(p.q(".stop-cancel-mission-btn")?.textContent, "Cancel mission");
    assert.equal(p.q(".stop-lift-btn")?.textContent, "Lift stop only");
    assert.equal(Boolean(p.q(".stop-all-btn")), !fleet);
    await p.tap(".stop-resume-btn");
    assert.equal(p.modal.hidden, false);
    assert.deepEqual(p.calls, []);
    p.mounted.destroy();

    // Cancel mission: one tap, no sheet, no rerun
    p = await stoppedPage({ fleet });
    await p.tap(".stop-cancel-mission-btn");
    assert.equal(p.modal.hidden, true);
    // DELETE also resumes minions stopped by hand: a mission-only stop only asks, and never lifts a fleet that runs
    assert.deepEqual(p.calls, [fleet ? DEL : GET_STOP, GET_MISSION, ARCHIVE]);
    assert.deepEqual(p.bodies[ARCHIVE], {});
    assert.equal(p.banner.hidden, true);
    assert.equal(p.estop.disabled, false);
    assert.deepEqual(
      p.win.dispatched.filter((e) => e.type === "kheira:mission-stopped").map((e) => e.detail),
      [{ missionId: "m-1" }],
    );
    p.mounted.destroy();

    // Lift stop only: one request and nothing else
    p = await stoppedPage({ fleet });
    await p.tap(".stop-lift-btn");
    assert.deepEqual(p.calls, [fleet ? DEL : GET_STOP]);
    assert.equal(p.banner.hidden, true);
    assert.equal(p.estop.disabled, false);
    p.mounted.destroy();
  }
});

test("K14: a fleet stop the page has not heard of yet is found and lifted by Cancel mission and Lift stop only", async () => {
  for (const [sel, expected] of [
    [".stop-cancel-mission-btn", [GET_STOP, DEL, GET_MISSION, ARCHIVE]],
    [".stop-lift-btn", [GET_STOP, DEL]],
  ]) {
    const p = await stoppedPage();
    p.server.fleet = true; // stopped elsewhere, before the next poll
    await p.tap(sel);
    assert.deepEqual(p.calls, expected);
    assert.equal(p.banner.hidden, true);
    assert.equal(p.estop.disabled, false);
    p.mounted.destroy();
  }
});

test("K14: the 3 s poll drops an archived or deleted mission from the banner", async () => {
  for (const gone of ["archived", "gone"]) {
    let p = await stoppedPage();
    await p.poll();
    assert.equal(p.banner.hidden, false, "a mission that is still there stays");
    p.server.mission = gone;
    await p.poll();
    assert.equal(p.banner.hidden, true, `mission-only stop, mission ${gone}`);
    assert.equal(p.estop.disabled, false);
    p.mounted.destroy();

    p = await stoppedPage({ fleet: true });
    p.server.mission = gone;
    await p.poll();
    assert.equal(p.banner.hidden, false, "the fleet stop stays");
    assert.match(p.banner.textContent, /Stopped by owner/);
    assert.ok(p.q(".stop-resume-btn"));
    assert.equal(p.q(".stop-cancel-mission-btn"), null);
    assert.equal(p.q(".stop-lift-btn"), null);
    p.mounted.destroy();
  }
});

test("K14: Resume right after archiving lifts the fleet stop and never reruns", async () => {
  for (const [fleet, gone] of [[false, "archived"], [true, "gone"]]) {
    const p = await stoppedPage({ fleet });
    p.server.mission = gone;
    await p.resume();
    assert.equal(p.calls.includes(RERUN), false, `no rerun of an ${gone} mission`);
    assert.equal(p.calls.includes(DEL), fleet);
    assert.equal(p.banner.hidden, true);
    assert.equal(p.estop.disabled, false);
    p.mounted.destroy();
  }
});

test("K14: a failed rerun, archive or lift keeps the banner and says what happened", async () => {
  const msg = "planner_unavailable: emergency stop is active";
  for (const fleet of [true, false]) {
    const p = await stoppedPage({ fleet });
    p.server.failRerun = msg;
    await p.resume();
    const text = `${fleet ? "The stop is lifted, but the mission" : "The mission"} did not start again: ${msg}`;
    assert.equal(p.q(".stop-error-text")?.textContent, text);
    await p.poll();
    assert.equal(p.q(".stop-error-text")?.textContent, text, "the message survives the next poll");
    for (const sel of [".stop-resume-btn", ".stop-cancel-mission-btn", ".stop-lift-btn"]) assert.ok(p.q(sel), sel);
    p.mounted.destroy();
  }

  let p = await stoppedPage({ fleet: true });
  p.server.failArchive = "mission is busy";
  await p.tap(".stop-cancel-mission-btn");
  assert.equal(p.banner.hidden, false);
  assert.equal(p.q(".stop-error-text")?.textContent, "The stop is lifted, but the mission was not cancelled: mission is busy");
  p.mounted.destroy();

  // a mission-only stop lifted nothing, so the message does not claim it did
  p = await stoppedPage();
  p.server.failArchive = "mission is busy";
  await p.tap(".stop-cancel-mission-btn");
  assert.equal(p.banner.hidden, false);
  assert.equal(p.q(".stop-error-text")?.textContent, "The mission was not cancelled: mission is busy");
  p.mounted.destroy();

  p = await stoppedPage({ fleet: true });
  p.server.failDelete = "core resume failed";
  await p.tap(".stop-cancel-mission-btn");
  assert.deepEqual(p.calls, [DEL]);
  assert.equal(p.banner.hidden, false);
  assert.match(p.q(".stop-error-text")?.textContent ?? "", /core resume failed/);
  p.mounted.destroy();
});

test("K14: floating mode offers Cancel mission and Lift stop only when the banner does", async () => {
  const float = (p) => {
    const panel = p.doc.createElement("aside");
    p.doc.body.append(panel);
    const handle = mountFloating(p.doc, { panel, window: p.win, storage: makeMemoryStorage(), every: null });
    return { handle, btn: (cls) => panel.querySelector(cls) };
  };

  let p = await stoppedPage();
  let f = float(p);
  assert.equal(domStop(p.doc).state().canCancel, true);
  assert.equal(f.btn(".float-cancel-mission-btn")?.textContent, "Cancel mission");
  assert.equal(f.btn(".float-lift-btn")?.textContent, "Lift stop only");
  assert.equal(f.btn(".float-cancel-mission-btn").hidden, false);
  assert.equal(f.btn(".float-lift-btn").hidden, false);
  f.btn(".float-cancel-mission-btn").click();
  await settle();
  assert.equal(p.calls.includes(ARCHIVE), true);
  f.handle.destroy();
  p.mounted.destroy();

  p = await stoppedPage();
  domStop(p.doc).liftOnly();
  await settle();
  assert.deepEqual(p.calls, [GET_STOP]);
  p.mounted.destroy();

  p = await stoppedPage();
  domStop(p.doc).cancelMission();
  await settle();
  assert.equal(p.calls.includes(ARCHIVE), true);
  p.mounted.destroy();

  // a fleet stop with no stopped mission has neither
  p = await stoppedPage({ mission: false });
  f = float(p);
  assert.equal(p.banner.hidden, false);
  assert.equal(p.q(".stop-cancel-mission-btn"), null);
  assert.equal(p.q(".stop-lift-btn"), null);
  assert.equal(Boolean(domStop(p.doc).state().canCancel), false);
  assert.equal(f.btn(".float-cancel-mission-btn")?.hidden, true);
  assert.equal(f.btn(".float-lift-btn")?.hidden, true);
  f.handle.destroy();
  p.mounted.destroy();
});
