// R181 (Kheira v1.0.20): a message sent while the agent is still answering waits for its turn instead of being refused.
// Owner (8 Dec): "the agent can go into a loop and stuck when i asked a few questions in a row". On effibit01 each message sent
// mid-turn was refused by the agent runtime ("turn already running for session ...", HTTP 500), its line stayed unanswered and
// the next answer landed under the wrong question. The fake runtime below refuses an overlapping turn exactly like loop.ts runTurn.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { handleAssist } from "./api.ts";
import { createAssist, type AssistControl } from "./assist.ts";
import { ChatDropped, ChatQueueFull, createChatQueue, MAX_WAITING, NOT_SENT_STOPPED } from "./turn_queue.ts";

/** A fake agent runtime: one turn per session at a time (a second one is refused with E_CONFLICT, as loop.ts runTurn does). */
function busyRuntime(ms = 30) {
  const running = new Set<string>();
  const prompts: string[] = [];
  let refused = 0;
  const runTurn = async (prompt: string, opts: { session_id: string }): Promise<string> => {
    if (running.has(opts.session_id)) {
      refused++;
      throw Object.assign(new Error(`turn already running for session ${opts.session_id}`), { code: "E_CONFLICT" });
    }
    running.add(opts.session_id);
    try {
      const q = [...prompt.matchAll(/Owner: Q(\d+)/g)].at(-1)?.[1] ?? "?"; // the owner's line of this turn is the last one
      prompts.push(`Q${q}`);
      await new Promise((r) => setTimeout(r, ms));
      return JSON.stringify({ say: `A${q}`, patch: null });
    } finally {
      running.delete(opts.session_id);
    }
  };
  return { runTurn, prompts, refusedCount: () => refused };
}

test("five quick questions in a row: five answers, in order, each under its own question, nothing refused", async () => {
  const rt = busyRuntime();
  const a = createAssist({ runTurn: rt.runTurn, agentName: () => "" });
  const asks = [1, 2, 3, 4, 5].map((i) => a.ask({ screen: "team", text: `Q${i}: what is ${i} plus 1?` }));
  const out = await Promise.all(asks);
  assert.deepEqual(out.map((o) => o.say), ["A1", "A2", "A3", "A4", "A5"]);
  assert.equal(rt.refusedCount(), 0, "the runtime never saw two turns at once");
  assert.deepEqual(rt.prompts, ["Q1", "Q2", "Q3", "Q4", "Q5"], "the agent got them in the order they were sent");
  const h = (await a.history("team")).map((m) => `${m.role}: ${m.text.replace(/: what is.*$/, "")}`);
  assert.deepEqual(h, ["owner: Q1", "agent: A1", "owner: Q2", "agent: A2", "owner: Q3", "agent: A3", "owner: Q4", "agent: A4", "owner: Q5", "agent: A5"]);
});

test("a stop typed while the helper answers stops it at once and drops the messages still waiting", async () => {
  const cancels: string[] = [];
  let release: () => void = () => undefined;
  const runTurn = async (): Promise<string> => {
    await new Promise<void>((r) => (release = r));
    return JSON.stringify({ say: "late answer", patch: null });
  };
  const control: AssistControl = {
    cancel: async (sid) => {
      cancels.push(sid);
      release();
      return true;
    },
  };
  const a = createAssist({ runTurn, control, agentName: () => "" });
  const first = a.ask({ screen: "team", text: "first question, a slow one" });
  await new Promise((r) => setTimeout(r, 10));
  const waiting = a.ask({ screen: "team", text: "second question" });
  await new Promise((r) => setTimeout(r, 10));
  const t0 = Date.now();
  const stop = await a.ask({ screen: "team", text: "stop" });
  assert.ok(Date.now() - t0 < 1000, "the stop did not wait behind the answer");
  assert.match(stop.say, /^Stopped\./);
  assert.match(stop.say, /1 waiting message was not sent\./);
  assert.equal(cancels.length, 1, "the running turn was cancelled");
  assert.equal((await waiting).say, NOT_SENT_STOPPED);
  assert.equal((await first).say, "Stopped.");
  const h = (await a.history("team")).map((m) => `${m.role}: ${m.text}`);
  assert.ok(!h.some((l) => l.includes("second question")), `the dropped message never went into the chat: ${h.join(" | ")}`);
  assert.ok(h.includes("owner: stop"), "the owner's own words are shown");
});

test("a message to a machine's agent does not wait behind the helper (different agent sessions)", async () => {
  let release: () => void = () => undefined;
  const a = createAssist({
    runTurn: async () => {
      await new Promise<void>((r) => (release = r));
      return JSON.stringify({ say: "helper done", patch: null });
    },
    machines: () => [{ node: "effibit01", name: "effibit01", online: true }],
    machineTurn: async () => "machine answer",
    agentName: () => "",
  });
  const helper = a.ask({ screen: "team", text: "a slow helper question" });
  await new Promise((r) => setTimeout(r, 10));
  const m = await a.ask({ screen: "team", text: "hello machine", to: "machine:effibit01" });
  assert.match(m.say, /machine answer/);
  release();
  assert.equal((await helper).say, "helper done");
});

test("a leftover conflict is a 409 with plain words, never a 500 E_INTERNAL", async () => {
  const srv = http.createServer((req, res) => {
    void handleAssist(req, res, {
      owner: () => "human:owner",
      assist: {
        ask: async () => {
          throw Object.assign(new Error("I am still answering your last message. Wait for that answer, then send this again."), { code: "E_CONFLICT" });
        },
        history: async () => [],
      } as never,
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const port = (srv.address() as AddressInfo).port;
    const res = await fetch(`http://127.0.0.1:${port}/mission/api/assist`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ screen: "team", text: "hi" }) });
    assert.equal(res.status, 409);
    const body = (await res.json()) as { error: { code: string; message: string } };
    assert.equal(body.error.code, "E_CONFLICT");
    assert.match(body.error.message, /still answering/);
  } finally {
    srv.closeAllConnections?.();
    srv.close();
  }
});

test("turn queue: one at a time, arrival order, a full waiting list is refused, a drop rejects only the waiting ones", async () => {
  const q = createChatQueue({ max: 2 });
  const order: string[] = [];
  let open: () => void = () => undefined;
  const first = q.run("c", async () => {
    order.push("1 start");
    await new Promise<void>((r) => (open = r));
    order.push("1 end");
    return 1;
  });
  let waited = 0;
  const second = q.run("c", async () => (order.push("2"), 2), { onWait: () => waited++ });
  const third = q.run("c", async () => (order.push("3"), 3), { onWait: () => waited++ });
  await assert.rejects(q.run("c", async () => 4), (e: unknown) => e instanceof ChatQueueFull && (e as ChatQueueFull).code === "E_CONFLICT");
  assert.equal(waited, 2);
  assert.equal(q.waiting("c"), 2);
  assert.equal(q.busy("other"), false, "another chat is not touched");
  await new Promise((r) => setTimeout(r, 5));
  open();
  assert.deepEqual(await Promise.all([first, second, third]), [1, 2, 3]);
  assert.deepEqual(order, ["1 start", "1 end", "2", "3"]);
  assert.equal(q.busy("c"), false);

  const run = q.run("d", () => new Promise((r) => setTimeout(() => r("ran"), 20)));
  const dropped = q.run("d", async () => "never");
  assert.equal(q.drop("d"), 1);
  await assert.rejects(dropped, (e: unknown) => e instanceof ChatDropped);
  assert.equal(await run, "ran", "the running one is not touched by a drop");
  assert.ok(MAX_WAITING >= 5, "five quick questions fit");
});
