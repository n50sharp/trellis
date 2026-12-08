// R181 (Kheira v1.0.20): the minion page's Agent Chat (and the add-on side panel that talks to it) queues a message sent while the
// agent is still answering, instead of refusing it. Owner, 8 Dec on effibit01: "the agent can go into a loop and stuck when i asked a
// few questions in a row": each mid-turn message got HTTP 500 E_INTERNAL ("turn already running for session ..."), its line stayed
// in the chat unanswered and the next answer landed under the wrong question. The fake agent below refuses an overlapping turn of
// one session exactly like agent-runtime loop.ts runTurn, through the real createAuxTurns error path.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { createMinionUi } from "../../mission/src/minionui/index.ts";
import { createAuxTurns, turnError, type AuxRpc } from "./wire_turns.ts";
import { createMinionChat } from "./wire_ui_minion.ts";

const dirs: string[] = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

/** A fake aux.v1 peer: chat.send starts a turn; a second turn in a session that runs one ends with the runtime's E_CONFLICT error event. */
function fakeAux(ms = 25) {
  let notify: (p: unknown) => void = () => undefined;
  const running = new Set<string>();
  const order: string[] = [];
  let n = 0;
  let refused = 0;
  const rpc: AuxRpc = {
    onNotification: (_m, cb) => void (notify = cb),
    async call<T>(method: string, params?: unknown): Promise<T> {
      if (method !== "chat.send") return {} as T;
      const p = params as { agent: string; text: string; session_id: string };
      const turn_id = `t${++n}`;
      const ev = (type: string, data: Record<string, unknown>) => notify({ agent: p.agent, session_id: p.session_id, turn_id, type, data });
      setTimeout(() => {
        if (running.has(p.session_id)) {
          refused++;
          ev("error", { code: "E_CONFLICT", message: `turn already running for session ${p.session_id}`, hint: "" });
          return;
        }
        running.add(p.session_id);
        const q = /Q(\d+)/.exec(p.text)?.[1] ?? "?";
        order.push(`Q${q}`);
        setTimeout(() => {
          running.delete(p.session_id);
          ev("message_end", { content: [{ type: "text", text: `A${q}` }] });
          ev("turn_end", { stop_reason: "end" });
        }, ms);
      }, 1);
      return { session_id: p.session_id, turn_id } as T;
    },
  };
  return { rpc, order, refusedCount: () => refused };
}

test("minion chat: five quick questions in a row get five answers, in order, each under its own question", async () => {
  const aux = fakeAux();
  const turns = await createAuxTurns(aux.rpc);
  const chat = createMinionChat({ turns: async () => turns, agent: async () => "missioner" });
  const says = await Promise.all([1, 2, 3, 4, 5].map((i) => chat.ask(`Q${i}: what is ${i} plus 2?`)));
  assert.deepEqual(says, ["A1", "A2", "A3", "A4", "A5"]);
  assert.equal(aux.refusedCount(), 0, "no turn reached the agent while another ran");
  assert.deepEqual(aux.order, ["Q1", "Q2", "Q3", "Q4", "Q5"]);
  const h = chat.history().map((m) => `${m.role}: ${m.text.replace(/: what is.*$/, "")}`);
  assert.deepEqual(h, ["owner: Q1", "agent: A1", "owner: Q2", "agent: A2", "owner: Q3", "agent: A3", "owner: Q4", "agent: A4", "owner: Q5", "agent: A5"]);
});

