// D96 (Kheira v1.0.4): the closing message of an explore chat lists each saved skill with its test result, and says in one plain line
// how the test runs went. The tests run AFTER finish, in the time left; the sweep keeps 20% of the time left for them.
import assert from "node:assert/strict";
import test from "node:test";
import { createExploreChat, TEST_RESERVE_SHARE, testsMessage, type ExplorePaneRow, type ExploreSessionPort, type SkillTestRun } from "./explore_chat.ts";

const MC: ExplorePaneRow = { pane_id: "p1", app: "https://mc.test", title: "Mission Control", owner_opened: true, in_canvas: true };
const T0 = 1_000_000;
const LIMIT = 10 * 60_000;

const TESTS: SkillTestRun[] = [
  { title: "Use Flights", status: "working", words: "working" },
  { title: "Open Menu", status: "not_working", words: "not working yet: Step 2: Layers not found. The page shows: button Help." },
  { title: "Save Order", status: "untested", words: "untested: may change data" },
];

function rig(o: { sweep?: boolean; verify?: "ok" | "throw" | "none"; saved?: Array<{ title: string; steps: number }> }) {
  const log: string[] = [];
  const calls: { sweep?: number; verify?: number; finishAt?: number; verifyAt?: number } = {};
  let clock = T0;
  const session: ExploreSessionPort = {
    panes: () => [MC],
    async start(p) {
      return { session_id: "s1", pane_id: p.pane_id, app: "Mission Control", ends_at: new Date(T0 + LIMIT).toISOString(), minutes: p.minutes };
    },
    status: () => ({ active: false, steps: 3 }),
    async finish() {
      log.push("finish");
      return { saved: o.saved ?? [{ title: "Use Flights", steps: 2 }, { title: "Open Menu", steps: 3 }, { title: "Save Order", steps: 1 }], steps: 6, refused: 0 };
    },
  };
  if (o.sweep !== false) {
    session.sweep = async (_id, limitMs) => {
      log.push("sweep");
      calls.sweep = limitMs;
      // D108d: a pass that ran out of time ends the rounds (a pass with time left starts another round)
      return { saved: [], skipped: [], timeUp: true } as never;
    };
  }
  if (o.verify === "ok" || o.verify === "throw") {
    session.verify = async (_id, limitMs) => {
      log.push("verify");
      calls.verify = limitMs;
      if (o.verify === "throw") throw new Error("pane gone");
      return TESTS;
    };
  }
  const chat = createExploreChat({
    session,
    now: () => clock,
    setTimer: () => () => undefined,
    async turn() {
      clock += 6 * 60_000; // past the agent's half
      return { text: "mapped", stop_reason: "end" };
    },
  });
  return { chat, log, calls };
}

const ASK = "explore this app for 10 minutes";

test("closing lists each skill with its test status and one plain tests line", async () => {
  const r = rig({ verify: "ok" });
  const out = (await r.chat({ text: ASK, session_id: "c" }))!;
  assert.ok(out.includes('"Use Flights" (2 steps, working)'), out);
  assert.ok(out.includes("untested: may change data"), out);
  assert.ok(out.includes("I ran each skill once to test it: 1 working, 1 not working yet, 1 untested."), out);
  assert.ok(out.includes("Step 2: Layers not found"), out);
});

test("verify runs after finish with the time left; the sweep gets at most 80% of the time left", async () => {
  const r = rig({ verify: "ok" });
  await r.chat({ text: ASK, session_id: "c" });
  assert.deepEqual(r.log, ["sweep", "finish", "verify"]);
  assert.ok(r.calls.verify! > 0 && r.calls.verify! <= LIMIT, String(r.calls.verify));
  const left = LIMIT - 6 * 60_000;
  assert.equal(r.calls.verify, left);
  assert.ok(r.calls.sweep! <= left * TEST_RESERVE_SHARE, String(r.calls.sweep));
  assert.equal(r.calls.sweep, Math.floor(left * 0.8));
});

test("a port without verify keeps the old closing text and the sweep gets all the time left", async () => {
  const r = rig({ verify: "none" });
  const out = (await r.chat({ text: ASK, session_id: "c" }))!;
  assert.ok(out.includes('"Use Flights" (2 steps)'), out);
  assert.ok(!out.includes("I ran each skill once"), out);
  assert.ok(!out.includes("(2 steps,"), out);
  assert.equal(r.calls.sweep, LIMIT - 6 * 60_000);
  assert.deepEqual(r.log, ["sweep", "finish"]);
});

test("a verify that throws still gives the normal closing message", async () => {
  const r = rig({ verify: "throw" });
  const out = (await r.chat({ text: ASK, session_id: "c" }))!;
  assert.ok(out.includes("Exploring Mission Control is finished"), out);
  assert.ok(out.includes('"Use Flights" (2 steps)'), out);
  assert.ok(!out.includes("I ran each skill once"), out);
});

test("verify is not called when nothing was saved", async () => {
  const r = rig({ verify: "ok", saved: [] });
  const out = (await r.chat({ text: ASK, session_id: "c" }))!;
  assert.ok(!r.log.includes("verify"));
  assert.ok(out.includes("nothing was saved"), out);
});

test("testsMessage: empty list is empty, zero counts are left out", () => {
  assert.equal(testsMessage([]), "");
  const m = testsMessage([TESTS[0]!]);
  assert.match(m, /^I ran each skill once to test it: 1 working\./);
  assert.ok(!m.includes("not working yet"), m);
});
