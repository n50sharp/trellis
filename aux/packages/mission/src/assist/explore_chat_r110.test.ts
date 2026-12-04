// R110b (Kheira v1.0.4): exploring from chat uses 15 minutes by default and 30 at most (the owner's own "for N minutes" wins inside
// that), and when the agent has mapped what it can, Kheira sweeps the feature list (one skill per feature) with the time that is left
// and puts what it saved and skipped in the last message.
import assert from "node:assert/strict";
import test from "node:test";
import { EXPLORE_DEFAULT_MS, EXPLORE_MAX_MS, exploreLimitMs } from "../learn/explore.ts";
import { EXPLORE_CHAT_DEFAULT_MINUTES, EXPLORE_CHAT_MAX_MINUTES, createExploreChat, exploreClosing, matchExplore, type ExplorePaneRow, type ExploreSessionPort } from "./explore_chat.ts";

const MC: ExplorePaneRow = { pane_id: "p1", app: "https://mc.test", title: "Mission Control", owner_opened: true, in_canvas: true };

test("R110b: every explore path has the same limits: chat default 15 and max 30 minutes, equal to the session's exploreLimitMs", () => {
  assert.equal(EXPLORE_CHAT_DEFAULT_MINUTES, 15);
  assert.equal(EXPLORE_CHAT_MAX_MINUTES, 30);
  assert.equal(EXPLORE_CHAT_DEFAULT_MINUTES * 60_000, EXPLORE_DEFAULT_MS);
  assert.equal(EXPLORE_CHAT_MAX_MINUTES * 60_000, EXPLORE_MAX_MS);
  assert.deepEqual(matchExplore("explore this app"), { minutes: 15 });
  assert.deepEqual(matchExplore("explore this app for 40 minutes"), { minutes: 30 });
  assert.deepEqual(matchExplore("explore this app for 20 minutes"), { minutes: 20 });
  assert.deepEqual(matchExplore("explore this app for 1 minute"), { minutes: 1 });
  // whatever the chat asks for is what the session's limit allows
  for (const m of [matchExplore("explore this app")!, matchExplore("explore this app for 40 minutes")!, matchExplore("explore this app for 20 minutes")!]) {
    assert.equal(exploreLimitMs(m.minutes), m.minutes * 60_000);
  }
});

function rig(o: { sweepMsg?: string; sweepThrows?: boolean; turnMs?: number; stopAfterTurns?: number } = {}) {
  const log: string[] = [];
  const prompts: string[] = [];
  let clock = 5_000_000;
  const startedAt = clock;
  let startMinutes = 0;
  let active = false;
  let turns = 0;
  const session: ExploreSessionPort = {
    panes: () => [MC],
    async start(p) {
      startMinutes = p.minutes;
      active = true;
      return { session_id: "s1", pane_id: p.pane_id, app: "Mission Control", ends_at: new Date(startedAt + p.minutes * 60_000).toISOString(), minutes: p.minutes };
    },
    status: () => ({ active, steps: 3 }),
    async sweep(sid, limitMs) {
      log.push(`sweep:${sid}:${Math.round(limitMs / 60_000)}`);
      if (o.sweepThrows) throw new Error("the page went away");
      return {
        saved: ["Show Flights", "Show Vessels"],
        skipped: [{ name: "Weather", why: "the time was up" }, { name: "Contacts", why: "it did nothing I could see" }],
        timeUp: true,
        message: o.sweepMsg ?? "unused",
      };
    },
    async finish() {
      log.push("finish");
      active = false;
      return { saved: [{ title: "Mission Control", steps: 3 }, { title: "Show Flights", steps: 1 }, { title: "Show Vessels", steps: 1 }], steps: 5, refused: 0 };
    },
  };
  const chat = createExploreChat({
    session,
    now: () => clock,
    setTimer: () => () => undefined,
    prompt: (p) => `${p.kind}|${p.minutes_left}`,
    async turn(req) {
      turns++;
      log.push("turn");
      prompts.push(req.prompt);
      clock += o.turnMs ?? 2 * 60_000;
      return { text: "mapped the menus", stop_reason: "end" };
    },
    stallTurns: o.stopAfterTurns ?? 1,
  });
  return { chat, log, prompts, startMinutes: () => startMinutes, turns: () => turns };
}

