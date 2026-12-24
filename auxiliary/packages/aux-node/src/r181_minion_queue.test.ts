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

import type { ExplorePaneRow, ExploreSessionPort } from "../../mission/src/assist/explore_chat.ts";
import { NOT_SENT_STOPPED, waitingLine } from "../../mission/src/assist/turn_queue.ts";
import { isExploring } from "../../mission/src/learn/explore_stop.ts";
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
  const inner = createMinionChat({ turns: async () => turns, agent: async () => "missioner" });
  // The order is explicit, not timed: chat.ask puts the message in the chat's queue in the same synchronous step it is called in
  // (before its first await), so once ask(Qi) has been called, Qi's place in the queue is fixed. The test sends POST i+1 only after that.
  const reached = new Map<number, () => void>();
  const arrived = new Map<number, Promise<void>>();
  for (const i of [1, 2, 3, 4, 5]) arrived.set(i, new Promise<void>((r) => reached.set(i, r)));
  const chat = {
    ...inner,
    ask: (text: string) => {
      const answer = inner.ask(text);
      reached.get(Number(/Q(\d+)/.exec(text)?.[1]))?.();
      return answer;
    },
  };
  const ui = createMinionUi({ stateDir, join: async () => ({ state: "joined", overlord: "o1" }), login: () => "sam", chat });
  const server = http.createServer((req, res) => void ui.handle(req, res).then((done) => done || res.writeHead(404).end()));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/assist`;
  try {
    // each POST goes out only after the page's chat has taken the one before it (no timer decides the order); each answer
    // takes 80 ms, so every later one arrives mid-turn
    const posts: Array<Promise<Response>> = [];
    for (const i of [1, 2, 3, 4, 5]) {
      posts.push(fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: `Q${i} please` }) }));
      await Promise.race([arrived.get(i), new Promise((_, no) => setTimeout(() => no(new Error(`POST Q${i} never reached the chat`)), 5000).unref())]);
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

// ---- R181 review fix (t_92c8d907 #2): a question typed while the chat explores is answered at once ----
// The exploring runs in its own agent session (`<chat>~explore`); a waiting exploring request says so, and a stop drops it.
const PANE: ExplorePaneRow = { pane_id: "p-gev", app: "http://127.0.0.1:42003", title: "God's Eye View", owner_opened: true, in_canvas: true };
const ASK = "explore God's Eye View for 15 minutes";
const ASK2 = "explore God's Eye View for 20 minutes";

async function until(f: () => boolean, ms = 3000): Promise<void> {
  const t0 = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}

function rig() {
  const log: string[] = [];
  const busy = new Set<string>();
  const cancels = new Map<string, () => void>();
  let active = false;
  let starts = 0;
  const port: ExploreSessionPort = {
    panes: () => [PANE],
    async start(p) {
      starts++;
      active = true;
      return { session_id: `lr-${starts}`, pane_id: p.pane_id, app: "God's Eye View", ends_at: new Date(Date.now() + 15 * 60_000).toISOString(), minutes: 15 };
    },
    status: () => ({ active, steps: 1 }),
    async finish() {
      active = false;
      return { saved: [], steps: 1, refused: 0 };
    },
  };
  const chat = createMinionChat({
    turns: async () =>
      ({
        turn: async (_a: string, text: string, o: { session_id: string }) => {
          if (busy.has(o.session_id)) throw Object.assign(new Error(`turn already running for session ${o.session_id}`), { code: "E_CONFLICT" });
          busy.add(o.session_id);
          log.push(`turn ${o.session_id}`);
          try {
            // an exploring turn runs until it is cancelled; any other turn answers at once
            if (/safe exploring session/.test(text)) {
              await new Promise<void>((r) => cancels.set(o.session_id, r));
              return { stop_reason: "cancelled", text: "" };
            }
            return { stop_reason: "end", text: "It is noon." };
          } finally {
            busy.delete(o.session_id);
          }
        },
        cancel: async (a: string, s: string) => {
          log.push(`cancel ${a} ${s}`);
          cancels.get(s)?.();
          cancels.delete(s);
        },
      }) as never,
    agent: async () => "missioner",
    explore: { session: () => port, setTimer: () => () => undefined },
  });
  return { chat, log, starts: () => starts };
}

/** Ends the exploring left running by a test (a bare stop) and lets its request finish. */
async function cleanup(chat: ReturnType<typeof rig>["chat"], running: Promise<string>): Promise<void> {
  if (isExploring(chat.session())) await chat.ask("stop");
  await Promise.race([running.catch(() => ""), new Promise((r) => setTimeout(r, 2000))]);
}

test("minion: a question typed while the chat explores is answered at once (the exploring has its own agent session)", async () => {
  const { chat, log } = rig();
  const sid = chat.session();
  const exploring = chat.ask(ASK);
  try {
    await until(() => isExploring(sid) && log.includes(`turn ${sid}~explore`));
    const t0 = Date.now();
    const said = await Promise.race([chat.ask("what time is it?"), new Promise<string>((r) => setTimeout(() => r("(still waiting)"), 1500))]);
    assert.match(said, /It is noon\./, "answered while the exploring runs");
    assert.ok(Date.now() - t0 < 1500);
    assert.ok(log.includes(`turn ${sid}`), `the question ran in the chat's own session: ${log.join(" | ")}`);
    assert.equal(isExploring(sid), true, "the exploring goes on");
    const h = chat.history().map((m) => `${m.role}: ${m.text}`);
    const q = h.indexOf("owner: what time is it?");
    assert.ok(q >= 0 && /It is noon\./.test(h[q + 1] ?? ""), `the answer sits under its question: ${h.join(" | ")}`);
  } finally {
    await cleanup(chat, exploring);
  }
});

test("minion: an exploring request that must wait behind another one says so in the chat at once; a stop drops it", async () => {
  const { chat, log, starts } = rig();
  const sid = chat.session();
  const first = chat.ask(ASK);
  try {
    await until(() => isExploring(sid) && log.includes(`turn ${sid}~explore`));
    const second = chat.ask(ASK2);
    await until(() => chat.history().some((m) => m.role === "agent" && m.text === waitingLine(ASK2, "the exploring that runs now")));
    assert.ok(!chat.history().some((m) => m.role === "owner" && m.text === ASK2), "its own line goes in when its turn starts");
    const stop = await chat.ask("stop");
    assert.match(stop, /^Stopped exploring God's Eye View as you asked/);
    assert.equal(await second, NOT_SENT_STOPPED, "the waiting exploring request was dropped by the stop");
    assert.equal(starts(), 1, "the second exploring never started");
  } finally {
    await cleanup(chat, first);
  }
});

test("minion: /stop drops what waits for the exploring too and cancels the exploring's agent turn", async () => {
  const { chat, log, starts } = rig();
  const sid = chat.session();
  const first = chat.ask(ASK);
  try {
    await until(() => isExploring(sid) && log.includes(`turn ${sid}~explore`));
    const second = chat.ask(ASK2);
    await new Promise((r) => setTimeout(r, 10));
    const r = await chat.command!("stop", "", "owner");
    assert.match(r.say, /1 waiting message was not sent\./, r.say);
    assert.equal(await second, NOT_SENT_STOPPED);
    assert.ok(log.includes(`cancel missioner ${sid}~explore`), `the exploring's agent turn was cancelled: ${log.join(" | ")}`);
    assert.equal(starts(), 1);
  } finally {
    await cleanup(chat, first);
  }
});
