// R110b review (Kheira v1.0.4 follow-up): the overlord waits for a minion's agent turn 20 minutes, but an explore turn (the whole
// exploring session runs inside it, up to the explore maximum) waits the explore maximum plus 5 minutes. Mock timers, no real waiting.
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { EXPLORE_MAX_MS } from "../../mission/src/learn/explore.ts";
import { AGENT_TURN_WAIT_MS, createChatAgentTurns, EXPLORE_TURN_WAIT_MS } from "./wire_ui_overlord.ts";

const MIN = 60_000;

function rig() {
  const sent: Array<{ node: string; payload: Record<string, unknown> }> = [];
  const t = createChatAgentTurns({ sendRun: async (node, payload) => void sent.push({ node, payload }) });
  return { t, sent };
}
const state = (p: Promise<unknown>) => {
  const s = { settled: false, ok: false, msg: "" };
  p.then(() => ((s.settled = true), (s.ok = true)), (e: Error) => ((s.settled = true), (s.msg = e.message)));
  return s;
};
const flush = () => new Promise<void>((r) => setImmediate(r));

test("the waits: 20 minutes for an ordinary turn, the explore maximum plus 5 minutes for an explore turn", () => {
  assert.equal(AGENT_TURN_WAIT_MS, 20 * MIN);
  assert.equal(EXPLORE_TURN_WAIT_MS, EXPLORE_MAX_MS + 5 * MIN);
  assert.ok(EXPLORE_TURN_WAIT_MS > AGENT_TURN_WAIT_MS);
});

test("an ordinary turn to a minion gives up after 20 minutes", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { t } = rig();
    const s = state(t.remote("n1", { prompt: "what is my disk space", session_id: "chat-1" }));
    mock.timers.tick(20 * MIN - 1);
    await flush();
    assert.equal(s.settled, false);
    mock.timers.tick(1);
    await flush();
    assert.equal(s.settled, true);
    assert.match(s.msg, /did not answer in 1200 s/);
  } finally {
    mock.timers.reset();
  }
});

test("an explore turn to a minion is still waited for after 20 minutes and gives up at the explore maximum plus 5 minutes", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { t, sent } = rig();
    const s = state(t.remote("n1", { prompt: "use exploring skill to explore the god eye view", session_id: "chat-1" }));
    await flush();
    assert.equal(sent.length, 1);
    mock.timers.tick(EXPLORE_TURN_WAIT_MS - 1);
    await flush();
    assert.equal(s.settled, false, "still waiting after 35 minutes less 1 ms");
    mock.timers.tick(1);
    await flush();
    assert.equal(s.settled, true);
    assert.match(s.msg, new RegExp(`did not answer in ${EXPLORE_TURN_WAIT_MS / 1000} s`));
  } finally {
    mock.timers.reset();
  }
});

test("an explore turn's answer from the minion reaches the waiting call (also when it comes late)", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { t, sent } = rig();
    const p = t.remote("n1", { prompt: "explore this app for 25 minutes", session_id: "chat-1" });
    await flush();
    mock.timers.tick(25 * MIN);
    const id = String(sent[0]!.payload.request_id);
    assert.equal(t.onOut({ request_id: id, agent_turn_result: { text: "I mapped it." } }, "n1"), true);
    assert.deepEqual(await p, { text: "I mapped it." });
    // an ordinary turn's answer works as before
    const q = t.remote("n1", { prompt: "hello", session_id: "chat-1" });
    await flush();
    assert.equal(t.onOut({ request_id: String(sent[1]!.payload.request_id), agent_turn_result: { text: "hi" } }, "n1"), true);
    assert.deepEqual(await q, { text: "hi" });
    assert.equal(t.onOut({ request_id: "x", something: 1 }, "n1"), false);
  } finally {
    mock.timers.reset();
  }
});

test("a work task's turn (session work:...) is never an explore turn, whatever it says", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { t } = rig();
    const s = state(t.remote("n1", { prompt: "explore the app", session_id: "work:t1" }));
    mock.timers.tick(20 * MIN);
    await flush();
    assert.equal(s.settled, true);
  } finally {
    mock.timers.reset();
  }
});