test("R110b: chat explore without minutes starts a 15-minute session", async () => {
  const r = rig();
  await r.chat({ text: "explore this app", session_id: "chat:x" });
  assert.equal(r.startMinutes(), 15);
  const r2 = rig();
  await r2.chat({ text: "explore this app for 40 minutes", session_id: "chat:x" });
  assert.equal(r2.startMinutes(), 30);
});

test("R110b: when the agent is done, Kheira runs the feature sweep with the time that is left, before it saves the last skill", async () => {
  const r = rig();
  const out = await r.chat({ text: "explore this app for 20 minutes", session_id: "chat:x" });
  assert.equal(r.log[0], "turn");
  const sweep = r.log.find((l) => l.startsWith("sweep:"));
  assert.ok(sweep, r.log.join(","));
  assert.match(sweep!, /^sweep:s1:\d+$/);
  assert.ok(r.log.indexOf(sweep!) < r.log.indexOf("finish"), "sweep comes before finish");
  // 20 minutes, one 2-minute turn: the sweep gets what is left, more than half of the session
  assert.ok(Number(sweep!.split(":")[2]) >= 10 && Number(sweep!.split(":")[2]) <= 18, sweep);
  assert.ok(out && out.includes("Show Flights") && out.includes("Show Vessels"), out ?? "null");
  assert.ok(out!.includes("Weather") && out!.includes("Contacts") && out!.includes("it did nothing I could see"), out ?? "null");
});

test("R110b: the agent's turns stop at half of the time, so the sweep always gets its share", async () => {
  const r = rig({ turnMs: 1 * 60_000, stopAfterTurns: 99 });
  await r.chat({ text: "explore this app for 10 minutes", session_id: "chat:x" });
  // each 1-minute turn is told how much of ITS half is left; the first is told 5 (not 10)
  assert.equal(r.prompts[0], "first|5");
  const sweep = r.log.find((l) => l.startsWith("sweep:"))!;
  assert.ok(Number(sweep.split(":")[2]) >= 4, sweep);
});

test("R110b: a sweep that fails does not lose the session: it is still finished and saved, and the owner is told", async () => {
  const r = rig({ sweepThrows: true });
  const out = await r.chat({ text: "explore this app", session_id: "chat:x" });
  assert.equal(r.log.at(-1), "finish");
  assert.ok(out && /Mission Control/.test(out) && /the page went away/.test(out), out ?? "null");
});

test("R110b: exploreClosing names every saved and every skipped feature in plain words", () => {
  const out = exploreClosing(
    "God's Eye View",
    { saved: [{ title: "Show Flights", steps: 1 }], steps: 1, refused: 0 },
    "",
    undefined,
    { saved: ["Show Flights"], skipped: [{ name: "Weather", why: "the time was up" }, { name: "Contacts", why: "it did nothing I could see" }], timeUp: true, message: "" },
  );
  assert.match(out, /Show Flights/);
  assert.match(out, /Weather/);
  assert.match(out, /Contacts \(it did nothing I could see\)/);
  const none = exploreClosing("X", { saved: [{ title: "X", steps: 2 }], steps: 2, refused: 0 }, "", undefined, { saved: ["A"], skipped: [], timeUp: false, message: "" });
  assert.match(none, /every clickable feature/);
});

test("R110b: a sweep that did not run is said so in the closing, never 'I went through every clickable feature'", () => {
  const out = exploreClosing("X", { saved: [{ title: "X", steps: 2 }], steps: 2, refused: 0 }, "", undefined, { saved: [], skipped: [], timeUp: false, message: "", notRun: "the exploring had already ended" });
  assert.match(out, /did not go through the clickable features/i);
  assert.match(out, /already ended/);
  assert.doesNotMatch(out, /every clickable feature/);
});
