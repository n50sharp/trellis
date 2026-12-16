// See docs/ux/v112/r200-chat-speed.md section 3. The chat reply is streamed while the model writes it.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as assistMod from "./assist.ts";

type Ev = { type?: string; data?: Record<string, unknown> };
type Partial = { active: boolean; seq: number; say?: string; msg_id?: string };
type Deps = Parameters<typeof assistMod.createAssist>[0];
type Ask = Parameters<ReturnType<typeof assistMod.createAssist>["ask"]>[0];
const mod = assistMod as unknown as {
  readPartialReply(raw: string): { say: string; acts: boolean };
};

const DONE = '{"say":"Done","patch":null}';

/** A model the test drives: every call waits until the test finishes it; release() lets all calls end (cleanup). */
function stubModel() {
  const calls: Array<{ sid: string; onEvent?: (ev: Ev) => void; finish: (text: string) => void }> = [];
  const waiting: Array<() => void> = [];
  let released = false;
  const runTurn = (_prompt: string, opts: { session_id: string; onEvent?: (ev: Ev) => void }): Promise<string> =>
    new Promise<string>((resolve) => {
      calls.push({ sid: opts.session_id, ...(opts.onEvent ? { onEvent: opts.onEvent } : {}), finish: resolve });
      if (released) resolve(DONE);
      for (const w of waiting.splice(0)) w();
    });
  /** The n-th model call (0 based), once it has started. */
  async function call(n: number) {
    while (calls.length <= n) await new Promise<void>((r) => waiting.push(r));
    return calls[n]!;
  }
  function release() {
    released = true;
    for (const c of calls) c.finish(DONE);
  }
  return { runTurn, call, release, calls };
}

function setup(extra: Record<string, unknown> = {}) {
  const model = stubModel();
  const logs: string[] = [];
  const assist = assistMod.createAssist({ runTurn: model.runTurn, log: (l: string) => logs.push(l), ...extra } as Deps);
  const partial = (screen = "team", since?: number): Promise<Partial> =>
    (assist as unknown as { partial(s: string, m?: string, sid?: string, since?: number): Promise<Partial> }).partial(screen, undefined, undefined, since);
  const timing = () => logs.filter((l) => l.includes('"msg":"assist timing"')).at(-1)!;
  return { model, assist, partial, timing, logs };
}

/** The reply's pieces reach the turn only through the onEvent of the model call's options (card N23). */
function sinkOf(call: { sid: string; onEvent?: (ev: Ev) => void }): (ev: Ev) => void {
  assert.ok(call.onEvent, `a piece sink in the options of the model call for ${call.sid}`);
  return call.onEvent;
}
const delta = (text: string): Ev => ({ type: "message_update", data: { delta: text } });
/** The text without the agent's name in front, if the partial carries it. */
const bare = (say: string | undefined) => say?.replace(/^Kheira: /, "");
const idle = (p: Partial) => assert.deepEqual([p.active, p.seq, p.say ?? ""], [false, 0, ""]);

test("R200 F5a: readPartialReply reads the say string of a partial JSON reply", () => {
  const say = (raw: string) => mod.readPartialReply(raw).say;
  assert.equal(say(""), "");
  assert.equal(say("{"), "");
  assert.equal(say('{"sa'), "");
  assert.equal(say('{"say":'), "");
  assert.equal(say('{"say":"'), "");
  assert.equal(say('{"say":"Hel'), "Hel");
  assert.equal(say('{"say": "Hello there'), "Hello there");
  assert.equal(say('{"say":"Hello there"}'), "Hello there");
  assert.equal(say('{"say":"Hello there","patch":null}'), "Hello there");
  assert.equal(say('{"patch":null,"say":"after'), "after");
});

test("R200 F5a: readPartialReply decodes escapes and holds back an incomplete one", () => {
  const say = (raw: string) => mod.readPartialReply(raw).say;
  assert.equal(say(String.raw`{"say":"a\nb \"q\" \\ \/ \t."`), 'a\nb "q" \\ / \t.');
  assert.equal(say(String.raw`{"say":"café"`), "café");
  assert.equal(say('{"say":"ab\\'), "ab");
  assert.equal(say('{"say":"ab\\u'), "ab");
  assert.equal(say('{"say":"ab\\u00'), "ab");
  assert.equal(say('{"say":"ab\\u00e'), "ab");
});

test("R200 F5a: readPartialReply ignores fences before the first brace and nested say keys", () => {
  const say = (raw: string) => mod.readPartialReply(raw).say;
  assert.equal(say("```json\n"), "");
  assert.equal(say('```json\n{"say":"hi'), "hi");
  assert.equal(say('Here it is: {"say":"hi'), "hi");
  assert.equal(say('{"patch":{"say":"no"'), "");
  assert.equal(say('{"patch":{"say":"no","x":[1,{"say":"no"}]},"say":"yes'), "yes");
});

