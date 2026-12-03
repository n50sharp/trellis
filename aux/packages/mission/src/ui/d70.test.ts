// D70 (Kheira v1.0.1): Loading the Operation page for a planned mission with an app does not open any app or pane;
// only clicking Start posts /mission/api/<id>/start to start the mission.
import assert from "node:assert/strict";
import { test } from "node:test";

import { FakeDocument } from "../kanban/fakedom.ts";
import { mountOperate } from "../../static/operate.mjs";

const flush = () => new Promise((r) => setTimeout(r, 0));
const settle = (ms = 25) => new Promise((r) => setTimeout(r, ms));
const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

test("D70: loading a planned mission with an app makes zero open-app/pane_open calls until Start is clicked", async () => {
  const doc = new FakeDocument();
  const byId: Record<string, ReturnType<FakeDocument["createElement"]>> = {};
  const add = (tag: string, id: string, cls?: string) => {
    const e = doc.createElement(tag);
    e.id = id;
    if (cls) e.className = cls;
    doc.body.append(e);
    byId[id] = e;
    return e;
  };
  add("select", "mission-picker");
  add("span", "mission-state");
  add("span", "sample-tag");
  add("div", "mode-slot");
  add("div", "goal-check-slot");
  add("input", "show-archived-toggle");
  add("button", "restore-mission-btn");
  add("button", "refresh-missions-btn");
  add("div", "start-bar");
  const startBtn = add("button", "start-mission-btn");
  add("span", "start-state");
  add("span", "start-reason");
  add("button", "continue-mission-btn");
  add("button", "stop-mission-btn");
  add("p", "operate-feedback");
  add("main", "operate-root");
  add("div", "operate-minimized-strip");
  add("select", "pane-picker-main");
  add("select", "pane-picker-second");
  add("span", "learn-slot-main", "learn-slot");
  add("span", "open-app-slot-main", "open-app-slot");
  add("span", "learn-slot-second", "learn-slot");
  add("span", "open-app-slot-second", "open-app-slot");
  add("iframe", "canvas-frame-main");
  add("iframe", "canvas-frame-second");
  add("div", "canvas-empty-main");
  add("div", "canvas-empty-second");

  const mission = {
    mission_id: "m-1",
    objective: "Check app",
    text: "Check app",
    state: "planned",
    mode: "advisor",
    apps: [{ url: "https://app.test", host: "app.test" }],
    created_at: "2026-12-03T00:00:00Z",
  };
  const plan = {
    mission_id: "m-1",
    revision: 1,
    steps: [{ step_no: 1, instruction: "Open https://app.test", assignee: "capability:web", app_origin: "https://app.test" }],
  };

  const calls: Array<{ method: string; url: string; body: unknown }> = [];
  const fetch = async (url: string, init: { method?: string; body?: string } = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });
    if (method === "GET" && url === "/ops/stop") return json(200, { stopped: false });
    if (method === "GET" && url === "/mission/api/approvals") return json(200, { approvals: [] });
    if (method === "GET" && url.includes("/missions") && !url.includes("/missions/")) {
      return json(200, { login: "owner", missions: [mission] });
    }
    if (method === "GET" && url === "/mission/api/missions/m-1") {
      return json(200, { mission, plan });
    }
    if (method === "GET" && url.endsWith("/mode")) return json(200, { mode: "advisor" });
    if (method === "GET" && url.endsWith("/learn/skills")) return json(200, { skills: [], ops: [] });
    if (method === "GET" && url.includes("/machines")) {
      return json(200, { machines: [{ node_id: "n-1", host: "overlord", role: "overlord", online: true }] });
    }
    if (method === "POST" && url === "/mission/api/m-1/start") {
      mission.state = "running";
      return json(200, { mission_id: "m-1", state: "running", task_ids: ["t-1"] });
    }
    return json(200, {});
  };

  const op = mountOperate(doc, {
    fetch: fetch as never,
    EventSource: null,
    location: { search: "?mission=m-1", hash: "" },
    startPollMs: 1,
    statePollMs: 0,
    canvasSetInterval: () => 1,
    canvasClearInterval: () => {},
  });
  await op.ready;
  await flush();
  await settle();

  assert.equal(
    calls.filter((c) => c.method === "POST" && c.url.includes("/open-app")).length,
    0,
    "zero POST .../open-app calls on initial load of planned mission",
  );
  assert.equal(
    calls.filter((c) => c.url.includes("pane_open") || c.url.includes("pane.open")).length,
    0,
    "zero pane_open calls on initial load of planned mission",
  );
  assert.equal(
    calls.filter((c) => c.method === "POST" && c.url.endsWith("/start")).length,
    0,
    "mission has not started before Start is clicked",
  );
  assert.equal(byId["start-state"]!.textContent, "Planned");
  assert.equal(startBtn.disabled, false);

  startBtn.click();
  await flush();
  await settle();

  const starts = calls.filter((c) => c.method === "POST" && c.url === "/mission/api/m-1/start");
  assert.equal(starts.length, 1, "clicking Start posts /mission/api/m-1/start");
  assert.equal(byId["start-state"]!.textContent, "Running");

  op?.close?.();
  op?.destroy?.();
});
