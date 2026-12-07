// RX review (7 Dec): exploring from chat (explore_chat.ts).
//  B1: with a Kheira pane AND an attached add-on tab both titled "God's Eye View", the owner's words cannot pick one and the
//      attached tab wins even when the owner says "in Kheira's own pane (not my attached browser tab)" (effibit01 pass #6).
//  B2: after the owner's /stop ends the agent turn (E_CANCELLED), the chat still runs finish -> verify (test runs that click
//      in the owner's tab) -> review (effibit01 18:43:01Z /stop, closing with test runs at 18:44:26Z).
//  B3: when the agent's half of the time is up and no `cancel` is wired (wire_ui_overlord.ts:668, wire_ui_minion.ts:573 pass
//      none), Kheira's feature sweep starts on the pane while the agent turn is still running on the same pane.
// Card t_13f3b8df (v1.0.12) made these pass; B3 is split in two below (see there), and B2b/B2c add the Watch/Learn Stop and /stop's "cancelled".
import assert from "node:assert/strict";
import test from "node:test";
import { stopExploring } from "../learn/explore_stop.ts";
import { chooseExplorePane, createExploreChat, type ExplorePaneRow, type ExploreSessionPort } from "./explore_chat.ts";

const KHEIRA: ExplorePaneRow = { pane_id: "p-01M963AWM4JSC6NDTKE9X6N9QX", app: "http://127.0.0.1:42003", title: "God's Eye View", owner_opened: true, in_canvas: true };
const TAB: ExplorePaneRow = { pane_id: "x-128650742-b85548", app: "http://127.0.0.1:42003", title: "God's Eye View", url: "http://127.0.0.1:42003/", owner_opened: true, in_canvas: false, via_addon: true };

test("RX-B1: 'in Kheira's own pane (not my attached browser tab)' still explores the attached tab", () => {
  const ask = "explore God's Eye View for 15 minutes in Kheira's own God's Eye View pane (not my attached browser tab), focus on turning the Live Flights layer on, and save what you find as skills";
  const got = chooseExplorePane([KHEIRA, TAB], KHEIRA.pane_id, ask, TAB.pane_id);
  assert.deepEqual(got, { pane: KHEIRA }, `chose ${JSON.stringify(got)}`);
});

function port(log: string[], o: { active: () => boolean }): ExploreSessionPort {
  return {
    panes: () => [KHEIRA],
    async start(p) {
      log.push("start");
      return { session_id: "s1", pane_id: p.pane_id, app: "God's Eye View", ends_at: new Date(Date.now() + 15 * 60_000).toISOString(), minutes: 15 };
    },
    status: () => ({ active: o.active(), steps: 3 }),
    async sweep() {
      log.push("sweep");
      return { saved: [], skipped: [], timeUp: true, message: "" };
    },
    async finish() {
      log.push("finish");
      return { saved: [{ title: "God's Eye View", steps: 1 }], steps: 1, refused: 0 };
    },
    async verify() {
      log.push("verify");
      return [{ title: "God's Eye View", status: "working", words: "working" }];
    },
    async review() {
      log.push("review");
      return undefined;
    },
  };
}

test("RX-B2: /stop cancels the agent turn, but finish/verify/review still run (test runs keep clicking in the owner's tab)", async () => {
  const log: string[] = [];
  const chat = createExploreChat({
    session: port(log, { active: () => true }),
    setTimer: () => () => undefined,
    async turn() {
      log.push("turn");
      throw Object.assign(new Error("turn cancelled by /stop"), { code: "E_CANCELLED" });
    },
  });
  const out = await chat({ text: "explore God's Eye View for 15 minutes", session_id: "minion-page" });
  assert.ok(out);
  assert.deepEqual(log, ["start", "turn", "finish"], `after /stop nothing more should touch the tab; actual: ${log.join(" -> ")}`);
});

// RX-B3 as the reviewer wrote it can never pass (nothing ever ends its turn), so it is split into what the fix promises:
// (a) the turn is cancelled and has ended before the sweep; (b) a turn that does not end leaves the pane to the agent: no sweep, no test runs.
test("RX-B3a: half-time reached: the agent turn is cancelled and has ended before Kheira's sweep acts on the same pane", async () => {
  const log: string[] = [];
  let turnSettled = false;
  let turnRunningWhenSweepStarted: boolean | undefined;
  let end: (() => void) | undefined;
  const base = port(log, { active: () => true });
  const session: ExploreSessionPort = {
    ...base,
    async sweep(id, ms, pass) {
      turnRunningWhenSweepStarted = !turnSettled;
      return base.sweep!(id, ms, pass);
    },
  };
  const chat = createExploreChat({
    session,
    setTimer: (fn) => {
      const t = setTimeout(fn, 5);
      return () => clearTimeout(t);
    },
    turn: () =>
      new Promise((resolve) => {
        end = () => {
          turnSettled = true;
          resolve({ text: "", stop_reason: "cancelled_by_kheira" });
        };
      }),
    cancel: () => end?.(),
  });
  await chat({ text: "explore God's Eye View for 15 minutes", session_id: "chat:x" });
  assert.equal(log.includes("sweep"), true);
  assert.equal(turnRunningWhenSweepStarted, false, "the agent turn must be over before Kheira's sweep acts on the same pane");
});

test("RX-B3b: half-time reached and the turn does not end: no sweep and no test runs on the pane the agent still uses", async () => {
  const log: string[] = [];
  const chat = createExploreChat({
    session: port(log, { active: () => true }),
    setTimer: (fn) => {
      const t = setTimeout(fn, 5);
      return () => clearTimeout(t);
    },
    turn: () => new Promise(() => undefined),
  });
  const out = await chat({ text: "explore God's Eye View for 15 minutes", session_id: "chat:y" });
  assert.deepEqual(log, ["start", "finish", "review"], log.join(" -> "));
  assert.match(String(out), /still busy on the page/);
});

test("RX-B2b: the owner's /stop as a 'cancelled' turn, or Watch/Learn's Stop on the pane, ends the whole session with one plain line", async () => {
  const log: string[] = [];
  const chat = createExploreChat({
    session: port(log, { active: () => true }),
    setTimer: () => () => undefined,
    async turn() {
      log.push("turn");
      return { text: "", stop_reason: "cancelled" };
    },
  });
  const out = await chat({ text: "explore God's Eye View for 15 minutes", session_id: "chat:b2b" });
  assert.deepEqual(log, ["start", "turn", "finish"]);
  assert.equal(out, "Stopped exploring God's Eye View as you asked: nothing more was pressed, tested or saved.");

  const log2: string[] = [];
  let finishSave: unknown;
  const base = port(log2, { active: () => true });
  const chat2 = createExploreChat({
    session: { ...base, async finish(id, o) { finishSave = o?.save; return base.finish(id, o); } },
    setTimer: () => () => undefined,
    cancel: () => void log2.push("cancel"),
    turn: () => {
      log2.push("turn");
      setTimeout(() => stopExploring(KHEIRA.pane_id), 5); // Watch/Learn's Stop names the pane
      return new Promise(() => undefined);
    },
  });
  const out2 = await chat2({ text: "explore God's Eye View for 15 minutes", session_id: "chat:b2c" });
  assert.deepEqual(log2, ["start", "turn", "cancel", "finish"]);
  assert.equal(finishSave, false, "a stop saves nothing more");
  assert.match(String(out2), /^Stopped exploring God's Eye View/);
});