test("R200 F5a: readPartialReply says when the reply acts (top-level pane_act / take_work object)", () => {
  const acts = (raw: string) => mod.readPartialReply(raw).acts;
  assert.equal(acts('{"say":"hi"'), false);
  assert.equal(acts('{"say":"hi","pane_act":'), false);
  assert.equal(acts('{"say":"hi","pane_act":{'), true);
  assert.equal(acts('{"say":"hi","pane_act": {"kind":"cli'), true);
  assert.equal(acts('{"pane_act":{"kind":"click"}'), true);
  assert.equal(acts('{"say":"hi","take_work":{"instr'), true);
  assert.equal(acts('{"say":"hi","pane_act": null,"patch":null}'), false);
  assert.equal(acts('{"say":"hi","take_work":null}'), false);
  assert.equal(acts('{"patch":{"pane_act":{"kind":"click"}}'), false);
  assert.equal(acts(String.raw`{"say":"write \"pane_act\":{ here"`), false);
});

test("R200 F5a: five pieces of a reply give growing partials; the final answer is unchanged", async () => {
  const s = setup();
  let asked: Promise<unknown> | undefined;
  try {
    idle(await s.partial());
    const answer = s.assist.ask({ screen: "team", text: "hello" } as Ask);
    asked = answer;
    const call = await s.model.call(0);
    const sink = sinkOf(call);
    const before = await s.partial();
    assert.deepEqual([before.active, before.seq, before.say ?? ""], [true, 0, ""]);
    const msgId = before.msg_id;
    assert.ok(msgId, "msg_id while being written");

    sink(delta('{"say":"'));
    const p1 = await s.partial();
    assert.deepEqual([p1.active, p1.seq, p1.say ?? ""], [true, 0, ""]);

    sink(delta("Hel"));
    const p2 = await s.partial();
    assert.equal(p2.active, true);
    assert.equal(bare(p2.say), "Hel");
    assert.ok(p2.seq > 0);

    sink(delta("lo th"));
    const p3 = await s.partial("team", p2.seq);
    assert.equal(bare(p3.say), "Hello th", "the whole text so far, not the new piece only");
    assert.ok(p3.seq > p2.seq);

    sink(delta("ere"));
    const p4 = await s.partial("team", p3.seq);
    assert.equal(bare(p4.say), "Hello there");
    assert.ok(p4.seq > p3.seq);
    assert.equal(p4.msg_id, msgId);

    sink(delta('"}'));
    const p5 = await s.partial("team", p4.seq);
    assert.deepEqual([p5.active, p5.seq, p5.say], [true, p4.seq, undefined], "nothing new: no say");
    assert.equal(bare((await s.partial("team", p4.seq - 1)).say), "Hello there");

    sink({ type: "message_end", data: { content: [{ type: "text", text: '{"say":"Hello there"}' }] } });
    call.finish('{"say":"Hello there"}');
    const done = await answer;
    assert.equal(done.say, "Kheira: Hello there");
    assert.equal(done.msg_id, msgId);
    idle(await s.partial());
    call.onEvent?.(delta('{"say":"late'));
    idle(await s.partial());
    assert.ok(!("replyPieceSinkFor" in assistMod), "no lookup of a turn's piece sink by session: the pieces travel with the call");
    const history = await s.assist.history("team");
    assert.deepEqual(history.map((m) => [m.role, m.text]), [["owner", "hello"], ["agent", "Kheira: Hello there"]]);

    // the next turn's seq is never one used before
    const again = s.assist.ask({ screen: "team", text: "hello again" } as Ask);
    asked = again;
    const call2 = await s.model.call(1);
    sinkOf(call2)(delta('{"say":"Hi'));
    const q = await s.partial();
    assert.equal(bare(q.say), "Hi");
    assert.ok(q.seq > p4.seq, `seq grows across turns (${q.seq} > ${p4.seq})`);
    assert.notEqual(q.msg_id, msgId);
    call2.finish('{"say":"Hi"}');
    await again;
  } finally {
    s.model.release();
    await asked?.catch(() => undefined);
  }
});

test("R200 F5a: message_end starts a fresh reply text; a tool start drops the half step", async () => {
  const s = setup();
  let asked: Promise<unknown> | undefined;
  try {
    asked = s.assist.ask({ screen: "team", text: "hello" } as Ask);
    const call = await s.model.call(0);
    const sink = sinkOf(call);
    sink(delta('{"say":"Let me look'));
    const a = await s.partial();
    assert.equal(bare(a.say), "Let me look");
    sink({ type: "tool_execution_start", data: {} });
    const b = await s.partial("team", a.seq);
    assert.equal(b.active, true);
    assert.equal(b.say, "");
    assert.ok(b.seq > a.seq);
    sink({ type: "message_end", data: { content: [{ type: "text", text: '{"say":"Let me look' }] } });
    sink(delta('{"say":"Found it'));
    const c = await s.partial("team", b.seq);
    assert.equal(bare(c.say), "Found it");
    sink({ type: "message_end", data: { content: [{ type: "text", text: '{"say":"Found it"}' }] } });
    sink(delta('{"say":"All good'));
    assert.equal(bare((await s.partial()).say), "All good");
  } finally {
    s.model.release();
    await asked?.catch(() => undefined);
  }
});

