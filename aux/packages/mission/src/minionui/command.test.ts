// R123 rework: the minion page's chat.command, built from the chat's own log and the agent control port.
import assert from "node:assert/strict";
import { test } from "node:test";

import { createMinionChatCommand } from "./command.ts";
import type { ChatMessage } from "./ui.ts";

function rig(over: Partial<Parameters<typeof createMinionChatCommand>[0]> = {}) {
  const log: ChatMessage[] = [];
  const calls: unknown[][] = [];
  let closed = 0;
  let running = true;
  const command = createMinionChatCommand({
    agent: async () => "agent1",
    sessionId: () => "minion-page",
    running: () => running,
    push: (role, text, side) => void log.push({ msg_id: `m${log.length}`, role, text, at: "t", ...(side ? { side: true } : {}) }),
    history: () => log,
    closeApprovals: () => void closed++,
    turns: () => ({
      cancel: async (a: string, s: string) => void calls.push(["cancel", a, s]),
      steer: async (a: string, s: string, t: string, by: string) => (calls.push(["steer", a, s, t, by]), "steer" as const),
      btw: async (a: string, s: string, q: string) => (calls.push(["btw", a, s, q]), "an answer"),
    }),
    ...over,
  });
  return { command, log, calls, closed: () => closed, setRunning: (v: boolean) => void (running = v) };
}

test("/stop ends the running turn of the page's session and closes its approvals", async () => {
  const r = rig();
  const out = await r.command("stop", "", "sam");
  assert.equal(out.stopped, true);
  assert.deepEqual(r.calls, [["cancel", "agent1", "minion-page"]]);
  assert.equal(r.closed(), 1);
  assert.deepEqual(r.log.map((m) => [m.role, m.text.slice(0, 7)]), [["owner", "/stop"], ["agent", "Stopped"]]);
});

test("/steer reaches the running turn and shows 'steering: <text>' in the chat", async () => {
  const r = rig();
  const out = await r.command("steer", "use blue", "sam");
  assert.equal(out.queued, "steer");
  assert.deepEqual(r.calls, [["steer", "agent1", "minion-page", "use blue", "sam"]]);
  assert.deepEqual(r.log.map((m) => m.text), ["steering: use blue"]);
});

test("/btw is answered by the agent's side call and shown as a side note, with the question", async () => {
  const r = rig();
  const out = await r.command("btw", "what is it doing?", "sam");
  assert.equal(out.say, "an answer");
  assert.deepEqual(r.calls, [["btw", "agent1", "minion-page", "what is it doing?"]]);
  assert.deepEqual(r.log.map((m) => [m.role, m.text, m.side]), [["owner", "/btw what is it doing?", true], ["agent", "an answer", true]]);
});

test("/steer with no text and /btw with no question only explain; nothing reaches the agent", async () => {
  const r = rig();
  assert.equal((await r.command("steer", "  ", "sam")).kind, "usage");
  assert.equal((await r.command("btw", "", "sam")).kind, "usage");
  assert.deepEqual(r.calls, []);
});

test("no agent on this machine: /stop still closes approvals; /steer says plainly it is kept", async () => {
  const r = rig({ agent: async () => undefined });
  r.setRunning(false);
  const stop = await r.command("stop", "", "sam");
  assert.equal(stop.stopped, false);
  assert.equal(r.closed(), 1);
  const steer = await r.command("steer", "later", "sam");
  assert.equal(steer.queued, "follow_up");
  assert.deepEqual(r.calls, []);
});
