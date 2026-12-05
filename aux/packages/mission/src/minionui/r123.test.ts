// R123: /stop, /steer and /btw on the minion page: POST /mission/api/assist/command reaches chat.command while a chat.ask is
// still blocked (commands never wait behind the running turn); /stop also closes the page's pending run approvals.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { createMinionUi, type MinionChat } from "./index.ts";
import { createRunApprovals, type RunApprovals } from "../trust/run_approvals.ts";

const dirs: string[] = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

async function start(chat: MinionChat | null, runApprovals?: RunApprovals) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "minionui-r123-"));
  dirs.push(stateDir);
  const ui = createMinionUi({ stateDir, join: async () => ({ state: "joined" }), login: () => "human:sam", chat, ...(runApprovals ? { runApprovals } : {}) });
  const server = http.createServer((req, res) => void ui.handle(req, res).then((ok) => { if (!ok) res.writeHead(404).end(); }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const call = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: body === undefined ? {} : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  return { call, close: () => { server.closeAllConnections(); return new Promise<void>((r) => server.close(() => r())); } };
}

function blockedChat() {
  const calls: Array<[string, string, string]> = [];
  let release: (s: string) => void = () => undefined;
  let asked = false;
  const chat: MinionChat = {
    history: () => [],
    ask: () => new Promise<string>((r) => { asked = true; release = r; }),
    command: async (name, text, by) => {
      calls.push([name, text, by]);
      return name === "stop" ? { kind: "stop", say: "Stopped.", stopped: true } : name === "steer" ? { kind: "steer", say: `steering: ${text}`, queued: "steer" } : { kind: "btw", say: "side answer", side: true };
    },
  };
  return { chat, calls, release: (s: string) => release(s), wasAsked: () => asked };
}

async function startAsk(s: Awaited<ReturnType<typeof start>>, b: ReturnType<typeof blockedChat>) {
  const posting = s.call("POST", "/mission/api/assist", { screen: "operate", text: "long job" });
  for (let i = 0; i < 100 && !b.wasAsked(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(b.wasAsked(), "ask is running");
  return { posting };
}

test("R123: steer and btw reach chat.command while ask is blocked", async () => {
  const b = blockedChat();
  const s = await start(b.chat);
  try {
    const { posting } = await startAsk(s, b);
    const st = await s.call("POST", "/mission/api/assist/command", { command: "steer", text: "use blue" });
    assert.equal(st.status, 200);
    assert.equal(st.body.say, "steering: use blue");
    assert.ok(st.body.msg_id);
    const bt = await s.call("POST", "/mission/api/assist/command", { command: "btw", text: "why?" });
    assert.equal(bt.status, 200);
    assert.equal(bt.body.side, true);
    assert.equal(bt.body.say, "side answer");
    assert.deepEqual(b.calls, [["steer", "use blue", "sam"], ["btw", "why?", "sam"]]);
    b.release("done");
    assert.equal((await posting).body.say, "done");
  } finally {
    await s.close();
  }
});

test("R123: stop reaches chat.command and cancels pending run approvals", async () => {
  const b = blockedChat();
  const ra = createRunApprovals();
  const { decision } = ra.request({ mission_id: "m1", task_id: "t1", minion: "mn", what: "send email" });
  assert.equal(ra.pending().length, 1);
  const s = await start(b.chat, ra);
  try {
    const { posting } = await startAsk(s, b);
    const r = await s.call("POST", "/mission/api/assist/command", { command: "stop" });
    assert.equal(r.status, 200);
    assert.equal(r.body.stopped, true);
    assert.deepEqual(b.calls, [["stop", "", "sam"]]);
    assert.equal(ra.pending().length, 0, "run approvals closed");
    assert.equal(await decision, "deny");
    b.release("late");
    await posting;
  } finally {
    await s.close();
  }
});

test("R123: a chat without command answers 503 E_UNAVAILABLE", async () => {
  for (const chat of [{ history: () => [], ask: async () => "x" } as MinionChat, null]) {
    const s = await start(chat);
    try {
      const r = await s.call("POST", "/mission/api/assist/command", { command: "steer", text: "x" });
      assert.equal(r.status, 503);
      assert.equal(r.body.error.code, "E_UNAVAILABLE");
    } finally {
      await s.close();
    }
  }
});

test("R123: a bad command is 400", async () => {
  const b = blockedChat();
  const s = await start(b.chat);
  try {
    for (const command of ["new", "foo", undefined]) {
      const r = await s.call("POST", "/mission/api/assist/command", { command, text: "x" });
      assert.equal(r.status, 400);
      assert.equal(r.body.error.code, "E_BAD_REQUEST");
    }
    assert.equal(b.calls.length, 0);
  } finally {
    await s.close();
  }
});