const paneSetup = () => {
  const ops: unknown[] = [];
  const s = setup({ paneAct: async (op: unknown) => (ops.push(op), "clicked") });
  return { ...s, ops };
};
const onPane = (text: string) => ({ screen: "operate", text, canvas: [{ node: "n1", pane_id: "p1" }] }) as Ask;

test("R200 F5a: a reply that carries pane_act gives no partial, and the follow-up model calls never stream", async () => {
  const s = paneSetup();
  let asked: Promise<unknown> | undefined;
  try {
    asked = s.assist.ask(onPane("hello"));
    const call = await s.model.call(0);
    const sink = sinkOf(call);
    sink(delta('{"say":"One moment",'));
    assert.equal((await s.partial("operate")).active, true, "plain words stream until the reply turns out to act");
    sink(delta('"pane_act":{'));
    idle(await s.partial("operate"));
    sink(delta('"node":"n1","pane_id":"p1","kind":"click","ref":"e1"}}'));
    idle(await s.partial("operate"));
    call.finish('{"say":"One moment","pane_act":{"node":"n1","pane_id":"p1","kind":"click","ref":"e1"}}');
    const next = await s.model.call(1);
    next.onEvent?.(delta('{"say":"I clicked it'));
    idle(await s.partial("operate"));
    s.model.release();
    await asked;
    assert.ok(s.ops.length >= 1, "the pane action ran");
    idle(await s.partial("operate"));
  } finally {
    s.model.release();
    await asked?.catch(() => undefined);
  }
});

test("R200 F5a: a reply that carries take_work gives no partial", async () => {
  const s = setup();
  let asked: Promise<unknown> | undefined;
  try {
    asked = s.assist.ask({ screen: "team", text: "hello" } as Ask);
    const sink = sinkOf(await s.model.call(0));
    sink(delta('{"take_work":{"instruction":"x"'));
    idle(await s.partial());
    sink(delta('},"say":"I will do it'));
    idle(await s.partial());
  } finally {
    s.model.release();
    await asked?.catch(() => undefined);
  }
});

test("R200 F5a: words that ask for an action with a pane open never stream, even before pane_act arrives", async () => {
  const s = paneSetup();
  let asked: Promise<unknown> | undefined;
  try {
    asked = s.assist.ask(onPane("click the Save button"));
    const call = await s.model.call(0);
    idle(await s.partial("operate"));
    call.onEvent?.(delta('{"say":"Clicking'));
    idle(await s.partial("operate"));
    s.model.release();
    await asked;
    assert.ok(!("first_say_ms" in (JSON.parse(s.timing()) as object)), "nothing streamed: no first_say_ms");
    // CC6: the turn gets the step observer, and the piece sent through it above still did not stream
    assert.equal(typeof call.onEvent, "function");
  } finally {
    s.model.release();
    await asked?.catch(() => undefined);
  }
});

test("R200 F5a: Stop ends the partial at once and later pieces are ignored", async () => {
  const s = setup({ control: { cancel: async () => true } });
  let asked: Promise<unknown> | undefined;
  try {
    asked = s.assist.ask({ screen: "team", text: "hello" } as Ask);
    const sink = sinkOf(await s.model.call(0));
    sink(delta('{"say":"Hel'));
    assert.equal((await s.partial()).active, true);
    await s.assist.command!({ screen: "team", command: "stop", text: "" });
    idle(await s.partial());
    sink(delta("lo there"));
    idle(await s.partial());
    s.model.release();
    await asked.catch(() => undefined);
    idle(await s.partial());
  } finally {
    s.model.release();
    await asked?.catch(() => undefined);
  }
});

test("R200 F5a: the assist timing line carries first_say_ms when the reply streamed", async () => {
  const s = setup();
  const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  let asked: Promise<unknown> | undefined;
  try {
    asked = s.assist.ask({ screen: "team", text: "hello" } as Ask);
    const call = await s.model.call(0);
    const sink = sinkOf(call);
    for (const piece of ['{"say":"He', "llo ", "the", "re", '"}']) {
      sink(delta(piece));
      await wait(60);
    }
    await wait(60);
    call.finish('{"say":"Hello there"}');
    await asked;
    const line = s.timing();
    console.log(line);
    const t = JSON.parse(line) as { first_say_ms?: number; total_ms: number };
    assert.equal(typeof t.first_say_ms, "number");
    assert.ok(t.first_say_ms! >= 0);
    assert.ok(t.first_say_ms! < t.total_ms - 150, `first_say_ms ${t.first_say_ms} well before total_ms ${t.total_ms}`);
  } finally {
    s.model.release();
    await asked?.catch(() => undefined);
  }
});
