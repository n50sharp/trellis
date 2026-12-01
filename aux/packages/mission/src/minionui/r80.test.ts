// R80 (v0.11.1): the minion page's Agent Chat history carries the Apprentice run approval and the Learn API approval,
// and the owner decides them from the chat message (no separate panel).
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { createMinionUi } from "./index.ts";
import { createRunApprovals } from "../trust/run_approvals.ts";

const dirs: string[] = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

async function start(ra = createRunApprovals(), withChat = false) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "minionui-r80-"));
  dirs.push(stateDir);
  const chat = withChat
    ? { history: () => [{ msg_id: "c0", role: "agent" as const, text: "hello", at: "2026-11-30T09:00:00.000Z" }], ask: async () => "ok" }
    : null;
  const ui = createMinionUi({ stateDir, join: async () => ({ state: "joined", overlord: "o1" }), login: () => "sam", runApprovals: ra, chat });
  const server = http.createServer((req, res) => void ui.handle(req, res).then((ok) => ok || res.writeHead(404).end()));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const call = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: body === undefined ? {} : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  return { call, ra, close: () => new Promise<void>((r) => server.close(() => r())) };
}

test("a run approval and a Learn API approval are in the chat history and are decided from it", async () => {
  const s = await start();
  try {
    const run = s.ra.request({ mission_id: "m1", task_id: "t1", minion: "effibit01", what: "open the price list" });
    const learn = s.ra.request({ mission_id: "m1", task_id: "learn-api:p1:1", minion: "effibit01", what: "learn the Orders API" });
    let msgs = (await s.call("GET", "/mission/api/assist")).body.messages as any[];
    assert.deepEqual(msgs.map((m) => [m.msg_id, m.role, m.approval.kind, m.approval.state]), [
      ["ap-run:1", "agent", "run", "pending"],
      ["ap-run:2", "agent", "learn_api", "pending"],
    ]);
    assert.match(msgs[0].text, /open the price list/);

    assert.equal((await s.call("POST", "/mission/api/assist/approval", { request_id: "run:1", decision: "maybe" })).status, 400);
    const ok = await s.call("POST", "/mission/api/assist/approval", { request_id: "run:1", decision: "approve" });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.state, "approved");
    assert.equal(ok.body.decided_by, "sam");
    assert.equal((await s.call("POST", "/mission/api/assist/approval", { request_id: "run:2", decision: "deny" })).status, 200);
    assert.deepEqual([await run.decision, await learn.decision], ["approve", "deny"]);
    assert.equal((await s.call("POST", "/mission/api/assist/approval", { request_id: "run:1", decision: "deny" })).status, 409, "already decided");
    assert.equal((await s.call("POST", "/mission/api/assist/approval", { request_id: "run:77", decision: "deny" })).status, 404);

    msgs = (await s.call("GET", "/mission/api/assist")).body.messages as any[];
    assert.deepEqual(msgs.map((m) => [m.approval.state, m.approval.decided_by, typeof m.approval.decided_at]), [["approved", "sam", "string"], ["denied", "sam", "string"]]);
    assert.match(msgs[1].text, /^Denied/);
  } finally {
    await s.close();
  }
});

test("approval messages sit among the chat lines by time and are not listed twice", async () => {
  const s = await start(undefined, true);
  try {
    s.ra.request({ mission_id: "m1", task_id: "t1", minion: "effibit01", what: "save it" });
    const msgs = (await s.call("GET", "/mission/api/assist")).body.messages as any[];
    assert.deepEqual(msgs.map((m) => m.msg_id), ["c0", "ap-run:1"]);
  } finally {
    await s.close();
  }
});
