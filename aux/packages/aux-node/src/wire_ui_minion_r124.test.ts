// R124 (Kheira v1.0.7): the minion page's Agent Chat shows what the agent does, step by step, on the chat's existing poll.
// A fake agent turn opens a skill, calls two tools (one fails), waits for an approval and gets a steer; real HTTP, real ChatApprovals.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { createChatApprovals } from "../../mission/src/assist/index.ts";
import { createMinionUi } from "../../mission/src/minionui/index.ts";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { createMinionChat } from "./wire_ui_minion.ts";

const dirs: string[] = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

test("R124: live step lines come on the poll in order, then fold onto the reply; a typed password never shows", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "r124-"));
  dirs.push(stateDir);
  const ra = createRunApprovals();
  const approvals = createChatApprovals({ runApprovals: ra, decide: async () => undefined });
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  let midReached: () => void = () => undefined;
  const mid = new Promise<void>((r) => (midReached = r));
  const chat = createMinionChat({
    agent: async () => "agent-1",
    approvals,
    turns: async () => ({
      steer: async () => ({ ok: true, queued: "steer" }),
      cancel: async () => undefined,
      btw: async () => "",
      listAgents: async () => [],
      turn: async (_agent: string, _text: string, opts?: { session_id?: string; onEvent?: (ev: { type?: string; data?: Record<string, unknown> }) => void }) => {
        const ev = opts?.onEvent ?? (() => undefined);
        const call = (id: string, tool: string, args: unknown, ok: boolean, summary = ""): void => {
          ev({ type: "tool_execution_start", data: { tool_call_id: id, tool, args } });
          ev({ type: "tool_execution_end", data: { tool_call_id: id, ok, summary, duration_ms: 3 } });
        };
        call("1", "skill_view", { name: "Turn on live flight" }, true);
        call("2", "pane_act", { pane_id: "p", kind: "click", text: "Live Flights" }, true);
        approvals.notice({ request_id: "ap1", state: "pending", pane_id: "p", step: 3, kind: "click", label: "Book the flight", summary: "", wait_ms: 60_000, deadline: Date.now() + 60_000 });
        midReached();
        await gate;
        call("3", "pane_act", { pane_id: "p", kind: "type", ref: "e7", text: "hunter2-Secret!" }, false, "E_NOT_FOUND: no field e7");
        return { stop_reason: "end", text: "All set." };
      },
    }),
  });
  const ui = createMinionUi({ stateDir, join: async () => ({ state: "joined", overlord: "o1" }), login: () => "sam", runApprovals: ra, chat });
  const server = http.createServer((req, res) => void ui.handle(req, res).then((done) => done || res.writeHead(404).end()));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/assist`;
  try {
    const posting = fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "turn on live flights" }) });
    await mid;
    const live = (await (await fetch(base)).json()) as { working?: boolean; steps?: Array<{ text: string }> };
    assert.equal(live.working, true);
    assert.deepEqual(live.steps!.map((s) => s.text), ["opened skill: Turn on live flight", "done", "clicked Live Flights", "done", "waiting for your approval: Book the flight"]);
    // the owner's steer shows as a line too
    await chat.command!("steer", "use the cheaper one", "sam");
    const live2 = (await (await fetch(base)).json()) as { steps?: Array<{ text: string }> };
    assert.equal(live2.steps!.at(-1)!.text, "got your guidance: use the cheaper one");
    release();
    const done = (await (await posting).json()) as { say: string; steps?: Array<{ text: string }> };
    assert.match(done.say, /All set/);
    assert.deepEqual(done.steps!.slice(-2).map((s) => s.text), ["typed into item e7", "failed: no field e7"]);
    assert.ok(!JSON.stringify(done).includes("hunter2"));
    // after the turn: no live lines, the reply in the history keeps them (the page folds them into "N steps")
    const after = (await (await fetch(base)).json()) as { working?: boolean; steps?: unknown; messages: Array<{ role: string; steps?: unknown[] }> };
    assert.equal(after.working, undefined);
    assert.equal(after.steps, undefined);
    assert.equal(after.messages.find((m) => m.role === "agent" && m.steps)?.steps?.length, 8);
  } finally {
    release();
    server.close();
  }
});