test("minion page HTTP: five quick POSTs all answer 200, in order; none is a 500", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "r181-"));
  dirs.push(stateDir);
  const aux = fakeAux(80);
  const turns = await createAuxTurns(aux.rpc);
  const chat = createMinionChat({ turns: async () => turns, agent: async () => "missioner" });
  const ui = createMinionUi({ stateDir, join: async () => ({ state: "joined", overlord: "o1" }), login: () => "sam", chat });
  const server = http.createServer((req, res) => void ui.handle(req, res).then((done) => done || res.writeHead(404).end()));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/assist`;
  try {
    // sent 12 ms apart (so they arrive in order) while each answer takes 80 ms: every later one arrives mid-turn
    const posts: Array<Promise<Response>> = [];
    for (const i of [1, 2, 3, 4, 5]) {
      posts.push(fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: `Q${i} please` }) }));
      await new Promise((r) => setTimeout(r, 12));
    }
    const res = await Promise.all(posts);
    assert.deepEqual(res.map((r) => r.status), [200, 200, 200, 200, 200]);
    const bodies = (await Promise.all(res.map((r) => r.json()))) as Array<{ say: string }>;
    assert.deepEqual(bodies.map((b) => b.say), ["A1", "A2", "A3", "A4", "A5"]);
    const hist = (await (await fetch(base)).json()) as { messages: Array<{ role: string; text: string }> };
    assert.deepEqual(hist.messages.map((m) => `${m.role}: ${m.text}`), ["owner: Q1 please", "agent: A1", "owner: Q2 please", "agent: A2", "owner: Q3 please", "agent: A3", "owner: Q4 please", "agent: A4", "owner: Q5 please", "agent: A5"]);
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
});

test("minion chat: a bare 'stop' while the agent answers stops it at once and drops the waiting messages", async () => {
  const cancels: string[] = [];
  let release: () => void = () => undefined;
  const chat = createMinionChat({
    agent: async () => "missioner",
    turns: async () =>
      ({
        turn: async () => {
          await new Promise<void>((r) => (release = r));
          return { stop_reason: "cancelled", text: "" };
        },
        cancel: async (a: string, s: string) => {
          cancels.push(`${a} ${s}`);
          release();
        },
        steer: async () => ({ ok: true, queued: "steer" }),
        btw: async () => "",
        listAgents: async () => [],
      }) as never,
  });
  const first = chat.ask("a slow question");
  await new Promise((r) => setTimeout(r, 10));
  const waiting = chat.ask("a second question");
  await new Promise((r) => setTimeout(r, 10));
  const stop = await chat.ask("stop");
  assert.match(stop, /^Stopped\./);
  assert.match(stop, /1 waiting message was not sent\./);
  assert.deepEqual(cancels, [`missioner ${chat.session!()}`]);
  assert.match(await waiting, /^Not sent/);
  await first;
  const h = chat.history().map((m) => `${m.role}: ${m.text}`);
  assert.ok(!h.some((l) => l.includes("a second question")), `the dropped message never went into the chat: ${h.join(" | ")}`);
  assert.ok(h.includes("owner: stop"), "the owner's own words are shown");
});

test("a turn refused by the runtime keeps its code and says it in plain words (409 on the page, never 500 E_INTERNAL)", async () => {
  const e = turnError({ code: "E_CONFLICT", message: "turn already running for session minion-page", hint: "" });
  assert.equal(e.code, "E_CONFLICT");
  assert.match(e.message, /^I am still answering your last message/);
  const other = turnError({ code: "E_UPSTREAM", message: "provider down" });
  assert.equal(other.code, "E_UPSTREAM");
  assert.equal(other.message, "provider down");
  assert.equal(turnError(undefined).message, "agent turn failed");

  // the page answers 409 for it
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "r181-"));
  dirs.push(stateDir);
  const chat = { history: () => [], ask: async () => Promise.reject(turnError({ code: "E_CONFLICT", message: "turn already running for session s" })) };
  const ui = createMinionUi({ stateDir, join: async () => ({ state: "joined", overlord: "o1" }), login: () => "sam", chat });
  const server = http.createServer((req, res) => void ui.handle(req, res).then((done) => done || res.writeHead(404).end()));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/assist`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "hi" }) });
    assert.equal(res.status, 409);
    const body = (await res.json()) as { error: { code: string; message: string } };
    assert.equal(body.error.code, "E_CONFLICT");
    assert.match(body.error.message, /still answering/);
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
});
