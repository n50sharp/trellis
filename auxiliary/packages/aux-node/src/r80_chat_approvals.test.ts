// R80 (v0.11.1): the minion's Agent Chat route returns the run, Learn API and terminal approvals as messages, and the
// owner decides them from the message. Real HTTP server, the real ChatApprovals and run approvals of one node.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { createChatApprovals, handleChatApprovalHttp } from "../../mission/src/assist/index.ts";
import { createMinionUi } from "../../mission/src/minionui/index.ts";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { createMinionChat } from "./wire_ui_minion.ts";

const dirs: string[] = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

async function start() {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "r80-chat-"));
  dirs.push(stateDir);
  const ra = createRunApprovals();
  const approvals = createChatApprovals({ runApprovals: ra, decide: async () => undefined });
  const chat = createMinionChat({ turns: async () => ({ turn: async () => ({ stop_reason: "end", text: "ok" }) }), agent: async () => "agent-1", approvals });
  const ui = createMinionUi({ stateDir, join: async () => ({ state: "joined", overlord: "o1" }), login: () => "sam", runApprovals: ra, chat });
  // the same order as minion_pages.ts: the chat approvals route first, then the page routes
  const server = http.createServer((req, res) => {
    void handleChatApprovalHttp(approvals, req, res, () => "sam").then((done) => (done ? true : ui.handle(req, res))).then((done) => done || res.writeHead(404).end());
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const call = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: body === undefined ? {} : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  return { call, ra, approvals, close: () => new Promise<void>((r) => server.close(() => r())) };
}

test("the minion chat route returns run, Learn API and terminal approvals, and they are decided from the chat", async () => {
  const s = await start();
  try {
    const run = s.ra.request({ mission_id: "m1", task_id: "t1", minion: "effibit01", what: "open the price list" });
    const learn = s.ra.request({ mission_id: "m1", task_id: "learn-api:p1:1", minion: "effibit01", what: "learn the Orders API" });
    s.approvals.notice({ request_id: "term-1", state: "pending", pane_id: "terminal", step: 1, kind: "terminal", label: "", summary: "Run in the terminal: ls", wait_ms: 120_000, deadline: Date.now() + 120_000 });

    let msgs = (await s.call("GET", "/mission/api/assist")).body.messages as any[];
    const byId = (id: string) => msgs.find((m) => m.approval?.request_id === id);
    assert.equal(msgs.length, 3, "each approval once");
    assert.equal(byId("run:1").approval.kind, "run");
    assert.equal(byId("run:2").approval.kind, "learn_api");
    assert.equal(byId("term-1").approval.kind, "terminal");
    assert.ok(byId("term-1").approval.expires_at);
    assert.ok(msgs.every((m) => m.role === "agent" && m.approval.state === "pending"));

    assert.equal((await s.call("POST", "/mission/api/assist/approval", { request_id: "run:1", decision: "approve" })).status, 200);
    assert.equal((await s.call("POST", "/mission/api/assist/approval", { request_id: "run:2", decision: "deny" })).status, 200);
    assert.deepEqual([await run.decision, await learn.decision], ["approve", "deny"]);

    msgs = (await s.call("GET", "/mission/api/assist")).body.messages as any[];
    assert.deepEqual([byId("run:1"), byId("run:2")].map((m) => [m.approval.state, m.approval.decided_by]), [["approved", "sam"], ["denied", "sam"]]);
    assert.equal(byId("term-1").approval.state, "pending");
  } finally {
    await s.close();
  }
});
