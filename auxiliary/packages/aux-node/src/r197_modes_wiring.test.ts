// R197 (v1.1.1 D16) wiring on the node: the mode the overlord pushes (mission.mode, remote or the main machine's own local
// feed) reaches the runner's gate through wire_trust_minion, and applies from the next step; the minion's approval route
// (POST /mission/api/assist/approval, minion_pages.ts -> assist/approvals.ts handleChatApprovalHttp) takes Change with the
// owner's new step text and Skip for an Apprentice step ask. Real HTTP socket, real runner; fakes only for the core port and pane.
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import * as minion from "../../fleet/src/minion/index.ts";
import { createMissionRunner } from "../../mission/src/runner/index.ts";
import { createRunApprovals, runApprovals, type RunApproval } from "../../mission/src/trust/run_approvals.ts";
import { createChatApprovals, handleChatApprovalHttp } from "../../mission/src/assist/approvals.ts";
import type { FleetCorePort, FleetDelivery } from "./fleet.ts";
import { feedLocalMode, wireTrustMinion } from "./wire_trust_minion.ts";

function fakePort() {
  const cbs: Array<{ kinds: string[]; cb: (d: FleetDelivery) => void }> = [];
  const port = {
    subscribe(kinds: string[], cb: (d: FleetDelivery) => void) {
      cbs.push({ kinds, cb });
      return () => {};
    },
  } as unknown as FleetCorePort;
  const emit = (kind: string, payload: unknown) => cbs.filter((c) => c.kinds.includes(kind)).forEach((c) => c.cb({ envelope: { kind, payload } } as never));
  return { port, emit };
}

const ORIGIN = "http://app.test:4173";
const META = [
  { step_no: 1, instruction: "Click Live Flights", goal: "Live Flights on", done_when: "Changi Airport", kind: "once", way_hint: { skill: "Toggle Live Flights", inputs: {} } },
  { step_no: 2, instruction: "Select filter All", goal: "Filter set to All", done_when: "Changi Airport", kind: "once", way_hint: { skill: "Select filter", inputs: {} } },
  { step_no: 3, instruction: "Show flight details", goal: "Flight details visible", done_when: "Changi Airport", kind: "once", way_hint: { skill: "Show flight details", inputs: {} } },
];

function rig(onSkill: (name: string) => void = () => {}) {
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload }) };
  const mr = createMissionRunner({
    node: "n-local",
    stepPauseMs: 0,
    pauseWaitMs: 40,
    host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] },
    agent: { runTurn: async () => ({ stop_reason: "end", text: "Done." }) },
    allowOrigin: () => true,
    storeBlob: async () => "sha256:w",
    sender,
    steps: {
      runSkill: async (c) => {
        onSkill(c.name);
        return { status: "done", message: "Done." };
      },
      look: async () => ['text "Changi Airport"'],
    },
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:p"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const assign = (task_id: string, mission_id: string, mode: string) =>
    runner.assign({
      task_id,
      run_id: `run-${task_id}`,
      mission_id,
      app_id: "app-1",
      app: { app_id: "app-1", source: "web", origin: ORIGIN, name: "Map" },
      body: JSON.stringify({ mission_id, app_origin: ORIGIN, mode, plan_approved: true, instruction: "3 steps", steps: META.map((m) => m.instruction), steps_meta: META }),
    } as never);
  return { sent, runner, assign };
}

function approveAll(mission_id: string): { seen: RunApproval[]; stop: () => void } {
  const seen: RunApproval[] = [];
  const stop = runApprovals.onChange(() => {
    for (const r of runApprovals.pending(mission_id)) {
      if (seen.includes(r)) continue;
      seen.push(r);
      runApprovals.decide(r.id, "approve", "cheng");
    }
  });
  return { seen, stop };
}

