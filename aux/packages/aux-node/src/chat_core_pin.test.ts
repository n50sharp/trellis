// CC1 (docs/v1.3.0/k62-overlord-vs-minion.md section 5): pin today's behaviour of the minion page chat
// (createMinionChat in wire_ui_minion.ts) before moving its turn into mission/src/chat/chat_turn.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { FAILED_STEP_NOTE, NO_ACTION_NOTE } from "../../mission/src/assist/index.ts";
import { TabHolds, setNodeHolds } from "../../mission/src/browserext/index.ts";
import { chatSessionKey } from "../../mission/src/browserext/holds.ts";
import { createMinionUi } from "../../mission/src/minionui/index.ts";
import { createAgentControl } from "./agent_control.ts";
import type { TurnEvent } from "./wire_turns.ts";
import { createMinionChat } from "./wire_ui_minion.ts";

const CLOSING_TAIL = ", so the answer was not finished. What was already done on the page stays done; send it again if it did not work.";

async function until(cond: () => boolean, what: string, ms = 4000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

test("PIN-MINION: two pane tool calls give live step lines on GET /mission/api/assist, history steps, name prefix, and What I did list from owner-turn reports", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "cc1-min-"));
  const control = createAgentControl();
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  let started = false;

  const chat = createMinionChat({
    agent: async () => "missioner",
    agentName: () => "Mina",
    ownerTurns: control.ownerTurns,
    approvals: control.approvals,
    turns: async () => ({
      turn: async (agent, _prompt, opts?: { session_id?: string; onEvent?: (ev: TurnEvent) => void }) => {
        const ev = opts?.onEvent ?? (() => undefined);
        ev({ type: "tool_execution_start", data: { tool_call_id: "t1", tool: "pane_snapshot", args: { pane_id: "p1" } } });
        control.ownerTurns.report(agent, { pane_id: "p1", step: 1, kind: "snapshot", ok: true, summary: "read the page" });
        ev({ type: "tool_execution_end", data: { tool_call_id: "t1", ok: true, summary: "ok", duration_ms: 2 } });

        ev({ type: "tool_execution_start", data: { tool_call_id: "t2", tool: "pane_act", args: { pane_id: "p1", kind: "click", text: "Save" } } });
        control.ownerTurns.report(agent, {
          pane_id: "p1",
          step: 2,
          kind: "click",
          ok: true,
          summary: 'clicked "Save"',
          url: "https://app.test/saved",
          title: "Saved",
        });
        ev({ type: "tool_execution_end", data: { tool_call_id: "t2", ok: true, summary: "ok", duration_ms: 3 } });

        started = true;
        await gate;
        return { stop_reason: "end", text: "Saved your changes." };
      },
    }),
  });
  await chat.ready;

  const ui = createMinionUi({ stateDir, join: async () => ({ state: "joined", overlord: "o1" }), login: () => "owner", chat });
  const server = http.createServer((req, res) => void ui.handle(req, res).then((done) => done || res.writeHead(404).end()));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/assist`;

  try {
    const posting = fetch(base, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "click Save" }),
    });
    await until(() => started, "turn started");

    const live = (await (await fetch(base)).json()) as {
      working?: boolean;
      steps?: Array<{ kind: string; text: string; ok?: boolean }>;
    };
    assert.equal(live.working, true);
    assert.deepEqual(
      live.steps?.map((s) => s.text),
      ["read the page", "done", "clicked Save", "done"],
    );

    release();
    const postRes = await posting;
    assert.equal(postRes.status, 200);
    const reply = (await postRes.json()) as { say: string; steps?: Array<{ text: string }> };

    const expectedSay = [
      "Mina: Saved your changes.",
      "",
      "What I did:",
      "1. read the page",
      '2. clicked "Save"',
      'The page now shows: "Saved" at https://app.test/saved',
    ].join("\n");
    assert.equal(reply.say, expectedSay);
    assert.deepEqual(reply.steps?.map((s) => s.text), ["read the page", "done", "clicked Save", "done"]);

    const after = (await (await fetch(base)).json()) as {
      working?: boolean;
      steps?: unknown;
      messages: Array<{ role: string; text: string; steps?: Array<{ text: string }> }>;
    };
    assert.equal(after.working, undefined);
    assert.equal(after.steps, undefined);
    const agentMsg = after.messages.find((m) => m.role === "agent");
    assert.equal(agentMsg?.text, expectedSay);
    assert.deepEqual(agentMsg?.steps?.map((s) => s.text), ["read the page", "done", "clicked Save", "done"]);
  } finally {
    release();
    server.closeAllConnections?.();
    server.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("PIN-MINION: stop_reason error or thrown turn gives the K31/K35 closing line and releases the chat tab holds", async () => {
  const paneId = "x-1837486672-72a04b";
  const holds = new TabHolds();
  setNodeHolds(holds);

  try {
    // Case 1: thrown error during turn
    const thrownChat = createMinionChat({
      agent: async () => "missioner",
      agentName: () => "Mina",
      turns: async () => ({
        turn: async (_a, _p, o) => {
          assert.deepEqual(holds.claim(paneId, { kind: "chat", id: chatSessionKey("missioner", o!.session_id!) }), { ok: true });
          throw { code: "E_PROVIDER", message: "terminated: read EPIPE" };
        },
      }),
    });
    const thrownReply = await thrownChat.ask("type e1 hello");
    assert.equal(thrownReply, `Mina: The model stopped answering (terminated: read EPIPE)${CLOSING_TAIL}`);
    assert.equal(thrownChat.history().at(-1)?.text, thrownReply);
    assert.equal(holds.freeFor(paneId, { kind: "chat", id: chatSessionKey("missioner", "other-chat") }), true);

    // Case 2: turn returns stop_reason "error"
    const errorReasonChat = createMinionChat({
      agent: async () => "missioner",
      turns: async () => ({
        turn: async (_a, _p, o) => {
          assert.deepEqual(holds.claim(paneId, { kind: "chat", id: chatSessionKey("missioner", o!.session_id!) }), { ok: true });
          return { stop_reason: "error", text: "partial words" };
        },
      }),
    });
    const errorReasonReply = await errorReasonChat.ask("click Save");
    assert.equal(errorReasonReply, `The model stopped answering${CLOSING_TAIL}`);
    assert.equal(errorReasonChat.history().at(-1)?.text, errorReasonReply);
    assert.equal(holds.freeFor(paneId, { kind: "chat", id: chatSessionKey("missioner", "other-chat") }), true);

    // Case 3: normal stop_reason "end" keeps the tab hold
    const okChat = createMinionChat({
      agent: async () => "missioner",
      turns: async () => ({
        turn: async (_a, _p, o) => {
          assert.deepEqual(holds.claim(paneId, { kind: "chat", id: chatSessionKey("missioner", o!.session_id!) }), { ok: true });
          return { stop_reason: "end", text: "Done." };
        },
      }),
    });
    await okChat.ask("click Save");
    assert.equal(holds.freeFor(paneId, { kind: "chat", id: chatSessionKey("missioner", "other-chat") }), false);
  } finally {
    setNodeHolds(null);
  }
});

test("PIN-MINION: evidenceNote comes from owner-turn reports", async () => {
  const make = (replyText: string, reports: Array<{ ok: boolean; summary: string; error?: { code: string; message: string } }>) => {
    const control = createAgentControl();
    return createMinionChat({
      agent: async () => "missioner",
      ownerTurns: control.ownerTurns,
      turns: async () => ({
        turn: async (agent) => {
          for (let i = 0; i < reports.length; i++) {
            const r = reports[i]!;
            control.ownerTurns.report(agent, {
              pane_id: "p1",
              step: i + 1,
              kind: /^\W*(snapshot|read)\b/i.test(r.summary) ? "snapshot" : "click",
              ok: r.ok,
              summary: r.summary,
              ...(r.error ? { error: r.error } : {}),
            });
          }
          return { stop_reason: "end", text: replyText };
        },
      }),
    });
  };

  // No action reports (empty or snapshot-only) when action was asked -> NO_ACTION_NOTE
  const emptyReply = await make("I clicked Save.", []).ask("click Save");
  assert.match(emptyReply, new RegExp(`\\n\\n${NO_ACTION_NOTE.replace(".", "\\.")}$`));

  const snapOnlyReply = await make("Looked at it.", [{ ok: true, summary: "snapshot page" }]).ask("click Save");
  assert.match(snapOnlyReply, new RegExp(`\\n\\n${NO_ACTION_NOTE.replace(".", "\\.")}$`));

  // Action report succeeded -> no Note
  const okReply = await make("Clicked Save.", [{ ok: true, summary: 'clicked "Save"' }]).ask("click Save");
  assert.doesNotMatch(okReply, /Note:/);

  // Last action report failed while reply claims done -> FAILED_STEP_NOTE
  const failedReply = await make("Done, saved.", [
    { ok: false, summary: 'clicked "Save"', error: { code: "E_NOT_FOUND", message: "button gone" } },
  ]).ask("click Save");
  assert.match(failedReply, new RegExp(`\\n\\n${FAILED_STEP_NOTE.replace(".", "\\.")}$`));
});

test("PIN-MINION: two messages sent together queue and run in order", async () => {
  let releaseFirst: () => void = () => undefined;
  const firstGate = new Promise<void>((r) => (releaseFirst = r));
  const startedPrompts: string[] = [];

  const chat = createMinionChat({
    agent: async () => "missioner",
    turns: async () => ({
      turn: async (_agent, prompt) => {
        startedPrompts.push(prompt);
        if (startedPrompts.length === 1) {
          await firstGate;
          return { stop_reason: "end", text: "first answer" };
        }
        return { stop_reason: "end", text: "second answer" };
      },
    }),
  });

  const p1 = chat.ask("first question");
  const p2 = chat.ask("second question");

  await until(() => startedPrompts.length === 1, "first turn started");
  await new Promise((r) => setTimeout(r, 30));

  // Second message waits behind the first: not sent to turns yet, not in history yet.
  assert.equal(startedPrompts.length, 1);
  assert.deepEqual(
    chat.history().map((m) => [m.role, m.text]),
    [["owner", "first question"]],
  );

  releaseFirst();
  const [a1, a2] = await Promise.all([p1, p2]);
  assert.equal(a1, "first answer");
  assert.equal(a2, "second answer");
  assert.equal(startedPrompts.length, 2);
  assert.match(startedPrompts[0]!, /first question/);
  assert.match(startedPrompts[1]!, /second question/);
  assert.deepEqual(
    chat.history().map((m) => [m.role, m.text]),
    [
      ["owner", "first question"],
      ["agent", "first answer"],
      ["owner", "second question"],
      ["agent", "second answer"],
    ],
  );
});
