// D42 (v0.11.1): the minion's own Stop. POST /ops/stop on the minion server answers 2xx and calls AgentControl.stopAll:
// every open approval request in the chat is closed and every action that waits on one ends with the owner's Stop (a pane
// action) or a Deny (a terminal OK watcher), not with a timeout.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { PaneController } from "../../pane/src/index.ts";
import { fakeCore } from "../../pane/src/controller/fake.ts";
import { createAgentControl } from "./agent_control.ts";
import { startMinionPages } from "./minion_pages.ts";

const pending = (id: string) => ({ request_id: id, state: "pending" as const, pane_id: "p-1", step: 1, kind: "click", label: 'link "Agents"', summary: 'Clicked link "Agents"', wait_ms: 900_000, deadline: Date.now() + 900_000 });

async function server(control = createAgentControl()) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "d42stop-"));
  const h = await startMinionPages({ stateDir, port: 0, join: async () => ({ state: "joined" }), login: () => "sam", approvals: control.approvals, stopAll: control.stopAll });
  const base = `http://127.0.0.1:${h.port}`;
  const stop = (headers: Record<string, string> = {}) => fetch(`${base}/ops/stop`, { method: "POST", headers });
  const states = async () => control.approvals.messages().map((m) => m.approval.state);
  const close = async () => {
    await h.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  };
  return { control, stop, states, close };
}

test("D42: POST /ops/stop on the minion server answers 2xx and closes the pending approval in the chat", async () => {
  const s = await server();
  try {
    s.control.onApprovalNotice("w", pending("req-1"));
    assert.deepEqual(await s.states(), ["pending"]);
    const r = await s.stop();
    assert.ok(r.status >= 200 && r.status < 300, `status ${r.status}`);
    assert.deepEqual(await s.states(), ["cancelled"]);
  } finally {
    await s.close();
  }
});

test("D42: Stop wakes a waiting terminal OK watcher with a Deny", async () => {
  const s = await server();
  try {
    s.control.onApprovalNotice("w", pending("req-2"));
    const w = s.control.localDecisions.watch("req-2");
    assert.equal((await s.stop()).status, 200);
    assert.equal(await Promise.race([w.done, new Promise((r) => setTimeout(() => r("still waiting"), 1_000))]), "deny");
  } finally {
    await s.close();
  }
});

test("D42: Stop ends a waiting pane action at once with approval_stopped, not with a timeout; nothing runs", async () => {
  const core = fakeCore({ decision: "never" });
  const control = createAgentControl();
  const ctl = new PaneController({ api: core.api, ownerTurns: control.ownerTurns, localDecisions: control.localDecisions, onApprovalNotice: control.onApprovalNotice, approvalWaitMs: 30_000 });
  ctl.setModeGate(() => ({ decision: "confirm", rule: "operator_rule", mode: "operator" }));
  const res = await ctl.open({ agentId: "w", sessionId: "s-1", url: "https://shop.example/orders", stamp: { mission_id: "m-1", task_id: "t-1" } });
  const id = res.pane.pane_id;
  const ref = (await ctl.get(id)!.actor.driver.snapshot()).refs.find((x) => x.name === "View order")!.ref;
  const s = await server(control);
  try {
    const run = ctl.act(id, "w", { kind: "click", ref });
    for (let i = 0; i < 100 && !(await s.states()).includes("pending"); i++) await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(await s.states(), ["pending"]);
    const t0 = Date.now();
    assert.equal((await s.stop()).status, 200);
    const out = await run;
    assert.equal(out.ok, false);
    assert.equal(out.error?.code, "approval_stopped", JSON.stringify(out));
    assert.ok(Date.now() - t0 < 1_000, "the action did not wait for its approval wait");
    assert.ok(!core.sink.log.includes("cdp:Input.dispatchMouseEvent:mousePressed"), "the click never ran");
  } finally {
    await s.close();
  }
});

test("D42: Stop with nothing waiting is still a 2xx", async () => {
  const s = await server();
  try {
    assert.equal((await s.stop()).status, 200);
  } finally {
    await s.close();
  }
});

test("D42: a foreign Origin may not Stop", async () => {
  const s = await server();
  try {
    s.control.onApprovalNotice("w", pending("req-3"));
    assert.equal((await s.stop({ Origin: "http://evil.example" })).status, 403);
    assert.deepEqual(await s.states(), ["pending"]);
  } finally {
    await s.close();
  }
});