test("R197 wiring: a mission.mode push (Operator -> Apprentice) reaches the runner's gate and applies from the next step", async () => {
  const { port, emit } = fakePort();
  const un = wireTrustMinion({ port, paneController: null, onError: (e) => assert.fail(String(e)) });
  const m = "m-r197-wire";
  emit("mission.mode", { mission_id: m, minion: "n1", mode: "operator", sop_names: [], sop_allow: [], set_by: "overlord", at: "x", seq: 1 });
  assert.equal(runApprovals.modeOf(m), "operator");
  const r = rig((name) => {
    if (name === "Toggle Live Flights") emit("mission.mode", { mission_id: m, minion: "n1", mode: "advisor", sop_names: [], sop_allow: [], set_by: "overlord", at: "y", seq: 2 });
  });
  const a = approveAll(m);
  try {
    await r.assign("t-wire", m, "operator");
    await r.runner.idle();
  } finally {
    a.stop();
    await un();
  }
  assert.deepEqual(a.seen.map((x) => [x.kind, x.step ?? null]), [["start", null], ["step", 2], ["step", 3]]);
  assert.equal(r.sent.find((s) => s.kind === "task.result")?.payload["task_id"], "t-wire");
});

test("R197 wiring: the main machine's own minion (n-local, selfRunner) gets the mode through the local feed", async () => {
  const { port } = fakePort();
  const un = wireTrustMinion({ port, paneController: null, onError: (e) => assert.fail(String(e)), local: true });
  const m = "m-r197-local";
  try {
    feedLocalMode("mission.mode", { mission_id: m, minion: "n-local", mode: "supervisor", sop_names: [], sop_allow: [], set_by: "overlord", at: "x", seq: 1 });
    assert.equal(runApprovals.modeOf(m), "supervisor");
    const r = rig();
    const a = approveAll(m);
    try {
      await r.assign("t-local", m, "advisor"); // a stale stamp: the mode the node learnt later wins
      await r.runner.idle();
    } finally {
      a.stop();
    }
    assert.equal(a.seen.length, 0, "Supervisor: nothing asks on the working machine");
  } finally {
    await un();
  }
});

async function post(port: number, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`http://127.0.0.1:${port}/mission/api/assist/approval`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

test("R197 wiring: the minion approval route takes Change (with the new step text) and Skip for an Apprentice step ask", async () => {
  const ra = createRunApprovals();
  const chat = createChatApprovals({ runApprovals: ra, decide: async () => undefined, timer: () => () => undefined });
  const server = http.createServer((req, res) => void handleChatApprovalHttp(chat, req, res, () => "cheng"));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  try {
    const a = ra.request({ mission_id: "m", task_id: "t1", minion: "n-local", what: "Step 1 of 2: Select filter All", kind: "step", step: 1, steps: 2, step_text: "Select filter All" });
    const bad = await post(port, { request_id: a.approval.id, decision: "change" });
    assert.equal(bad.status, 400, "Change needs the new text");
    const ok = await post(port, { request_id: a.approval.id, decision: "change", note: "Select filter Departures" });
    assert.equal(ok.status, 200);
    assert.equal(ok.json["state"], "changed");
    assert.equal(await a.decision, "edit");
    assert.equal(ra.get(a.approval.id)?.edited_text, "Select filter Departures");
    assert.equal(ra.get(a.approval.id)?.decided_by, "cheng");
    const b = ra.request({ mission_id: "m", task_id: "t1", minion: "n-local", what: "Step 2 of 2: X", kind: "step", step: 2, steps: 2, step_text: "X" });
    assert.equal((await post(port, { request_id: b.approval.id, decision: "skip" })).json["state"], "skipped");
    assert.equal(await b.decision, "skip");
    // Stop on the chat card (cancel) closes a step ask, and its task hears "deny"
    const c = ra.request({ mission_id: "m", task_id: "t2", minion: "n-local", what: "Step 1 of 1: Y", kind: "step", step: 1, steps: 1, step_text: "Y" });
    assert.equal((await post(port, { request_id: c.approval.id, decision: "cancel" })).json["cancelled"], 1);
    assert.equal(await c.decision, "deny");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
