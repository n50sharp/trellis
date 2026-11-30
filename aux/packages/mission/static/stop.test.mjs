// T127 DOM-free & FakeDocument tests for stop.mjs and stop.css (run through src/ops/stop.static.test.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

test("stop.mjs never uses innerHTML or HTML sinks, and stop.css uses ember tokens without page background", () => {
  const src = readFileSync(new URL("./stop.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.match(src, /\.textContent\b/);

  const css = readFileSync(new URL("./stop.css", import.meta.url), "utf8");
  assert.match(css, /var\(--estop\b/);
  assert.match(css, /var\(--/);
  assert.equal(/\b(?:html|body)[^{]*\{[^}]*\bbackground(?:-color|-image)?\s*:/i.test(css), false);
});

test("state machine transitions idle -> confirm -> stopping -> stopped -> resumed with fake fetch", async () => {
  const calls = [];
  let postDef = null;
  let delDef = null;

  const fetch = (url, init = {}) => {
    if (url === APPROVALS_ROUTE) return Promise.resolve(jsonResponse(200, { cancelled: 0 })); // D41: has its own test below
    calls.push({ url, method: init.method ?? "GET", body: init.body ?? null });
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

  const phases = [];
  const ctrl = createStopController({
    fetch,
    onChange: (st) => phases.push(st.phase),
  });

  assert.equal(ctrl.getState().phase, "idle");
  assert.equal(ctrl.getState().stopped, false);

  ctrl.requestStop();
  assert.equal(ctrl.getState().phase, "confirm");

  ctrl.cancelConfirm();
  assert.equal(ctrl.getState().phase, "idle");
  assert.equal(calls.length, 0);

  ctrl.requestStop();
  assert.equal(ctrl.getState().phase, "confirm");

  const stopPromise = ctrl.confirmStop();
  assert.equal(ctrl.getState().phase, "stopping");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/ops/stop");
  assert.equal(calls[0].method, "POST");
  assert.deepEqual(JSON.parse(calls[0].body), { kill_inflight: true });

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
  await stopPromise;

  assert.equal(ctrl.getState().phase, "stopped");
  assert.equal(ctrl.getState().stopped, true);
  assert.equal(ctrl.getState().by, "human:cheng");
  assert.equal(formatBannerHeadline(ctrl.getState()), "Stopped by human:cheng at 14:02:05");

  ctrl.requestResume();
  assert.equal(ctrl.getState().phase, "confirm_resume");

  const resumePromise = ctrl.confirmResume();
  assert.equal(ctrl.getState().phase, "resuming");
  assert.equal(calls[1].url, "/ops/stop");
  assert.equal(calls[1].method, "DELETE");

  delDef.resolve(
    jsonResponse(200, {
      stopped: false,
      kill_inflight: false,
      local: false,
      nodes: [{ node_id: "n-ryzen", host: "ryzen", sent: true }],
    }),
  );
  await resumePromise;

  assert.equal(ctrl.getState().phase, "resumed");
  assert.equal(ctrl.getState().stopped, false);
  assert.deepEqual(phases, [
    "confirm",
    "idle",
    "confirm",
    "stopping",
    "stopped",
    "confirm_resume",
    "resuming",
    "resumed",
  ]);
});

test("banner lists node errors, shows failed request error text, and polls every 3s while stopped", async () => {
  const doc = new FakeDocument();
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
    if (url === APPROVALS_ROUTE) return jsonResponse(200, { cancelled: 0 }); // D41: has its own test below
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

  const mounted = mountStop(slot, { fetch, setTimer, clearTimer });
  // Wait for initial GET /ops/stop
  await new Promise((r) => setTimeout(r, 0));

  const stopBtn = slot.querySelector("#estop");
  assert.ok(stopBtn);
  assert.equal(stopBtn.textContent, "Stop");
  assert.equal(stopBtn.disabled, false);

  const banner = doc.body.querySelector("#stop-banner");
  assert.ok(banner);
  assert.equal(banner.hidden, true);

  // Tap Stop -> confirm sheet
  stopBtn.click();
  const modal = doc.body.querySelector("#stop-confirm-overlay");
  assert.equal(modal.hidden, false);
  assert.match(modal.textContent, /Stop everything on every machine\?/);
  assert.ok(modal.querySelector(".stop-confirm-btn"));
  assert.ok(modal.querySelector(".stop-cancel-btn"));

  // Confirm Stop -> POST /ops/stop -> banner shows who, when, node errors, and schedules 3s poll
  modal.querySelector(".stop-confirm-btn").click();
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(modal.hidden, true);
  assert.equal(banner.hidden, false);
  assert.equal(stopBtn.disabled, true);
  assert.match(banner.textContent, /Stopped by human:cheng at 14:02:05/);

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
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(banner.hidden, false);
  assert.match(banner.querySelector(".stop-banner-error").textContent, /core resume failed/);

  // Retry resume -> succeeds
  failDelete = false;
  banner.querySelector(".stop-resume-btn").click();
  modal.querySelector(".stop-confirm-resume-btn").click();
  await new Promise((r) => setTimeout(r, 0));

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

  const doc = new FakeDocument();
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
  await new Promise((r) => setTimeout(r, 0));

  slot.querySelector("#estop").click();
  doc.body.querySelector(".stop-confirm-btn").click();
  await new Promise((r) => setTimeout(r, 0));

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
    if (init.method === "POST") return refuse ? jsonResponse(500, { message: "hub unreachable" }) : jsonResponse(200, { stopped: true, by: "human:cheng", at: "2026-11-30T10:00:00Z", local: true, nodes: [] });
    return jsonResponse(200, { stopped: false, nodes: [] });
  };
  assert.equal(APPROVALS_ROUTE, "/mission/api/assist/approval");

  const ctrl = createStopController({ fetch });
  ctrl.requestStop();
  const st = await ctrl.confirmStop();
  assert.equal(st.phase, "stopped");
  assert.deepEqual(calls.map((c) => `${c.method} ${c.url}`), ["POST /ops/stop", `POST ${APPROVALS_ROUTE}`], "the fleet stop first, then the close");
  assert.deepEqual(calls[1].body, { decision: "cancel", all: true });

  // the chat route failing never undoes or hides the Stop
  chatDown = true;
  calls.length = 0;
  const c2 = createStopController({ fetch });
  c2.requestStop();
  const st2 = await c2.confirmStop();
  assert.equal(st2.phase, "stopped");
  assert.equal(st2.error, "");

  // a Stop the hub refused closes nothing
  refuse = true;
  calls.length = 0;
  const c3 = createStopController({ fetch });
  c3.requestStop();
  await c3.confirmStop();
  assert.deepEqual(calls.map((c) => c.url), ["/ops/stop"]);

  // approvalsRoute: null turns it off (a page without Agent Chat)
  refuse = false;
  chatDown = false;
  calls.length = 0;
  const c4 = createStopController({ fetch, approvalsRoute: null });
  c4.requestStop();
  await c4.confirmStop();
  assert.deepEqual(calls.map((c) => c.url), ["/ops/stop"]);
});
