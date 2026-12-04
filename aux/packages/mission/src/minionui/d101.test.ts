// D101 (Kheira v1.0.4): New chat on the minion page starts really empty; nothing from before it comes back on any poll.
// Through the real routes (GET /mission/api/assist, POST /mission/api/assist/new): the old messages, the old answered
// approvals and a reply that was still being written when New chat was pressed stay gone; an approval still waiting
// stays visible; the poll names the chat session so another window (the add-on) can start empty too.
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

/** A chat that behaves like the node's: one log, New chat clears it and starts another session. */
function fakeChat(sessionOf: { n: number }) {
  const log: Array<{ msg_id: string; role: "owner" | "agent"; text: string; at: string }> = [];
  return {
    log,
    history: () => log.slice(),
    ask: async (text: string) => {
      log.push({ msg_id: `o${log.length}`, role: "owner", text, at: "2026-12-04T10:00:00.000Z" });
      log.push({ msg_id: `a${log.length}`, role: "agent", text: "fine", at: "2026-12-04T10:00:01.000Z" });
      return "fine";
    },
    reset: () => {
      sessionOf.n += 1;
      log.splice(0, log.length);
      return `minion-page-${sessionOf.n}`;
    },
    session: () => (sessionOf.n === 0 ? "minion-page" : `minion-page-${sessionOf.n}`),
  };
}

async function start() {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "minionui-d101-"));
  dirs.push(stateDir);
  let clock = Date.parse("2026-12-04T10:00:00.000Z");
  const tick = (): Date => new Date((clock += 1000));
  const ra = createRunApprovals(tick);
  const chat = fakeChat({ n: 0 });
  const ui = createMinionUi({ stateDir, join: async () => ({ state: "joined", overlord: "o1" }), login: () => "sam", runApprovals: ra, chat, now: tick });
  const server = http.createServer((req, res) => void ui.handle(req, res).then((ok) => ok || res.writeHead(404).end()));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const call = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: body === undefined ? {} : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  return { call, ra, chat, close: () => new Promise<void>((r) => server.close(() => r())) };
}

test("D101: messages, New chat, then 3 polls: nothing from before comes back (answered approvals included), a waiting approval stays", async () => {
  const s = await start();
  try {
    // clock ticks 1 s per call: everything below happens BEFORE New chat
    const answered = s.ra.request({ mission_id: "m1", task_id: "t1", minion: "effibit01", what: "open the price list" });
    s.ra.decide("run:1", "approve", "sam");
    await answered.decision;
    s.ra.request({ mission_id: "m1", task_id: "t2", minion: "effibit01", what: "still waiting before New chat" });
    await s.call("POST", "/mission/api/assist", { text: "how are you" });
    let msgs = (await s.call("GET", "/mission/api/assist")).body.messages as any[];
    assert.equal(msgs.length, 4, "owner, agent and both approvals before New chat");

    const nc = await s.call("POST", "/mission/api/assist/new");
    assert.equal(nc.status, 200);
    assert.equal(nc.body.session_id, "minion-page-1");

    for (let i = 0; i < 3; i++) {
      const g = await s.call("GET", "/mission/api/assist");
      msgs = g.body.messages as any[];
      assert.deepEqual(msgs.map((m) => m.msg_id), ["ap-run:2"], `poll ${i + 1}: only the approval still waiting`);
      assert.equal(msgs[0].approval.state, "pending");
      assert.equal(g.body.session_id, "minion-page-1", "the poll names the new chat session");
    }

    // an approval asked after New chat belongs to the new chat
    s.ra.request({ mission_id: "m1", task_id: "t3", minion: "effibit01", what: "after New chat" });
    msgs = (await s.call("GET", "/mission/api/assist")).body.messages as any[];
    assert.deepEqual(msgs.map((m) => m.msg_id), ["ap-run:2", "ap-run:3"]);

    // the waiting one is answered after New chat: it was asked before it, so it does not come back as an old line
    s.ra.decide("run:2", "deny", "sam");
    msgs = (await s.call("GET", "/mission/api/assist")).body.messages as any[];
    assert.deepEqual(msgs.map((m) => m.msg_id), ["ap-run:3"]);
  } finally {
    await s.close();
  }
});

test("D101: the poll names the chat session before any New chat, and it changes with New chat (so another window starts empty too)", async () => {
  const s = await start();
  try {
    const first = (await s.call("GET", "/mission/api/assist")).body;
    assert.equal(first.session_id, "minion-page");
    await s.call("POST", "/mission/api/assist/new");
    assert.equal((await s.call("GET", "/mission/api/assist")).body.session_id, "minion-page-1");
    await s.call("POST", "/mission/api/assist/new");
    assert.equal((await s.call("GET", "/mission/api/assist")).body.session_id, "minion-page-2");
  } finally {
    await s.close();
  }
});
