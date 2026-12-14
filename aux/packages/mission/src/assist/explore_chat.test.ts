// Kheira starts the safe exploring session itself, by time, saved to Learned skills.
import assert from "node:assert/strict";
import test from "node:test";
import { EXPLORE_DEFAULT_MS, EXPLORE_MAX_MS, exploreLimitMs } from "../learn/explore.ts";
import { continuedLine, type Continued } from "../learn/explore_skill.ts";
import {
  EXPLORE_CHAT_DEFAULT_MINUTES,
  EXPLORE_CHAT_MAX_MINUTES,
  canvasHint,
  chooseExplorePane,
  createExploreChat,
  exploreClosing,
  explorePrompt,
  extractExploreUrl,
  matchExplore,
  mergeSweeps,
  splitCanvasHint,
  usedMessage,
  type ExplorePaneRow,
  type ExploreSessionPort,
  type SkillTestRun,
} from "./explore_chat.ts";

const MC: ExplorePaneRow = { pane_id: "p1", app: "https://mc.test", title: "Mission Control", owner_opened: true, in_canvas: true };
const OTHER: ExplorePaneRow = { pane_id: "p2", app: "https://other.test", title: "Other app", owner_opened: true, in_canvas: false };

test("matcher: explore / look around / learn this app, minutes default 15, at most 30 (R110)", () => {
  assert.deepEqual(matchExplore("explore this app for 10 minutes"), { minutes: 10 });
  assert.deepEqual(matchExplore("Explore the app that is open in the canvas (Mission Control) for 10 minutes and save what you find as skills."), { minutes: 10 });
  assert.deepEqual(matchExplore("please look around this app"), { minutes: 15 });
  assert.deepEqual(matchExplore("learn this app for 3 min"), { minutes: 3 });
  assert.deepEqual(matchExplore("explore it for 45 minutes"), { minutes: 30 });
  assert.equal(matchExplore("what does explore mean in this app?"), null);
  assert.equal(matchExplore("open Mission Control and click Missions"), null);
  assert.equal(matchExplore(""), null);
  assert.equal(matchExplore(undefined), null);
});

test("canvas hint round trips and does not hide the words", () => {
  const t = `explore this app for 5 minutes\n${canvasHint("p9")}`;
  assert.deepEqual(splitCanvasHint(t), { text: "explore this app for 5 minutes", pane: "p9" });
  assert.deepEqual(matchExplore(t), { minutes: 5 });
  assert.deepEqual(splitCanvasHint("hello"), { text: "hello" });
});

test("pane choice: the canvas app, else the only owner-opened app, else ask or say so", () => {
  assert.deepEqual(chooseExplorePane([MC, OTHER], "p2"), { pane: OTHER });
  assert.deepEqual(chooseExplorePane([MC]), { pane: MC });
  assert.deepEqual(chooseExplorePane([MC, OTHER]), { pane: MC }); // only one of two is shown in a canvas
  const none = chooseExplorePane([{ ...MC, owner_opened: false }]);
  assert.ok("say" in none && /open the app first/i.test(none.say));
  const two = chooseExplorePane([{ ...MC, in_canvas: false }, OTHER]);
  assert.ok("say" in two && /which app/i.test(two.say) && two.say.includes("Mission Control") && two.say.includes("Other app"));
});

/** A fake machine: a session that records the order of things, a clock the turns move, and a turn that can hit the tool cap. */
function rig(o: { panes?: ExplorePaneRow[]; limitMin?: number; turns: Array<{ ms: number; steps: number; stop_reason?: string; text?: string; endSession?: boolean }> }) {
  const log: string[] = [];
  let clock = 1_000_000;
  let active = false;
  let steps = 0;
  const limit = (o.limitMin ?? 10) * 60_000;
  const startedAt = clock;
  const prompts: string[] = [];
  let i = 0;
  const session: ExploreSessionPort = {
    panes: () => o.panes ?? [MC],
    async start(p) {
      log.push(`start:${p.pane_id}:${p.minutes}`);
      active = true;
      return { session_id: "s1", pane_id: p.pane_id, app: "Mission Control", ends_at: new Date(startedAt + limit).toISOString(), minutes: p.minutes };
    },
    status: () => ({ active, steps }),
    async finish() {
      log.push("finish");
      active = false;
      return { saved: steps > 0 ? [{ title: "Mission Control", steps }] : [], steps, refused: 2 };
    },
  };
  const chat = createExploreChat({
    session,
    now: () => clock,
    setTimer: () => () => undefined, // the hard stop is exercised in its own test
    prompt: (p) => `${p.kind}|${p.session_id}|${p.minutes_left}|${p.ask}`,
    async turn(req) {
      log.push(`turn:${active ? "session-active" : "NO-SESSION"}`);
      prompts.push(req.prompt);
      const t = o.turns[Math.min(i++, o.turns.length - 1)]!;
      clock += t.ms;
      steps += t.steps;
      if (t.endSession) active = false;
      if (clock >= startedAt + limit) active = false; // the session ends by itself at its limit
      return { text: t.text ?? "mapped some", stop_reason: t.stop_reason ?? "end" };
    },
  });
  return { chat, log, prompts };
}

const ASK = "explore this app for 10 minutes";

test("explore this app for 10 minutes: no approval card (R210), the session starts BEFORE the first agent turn, guard on, Learned skill listed", async () => {
  const r = rig({ turns: [{ ms: 11 * 60_000, steps: 8 }] });
  const out = await r.chat({ text: ASK, session_id: "chat:x" });
  assert.deepEqual(r.log.slice(0, 2), ["start:p1:10", "turn:session-active"]);
  assert.equal(r.log.filter((l) => l.startsWith("start")).length, 1);
  assert.equal(r.log.at(-1), "finish");
  assert.ok(out && /Learned skills/.test(out) && out.includes('"Mission Control" (8 steps)'), out ?? "null");
  assert.ok(r.prompts[0]!.startsWith("first|s1|"));
});

test("two apps open: it asks which app and starts nothing", async () => {
  const r = rig({ panes: [{ ...MC, in_canvas: false }, OTHER], turns: [{ ms: 1, steps: 1 }] });
  const out = await r.chat({ text: ASK, session_id: "chat:x" });
  assert.match(out ?? "", /which app/i);
  assert.deepEqual(r.log, []);
});

test("the canvas hint names the app when several are open", async () => {
  const r = rig({ panes: [{ ...MC, in_canvas: false }, OTHER], turns: [{ ms: 11 * 60_000, steps: 1 }] });
  await r.chat({ text: `${ASK}\n${canvasHint("p2")}`, session_id: "chat:x" });
  assert.equal(r.log[0], "start:p2:10");
});

test("not an explore request: null, nothing started", async () => {
  const r = rig({ turns: [{ ms: 1, steps: 1 }] });
  assert.equal(await r.chat({ text: "open Missions", session_id: "chat:x" }), null);
  assert.deepEqual(r.log, []);
});

test("a turn that stops at the 50 tool-call cap is continued until the time limit", async () => {
  const cap = (steps: number) => ({ ms: 3 * 60_000, steps, stop_reason: "tool_cap" });
  const r = rig({ turns: [cap(20), cap(20), cap(20), { ms: 3 * 60_000, steps: 5, stop_reason: "tool_cap" }] });
  const out = await r.chat({ text: ASK, session_id: "chat:x" });
  assert.equal(r.log.filter((l) => l.startsWith("turn")).length, 4);
  assert.ok(r.prompts.slice(1).every((p) => p.startsWith("again|s1|")), r.prompts.join(" / "));
  assert.ok(/65 steps/.test(out ?? ""), out ?? "null");
  assert.equal(r.log.at(-1), "finish");
});

test("the agent stops the session itself: no more turns, Kheira still reports what was saved", async () => {
  const r = rig({ turns: [{ ms: 60_000, steps: 6, endSession: true, text: "I saved two skills" }] });
  const out = await r.chat({ text: ASK, session_id: "chat:x" });
  assert.equal(r.log.filter((l) => l.startsWith("turn")).length, 1);
  assert.match(out ?? "", /I saved two skills/);
});

test("a turn that ends early with nothing new, again and again, ends the exploring (the agent has nothing more to find)", async () => {
  const r = rig({ turns: [{ ms: 10_000, steps: 3 }, { ms: 10_000, steps: 0 }] });
  const out = await r.chat({ text: ASK, session_id: "chat:x" });
  assert.equal(r.log.filter((l) => l.startsWith("turn")).length, 4); // one that found something, then three in a row that found nothing
  assert.match(out ?? "", /Learned skills/);
});

test("hard stop at the limit: a turn still running is cancelled and the session is ended and saved", async () => {
  const log: string[] = [];
  let fire: (() => void) | undefined;
  let release!: (v: { text: string }) => void;
  const chat = createExploreChat({
    session: {
      panes: () => [MC],
      start: async (p) => ({ session_id: "s1", pane_id: p.pane_id, app: "Mission Control", ends_at: new Date(Date.now() + 60_000).toISOString(), minutes: 1 }),
      status: () => ({ active: true, steps: 4 }),
      finish: async () => {
        log.push("finish");
        return { saved: [{ title: "Mission Control", steps: 4 }], steps: 4, refused: 0 };
      },
    },
    setTimer: (fn) => {
      fire = fn;
      return () => undefined;
    },
    // Kheira waits for the cancelled turn to END before her own pass; a real cancel ends it, so the fake does too
    // (a fake that never ends the turn would wait on the settle timer, which this fake clock never fires)
    cancel: async (sid) => {
      log.push(`cancel:${sid}`);
      release({ text: "late" });
    },
    prompt: () => "p",
    turn: () => new Promise((resolve) => (release = resolve)),
  });
  const done = chat({ text: ASK, session_id: "chat:x" });
  await new Promise((r) => setImmediate(r));
  fire!();
  const out = await done;
  assert.deepEqual(log, ["cancel:chat:x", "finish"]);
  assert.match(out ?? "", /Learned skills/);
});

test("a turn that throws still ends the session and says so plainly", async () => {
  const log: string[] = [];
  const chat = createExploreChat({
    session: {
      panes: () => [MC],
      start: async (p) => ({ session_id: "s1", pane_id: p.pane_id, app: "Mission Control", ends_at: new Date(Date.now() + 600_000).toISOString(), minutes: 10 }),
      status: () => ({ active: true, steps: 0 }),
      finish: async () => (log.push("finish"), { saved: [], steps: 0, refused: 0 }),
    },
    setTimer: () => () => undefined,
    prompt: () => "p",
    turn: async () => {
      throw new Error("the model is down");
    },
  });
  const out = await chat({ text: ASK, session_id: "chat:x" });
  assert.deepEqual(log, ["finish"]);
  assert.match(out ?? "", /nothing was saved/);
  assert.match(out ?? "", /the model is down/);
});

test("the first prompt starts with the runtime marker, says the session is already started, and never tells the agent to start it", async () => {
  const { explorePrompt } = await import("./explore_chat.ts");
  const { parseExploreMark } = await import("../../../agent-runtime/src/types.ts");
  const i = { kind: "first" as const, session_id: "s7", pane_id: "p1", app: "Mission Control", until: 1_900_000_000_000, minutes: 10, minutes_left: 10, ask: "explore it" };
  const first = explorePrompt(i, "SKILL BODY");
  assert.deepEqual(parseExploreMark(first.split("\n")[0]), { id: "s7", until: 1_900_000_000_000 });
  assert.match(first, /already started/);
  assert.match(first, /Do NOT call app_learn start/);
  assert.match(first, /SKILL BODY/);
  const again = explorePrompt({ ...i, kind: "again", minutes_left: 4 });
  assert.deepEqual(parseExploreMark(again.split("\n")[0]), { id: "s7", until: 1_900_000_000_000 });
  assert.match(again, /Keep exploring, 4 minutes left/);
});

test("exploreClosing reports kept read operations and savedMessage without offering ops review", () => {
  const msg = exploreClosing("Flight Board", {
    saved: [{ title: "Flight Board", steps: 3 }],
    steps: 3,
    refused: 0,
    ops: {
      kept: [{ name: "list-positions", title: "List positions", control: "Flights layer" }],
      review_id: "rev-1",
      total: 1,
      savedMessage: "Sent for the usual check.",
    },
  });
  assert.match(msg, /one read operation/i);
  assert.ok(msg.includes("List positions"));
  assert.ok(msg.includes("Sent for the usual check."));
  assert.doesNotMatch(msg, /keep, drop, or rename/i);
});

test("exploreClosing offers the ops review when end.ops.saveFailed is true", () => {
  const msg = exploreClosing("Flight Board", {
    saved: [{ title: "Flight Board", steps: 3 }],
    steps: 3,
    refused: 0,
    ops: {
      kept: [],
      review_id: "rev-2",
      total: 1,
      saveFailed: true,
    },
  });
  assert.match(msg, /keep, drop, or rename them in the ops review/i);
});

// ---- R121: coverage report (merged from explore_chat_coverage.test.ts) ----

const covEnd = {
  saved: [
    { id: "s1", title: "Fake shop: List orders", name: "List orders", steps: 1 },
    { id: "s2", title: "Fake shop: Check alerts", name: "Check alerts", steps: 1 },
  ],
  steps: 2,
  refused: 1,
};

const sweepCoverage = [
  { name: "Delete order", kind: "change" as const, status: "not_reached" as const, notReached: "refused by the guard" },
  { name: "List orders", kind: "read" as const, status: "covered" as const },
  { name: "Check alerts", kind: "read" as const, status: "covered" as const },
  { name: "Get forecast", kind: "read" as const, status: "not_reached" as const, notReached: "needs a key" },
  { name: "Show order details", kind: "read" as const, status: "not_reached" as const, notReached: "needs a selection" },
  { name: "List invoices", kind: "read" as const, status: "not_reached" as const, notReached: "time ran out" },
];

const covTests: SkillTestRun[] = [
  { title: "Fake shop: List orders", status: "working", words: "working" },
  { title: "Fake shop: Check alerts", status: "not_working", words: "not working yet: never saw Alerts heading" },
];

test("R121: exploreClosing lists working under covered, not_working under failed with reason, and not_reached with reasons, one line each, reads before changes", () => {
  const msg = exploreClosing(
    "Fake shop",
    covEnd,
    "",
    undefined,
    {
      skipped: [],
      timeUp: true,
      coverage: sweepCoverage,
    } as never,
    covTests,
  );

  assert.match(msg, /List orders/);
  assert.match(msg, /Check alerts/);
  assert.match(msg, /never saw Alerts heading/);

  assert.match(msg, /List invoices.*time ran out/i);
  assert.match(msg, /Delete order.*refused by the guard/i);
  assert.match(msg, /Show order details.*needs a selection/i);
  assert.match(msg, /Get forecast.*needs a key/i);

  const lines = msg.split("\n").map((l) => l.trim()).filter(Boolean);
  const coveredReadLine = lines.findIndex((l) => /List orders/.test(l) && /covered/i.test(l));
  const changeLine = lines.findIndex((l) => /Delete order/.test(l) && /guard/i.test(l));
  assert.ok(coveredReadLine >= 0, "List orders has its own covered line");
  assert.ok(changeLine >= 0, "Delete order has its own not-reached line");
  assert.ok(coveredReadLine < changeLine, "reads appear before changes");
});

test("R121: createExploreChat end-to-end includes coverage report from sweep and verify", async () => {
  const nowMs = 1_000_000;
  const port: ExploreSessionPort = {
    panes: () => [{ pane_id: "p1", app: "http://shop.test:8080", title: "Fake shop", owner_opened: true, in_canvas: true }],
    start: async () => ({ session_id: "es-1", pane_id: "p1", app: "Fake shop", minutes: 10, ends_at: new Date(nowMs + 600_000).toISOString() }),
    status: () => ({ active: false, steps: 2 }),
    sweep: async () => ({
      saved: ["List orders", "Check alerts"],
      skipped: [],
      timeUp: true,
      message: "Saved 2.",
      coverage: sweepCoverage,
    } as never),
    finish: async () => covEnd,
    verify: async () => covTests,
  };

  const chat = createExploreChat({
    session: port,
    turn: async () => ({ text: "I looked around Fake shop." }),
    now: () => nowMs,
  });

  const reply = await chat({ text: "explore Fake shop", session_id: "chat-cov" });
  assert.ok(reply, "explore chat returned a closing message");
  assert.match(reply, /List orders/);
  assert.match(reply, /Check alerts/);
  assert.match(reply, /never saw Alerts heading/);
  assert.match(reply, /Get forecast.*needs a key/i);
  assert.match(reply, /Delete order.*refused by the guard/i);
});

// ---- D108: approved exploring always explores (merged from explore_chat_d108.test.ts) ----

const d108Base = { session_id: "es-1", pane_id: "p1", app: "Fake map", until: 1_000_000 + 300_000, minutes: 10, minutes_left: 5, ask: "explore the Fake map app for 8 minutes" };

test("D108: the first and the 'again' prompt tell the agent to explore now, never to answer that the app was explored before", () => {
  for (const kind of ["first", "again"] as const) {
    const p = explorePrompt({ ...d108Base, kind });
    assert.match(p, /even if you or an earlier session explored this app before/i);
    assert.match(p, /Never answer that the app is already mapped/i);
    assert.match(p, /ends only your own looking around/i);
    assert.match(p, /skips the ones a working skill already covers|she skips the ones a working skill already covers/i);
    assert.doesNotMatch(p, /when you have mapped the app/i);
  }
});

test("D108: an agent that stops in its first turn still gets Kheira's pass, with most of the time that is left", async () => {
  let nowMs = 1_000_000;
  let sweepLimit = -1;
  let swept = false;
  let turns = 0;
  const port: ExploreSessionPort = {
    panes: () => [{ pane_id: "p1", app: "http://map.test:8080", title: "Fake map", owner_opened: true, in_canvas: true }],
    start: async () => ({ session_id: "es-1", pane_id: "p1", app: "Fake map", minutes: 10, ends_at: new Date(nowMs + 600_000).toISOString() }),
    status: () => ({ active: false, steps: 0 }),
    sweep: async (_id, limit, pass) => {
      if (!swept) sweepLimit = limit;
      swept = true;
      if ((pass ?? 1) > 1) return { saved: [], skipped: [], timeUp: false, message: "" } as never;
      return { saved: ["Turn Weather on"], skipped: [], timeUp: false, message: "", alreadyCovered: [{ name: "Live Flights: OFF", skill: "Turn Live Flights on" }] } as never;
    },
    finish: async () => ({ saved: [{ title: "Fake map: Turn Weather on", steps: 2 }], steps: 2, refused: 0 }),
  };
  const chat = createExploreChat({
    session: port,
    turn: async () => {
      turns++;
      nowMs += 45_000;
      return { text: "It is already fully mapped in earlier explore sessions, so I did not re-explore it." };
    },
    now: () => nowMs,
  });
  const reply = await chat({ text: "explore the Fake map app for 10 minutes", session_id: "chat-1" });
  assert.ok(turns >= 1, "the agent ran (D108d: one turn per round, more rounds while time is left)");
  assert.ok(swept, "Kheira's own pass ran");
  assert.ok(sweepLimit >= 8 * 60_000, `the pass got ${sweepLimit} ms`);
  assert.match(reply ?? "", /Turn Weather on/);
  assert.match(reply ?? "", /Already covered by a working skill, so I left it alone: Live Flights: OFF \(by Turn Live Flights on\)/);
});

test("D108: the closing message names what a working skill already covers", () => {
  const msg = exploreClosing("Fake map", { saved: [], steps: 0, refused: 0 }, "", undefined, { skipped: [], timeUp: false, alreadyCovered: [{ name: "A", skill: "Do A" }, { name: "B", skill: "Do B" }] });
  assert.match(msg, /Already covered by a working skill, so I left them alone: A \(by Do A\); B \(by Do B\)\./);
});

// ---- D108d: rounds, mergeSweeps, usedMessage (merged from explore_chat_d108d.test.ts) ----

const MIN = 60_000;

interface D108dRig {
  sweeps: number[];
  resumes: number;
  turns: string[];
  clock: () => number;
  chat: ReturnType<typeof createExploreChat>;
}

function d108dRig(o: {
  minutes?: number;
  sweepMs?: number;
  turnMs?: number;
  sweepResult?: (pass: number) => Record<string, unknown>;
  noResume?: boolean;
  failTurn?: boolean;
  noSweep?: boolean;
}): D108dRig {
  const minutes = o.minutes ?? 8;
  let clock = 1_000_000;
  const end = clock + minutes * MIN;
  const r = { sweeps: [] as number[], resumes: 0, turns: [] as string[] };
  const session: ExploreSessionPort = {
    panes: () => [{ pane_id: "p1", app: "http://map.test", title: "Fake map", owner_opened: true, in_canvas: true }],
    start: async () => ({ session_id: "es-1", pane_id: "p1", app: "Fake map", minutes, ends_at: new Date(end).toISOString() }),
    status: () => ({ active: false, steps: 0 }),
    ...(o.noSweep
      ? {}
      : {
          sweep: async (_id: string, limit: number, pass?: number) => {
            r.sweeps.push(pass ?? 0);
            clock += Math.min(o.sweepMs ?? 150_000, limit);
            return ({ saved: [], skipped: [], timeUp: limit <= (o.sweepMs ?? 150_000), message: "", ...(o.sweepResult?.(pass ?? 0) ?? { saved: [`skill ${pass}`] }) }) as never;
          },
        }),
    ...(o.noResume ? {} : { resume: () => void r.resumes++ }),
    finish: async () => ({ saved: [{ title: "Fake map: x", steps: 2 }], steps: 2, refused: 0 }),
  };
  const chat = createExploreChat({
    session,
    now: () => clock,
    setTimer: () => () => undefined,
    prompt: (p) => `${p.kind}|${p.minutes_left}`,
    turn: async (req) => {
      r.turns.push(req.prompt);
      if (o.failTurn) throw new Error("agent crashed");
      clock += o.turnMs ?? 20_000;
      return { text: "looked", stop_reason: "end" };
    },
  });
  return { ...r, get sweeps() { return r.sweeps; }, get resumes() { return r.resumes; }, turns: r.turns, clock: () => clock, chat } as D108dRig;
}

const askMin = (m: number): string => `explore the Fake map app for ${m} minutes`;

test("D108d: an agent that stops at once, 8 minutes: more than one pass, resume called, time used, 'I used N of the 8 minutes'", async () => {
  const t = d108dRig({});
  const out = (await t.chat({ text: askMin(8), session_id: "c1" })) ?? "";
  assert.ok(t.sweeps.length > 1, `sweeps ${t.sweeps}`);
  assert.deepEqual(t.sweeps, t.sweeps.map((_, i) => i + 1), "pass numbers 1,2,...");
  assert.equal(t.resumes, t.sweeps.length - 1);
  assert.ok(t.turns.some((p) => p.startsWith("again|")), t.turns.join(","));
  assert.match(out, /I used \d+ of the 8 minutes you gave me\./);
  assert.match(out, /of the 8 minutes you gave me/);
  const used = Number(/I used (\d+) of/.exec(out)?.[1]);
  assert.ok(used >= 7 && used <= 8, `used ${used}`);
});

test("D108d: it ends when a later round finds nothing new", async () => {
  const t = d108dRig({ sweepMs: 30_000, sweepResult: (p) => (p === 1 ? { saved: ["a"] } : { saved: [] }) });
  const out = (await t.chat({ text: askMin(8), session_id: "c1" })) ?? "";
  assert.deepEqual(t.sweeps, [1, 2]);
  assert.match(out, /I used (less than a minute|\d+) of the 8 minutes you gave me\./);
});

test("D108d: a pass that reports timeUp ends the rounds", async () => {
  const t = d108dRig({ sweepMs: 10_000, sweepResult: () => ({ saved: ["a"], timeUp: true }) });
  await t.chat({ text: askMin(8), session_id: "c1" });
  assert.deepEqual(t.sweeps, [1]);
  assert.equal(t.resumes, 0);
});

test("D108d: a pass that did not run (notRun) ends the rounds", async () => {
  const t = d108dRig({ sweepMs: 10_000, sweepResult: () => ({ saved: [], notRun: "no session" }) });
  await t.chat({ text: askMin(8), session_id: "c1" });
  assert.deepEqual(t.sweeps, [1]);
});

test("D108d: maxRounds caps the rounds", async () => {
  let clock = 1_000_000;
  const passes: number[] = [];
  const port: ExploreSessionPort = {
    panes: () => [{ pane_id: "p1", app: "http://map.test", title: "Fake map", owner_opened: true, in_canvas: true }],
    start: async () => ({ session_id: "es-1", pane_id: "p1", app: "Fake map", minutes: 30, ends_at: new Date(clock + 30 * MIN).toISOString() }),
    status: () => ({ active: false, steps: 0 }),
    sweep: async (_i, _l, pass) => {
      passes.push(pass ?? 0);
      clock += 10_000;
      return { saved: [`s${pass}`], skipped: [], timeUp: false, message: "" } as never;
    },
    finish: async () => ({ saved: [], steps: 0, refused: 0 }),
  };
  const chat = createExploreChat({ session: port, now: () => clock, setTimer: () => () => undefined, maxRounds: 3, turn: async () => ({ text: "x", stop_reason: "end" }) });
  await chat({ text: askMin(30), session_id: "c" });
  assert.deepEqual(passes, [1, 2, 3]);
});

test("D108d: a port without resume still works", async () => {
  const t = d108dRig({ noResume: true });
  const out = (await t.chat({ text: askMin(8), session_id: "c1" })) ?? "";
  assert.ok(t.sweeps.length > 1);
  assert.match(out, /I used \d+ of the 8 minutes/);
});

test("D108d: a port without sweep runs one round and still says what it used", async () => {
  const t = d108dRig({ noSweep: true });
  const out = (await t.chat({ text: askMin(8), session_id: "c1" })) ?? "";
  assert.equal(t.sweeps.length, 0);
  assert.match(out, /I used/);
});

test("D108d: a failing agent turn ends the rounds and the closing says so", async () => {
  const t = d108dRig({ failTurn: true });
  const out = (await t.chat({ text: askMin(8), session_id: "c1" })) ?? "";
  assert.deepEqual(t.sweeps, []);
  assert.match(out, /agent stopped with a problem \(agent crashed\)/);
  assert.match(out, /I used/);
});

test("D108d: mergeSweeps drops an earlier skip a later pass saved, keeps the first coverage answer per name", () => {
  const a = { saved: ["A"], skipped: [{ name: "Weather", why: "x" }, { name: "Other", why: "y" }], timeUp: false, message: "m1", coverage: [{ name: "n1", answer: "first" }] } as never;
  const b = { saved: ["Weather"], skipped: [], timeUp: true, message: "", coverage: [{ name: "n1", answer: "second" }, { name: "n2", answer: "b" }] } as never;
  const m = mergeSweeps(a, b) as unknown as { saved: string[]; skipped: { name: string }[]; timeUp: boolean; message: string; coverage: { name: string; answer: string }[] };
  assert.deepEqual(m.saved, ["A", "Weather"]);
  assert.deepEqual(m.skipped.map((s) => s.name), ["Other"]);
  assert.equal(m.timeUp, true);
  assert.equal(m.message, "m1");
  assert.deepEqual(m.coverage.map((c) => `${c.name}:${c.answer}`), ["n1:first", "n2:b"]);
  assert.equal(mergeSweeps(undefined, b), b);
});

test("D108d: usedMessage singular, plural, under half a minute", () => {
  assert.equal(usedMessage(3 * MIN, 8), "I used 3 of the 8 minutes you gave me.");
  assert.equal(usedMessage(MIN, 1), "I used 1 of the 1 minute you gave me.");
  assert.equal(usedMessage(20_000, 8), "I used less than a minute of the 8 minutes you gave me.");
  assert.equal(usedMessage(29_999, 1), "I used less than a minute of the 1 minute you gave me.");
  assert.equal(usedMessage(-5, 2), "I used less than a minute of the 2 minutes you gave me.");
});

// ---- D110a: continuing from last time & from scratch (merged from explore_chat_d110a.test.ts) ----

const cont = (o: Partial<Continued> = {}): Continued => ({ firstTime: false, newSkills: 2, newWay: 1, alreadyKnown: 3, left: 1, changes: ["pressing the control now goes later (helped 1, wasted 6 presses)"], version: 3, ...o });

test("D110a: matchExplore reads 'from scratch' and plain explore asks stay the same", () => {
  assert.deepEqual(matchExplore("explore this app for 5 minutes"), { minutes: 5 });
  assert.deepEqual(matchExplore("explore the god eye view again from scratch"), { minutes: 15, fromScratch: true });
  assert.equal(matchExplore("explore it, start over")?.fromScratch, true);
  assert.equal(matchExplore("what is from scratch exploring?"), null);
});

test("D110a: the first prompt carries the app's exploring method; the 'again' prompt does not repeat it", () => {
  const base = { session_id: "s1", pane_id: "p1", app: "Fleet Map", until: Date.now() + 60_000, minutes: 15, minutes_left: 15, ask: "explore it" };
  const first = explorePrompt({ ...base, kind: "first", method: "1. the app's own command\n2. pressing the control" });
  assert.match(first, /Your exploring method for this app/);
  assert.match(first, /1\. the app's own command/);
  assert.ok(first.indexOf("Your exploring method") < first.indexOf("How to explore (the explore-an-app skill)"), "the app's method comes first");
  assert.ok(!/Your exploring method/.test(explorePrompt({ ...base, kind: "again", method: "x" })));
  assert.ok(!/Your exploring method/.test(explorePrompt({ ...base, kind: "first" })));
});

test("D110a: the closing message has the 'Continued from last time' line with the counts and what the method learned", () => {
  const end = { saved: [{ title: "Fleet Map: Show alerts", steps: 1 }], steps: 1, refused: 0 };
  const text = exploreClosing("Fleet Map", end, "", undefined, undefined, undefined, undefined, cont());
  assert.match(text, /Continued from last time: 2 new skills, 1 tried a new way, 3 skipped as already known, 1 still left; the exploring method was updated \(pressing the control now goes later/);
  assert.match(continuedLine(cont({ firstTime: true }), "Fleet Map"), /first time exploring Fleet Map/);
  assert.match(continuedLine(cont({ changes: [] }), "Fleet Map"), /the exploring method stayed the same/);
  assert.ok(!/Continued from last time/.test(exploreClosing("Fleet Map", end)), "no line when the machine keeps no exploring skill");
});

test("D110a: the chat starts with from_scratch, hands the method to the prompt, reviews after the tests and closes with the line", async () => {
  const seen: { start?: Record<string, unknown>; prompts: string[]; reviewed?: readonly SkillTestRun[] } = { prompts: [] };
  const tests: SkillTestRun[] = [{ title: "Fleet Map: Show alerts", status: "working", words: "working" }];
  const session: ExploreSessionPort = {
    panes: () => [{ pane_id: "p1", app: "Fleet Map", title: "Fleet Map", owner_opened: true }],
    start: async (p) => {
      seen.start = p as unknown as Record<string, unknown>;
      return { session_id: "s1", pane_id: "p1", app: "Fleet Map", ends_at: new Date(Date.now() + 60_000).toISOString(), minutes: 1, method: "1. the app's own command" };
    },
    status: () => ({ active: false, steps: 1 }),
    finish: async () => ({ saved: [{ title: "Fleet Map: Show alerts", steps: 1 }], steps: 1, refused: 0 }),
    verify: async () => tests,
    review: async (_id, t) => {
      seen.reviewed = t;
      return cont();
    },
  };
  const chat = createExploreChat({ session, turn: async (req) => (seen.prompts.push(req.prompt), { text: "done", stop_reason: "end" }), skillText: () => "built-in" });
  const out = await chat({ text: "explore Fleet Map again from scratch", session_id: "chat1" });
  assert.equal(seen.start?.["from_scratch"], true);
  assert.match(seen.prompts[0]!, /Your exploring method for this app/);
  assert.deepEqual(seen.reviewed, tests);
  assert.match(out!, /Continued from last time: 2 new skills/);
});

test("D110a: a review that fails never breaks the closing message", async () => {
  const session: ExploreSessionPort = {
    panes: () => [{ pane_id: "p1", app: "Fleet Map", title: "Fleet Map", owner_opened: true }],
    start: async () => ({ session_id: "s1", pane_id: "p1", app: "Fleet Map", ends_at: new Date(Date.now() + 60_000).toISOString(), minutes: 1 }),
    status: () => ({ active: false, steps: 1 }),
    finish: async () => ({ saved: [{ title: "x", steps: 1 }], steps: 1, refused: 0 }),
    verify: async () => [],
    review: async () => {
      throw new Error("disk full");
    },
  };
  const out = await createExploreChat({ session, turn: async () => ({ text: "done", stop_reason: "end" }), skillText: () => "b" })({ text: "explore Fleet Map", session_id: "c" });
  assert.match(out!, /Exploring Fleet Map is finished/);
  assert.ok(!/Continued from last time/.test(out!));
});

// ---- D78: owner sentences, add-on tab, name choice (merged from explore_chat_d78.test.ts) ----

const ADDON: ExplorePaneRow = { pane_id: "x-12-abcdef", app: "127.0.0.1", title: "God's Eye View", owner_opened: true, via_addon: true, in_canvas: false };
const D78_ROWS = [ADDON, MC];

test("D78 matcher: the owner's sentences start exploring; stop / do not / questions do not", () => {
  assert.deepEqual(matchExplore("use exploring skill to explore the god eye view"), { minutes: 15 });
  assert.deepEqual(matchExplore("Use the exploring skill to explore God's Eye View for 5 minutes"), { minutes: 5 });
  assert.ok(matchExplore("please use the explore-an-app skill on this app"));
  assert.ok(matchExplore("look around this app"));
  assert.equal(matchExplore("stop exploring"), null);
  assert.equal(matchExplore("do not explore this app"), null);
  assert.equal(matchExplore("how do I use the exploring skill?"), null);
  assert.equal(matchExplore("what is exploring?"), null);
  assert.equal(matchExplore(""), null);
});

test("D78 pane choice: name beats canvas, add-on tab beats canvas, canvas, only shown, else ask", () => {
  assert.deepEqual(chooseExplorePane(D78_ROWS, "p1", "use exploring skill to explore the god eye view"), { pane: ADDON });
  assert.deepEqual(chooseExplorePane(D78_ROWS, "p1", "explore this app", "x-12-abcdef"), { pane: ADDON });
  assert.deepEqual(chooseExplorePane(D78_ROWS, "p1", "explore this app"), { pane: MC });
  assert.deepEqual(chooseExplorePane(D78_ROWS, undefined, "explore this app"), { pane: MC });
  const none = chooseExplorePane([ADDON, { ...MC, in_canvas: false }], undefined, "explore this app");
  assert.ok("say" in none, JSON.stringify(none));
  assert.ok(none.say.includes("God's Eye View") && none.say.includes("Mission Control"), none.say);
  const addr: ExplorePaneRow = { pane_id: "x-3-abcdef", app: "127.0.0.1", title: "127.0.0.1:42003", owner_opened: true, via_addon: true, in_canvas: false };
  const other: ExplorePaneRow = { ...MC, in_canvas: false };
  const byAddr = chooseExplorePane([addr, other], undefined, "explore 127.0.0.1:42003");
  assert.ok("say" in byAddr, JSON.stringify(byAddr));
});

function fakeD78Session(o: { fail?: Error } = {}) {
  const starts: Array<{ pane_id: string; minutes: number; agent?: string }> = [];
  let active = false;
  const session: ExploreSessionPort = {
    panes: () => D78_ROWS,
    async start(p) {
      starts.push({ pane_id: p.pane_id, minutes: p.minutes, ...(p.agent ? { agent: p.agent } : {}) });
      if (o.fail) throw o.fail;
      active = true;
      return { session_id: "s1", pane_id: p.pane_id, app: "God's Eye View", ends_at: new Date(Date.now() + 600_000).toISOString(), minutes: p.minutes };
    },
    status: () => ({ active, steps: 2 }),
    async finish() {
      active = false;
      return { saved: [{ title: "God's Eye View", steps: 2 }], steps: 2, refused: 0 };
    },
  };
  return { session, starts };
}

const D78_INPUT = { text: "use exploring skill to explore the god eye view", session_id: "s", agent: "missioner", addonPane: "x-12-abcdef" };

test("D78 createExploreChat: one start on the add-on tab for the chat's agent; the first prompt carries the marker", async () => {
  const f = fakeD78Session();
  const prompts: string[] = [];
  const chat = createExploreChat({
    session: f.session,
    setTimer: () => () => undefined,
    async turn(t) {
      prompts.push(t.prompt);
      return { text: "mapped it", stop_reason: "end" };
    },
    stallTurns: 1,
  });
  const out = await chat(D78_INPUT);
  assert.equal(f.starts.length, 1);
  assert.equal(f.starts[0]!.pane_id, "x-12-abcdef");
  assert.equal(f.starts[0]!.agent, "missioner");
  assert.ok(prompts.length >= 1);
  assert.ok(prompts[0]!.startsWith("[kheira-explore"), prompts[0]!.slice(0, 80));
  assert.ok(out && out.includes("God's Eye View"), out ?? "null");
});

test("D78 createExploreChat: a start that fails says why and runs no turn", async () => {
  const f = fakeD78Session({ fail: Object.assign(new Error("your browser tab with God's Eye View is not answering"), { code: "E_UNAVAILABLE" }) });
  let turns = 0;
  const chat = createExploreChat({ session: f.session, setTimer: () => () => undefined, turn: async () => (turns++, { text: "x" }) });
  const out = await chat(D78_INPUT);
  assert.match(out ?? "", /could not start exploring/i);
  assert.match(out ?? "", /is not answering/);
  assert.doesNotMatch(out ?? "", /did not approve/i);
  assert.equal(turns, 0);
  assert.equal(f.starts.length, 1);
});

// ---- D93: explore <url> (merged from explore_chat_d93.test.ts) ----

const GEV: ExplorePaneRow = { pane_id: "ext:tab-1", app: "http://127.0.0.1:42003", title: "God's Eye View", url: "http://127.0.0.1:42003/", owner_opened: true, in_canvas: true, via_addon: true };

function d93Rig(o: { open?: ExploreSessionPort["open"] | null } = {}) {
  const started: Array<{ pane_id: string; minutes: number }> = [];
  const opened: string[] = [];
  const turns: string[] = [];
  const port: ExploreSessionPort = {
    panes: () => [GEV],
    start: async (p) => {
      started.push({ pane_id: p.pane_id, minutes: p.minutes });
      return { session_id: "s1", pane_id: p.pane_id, app: p.pane_id === GEV.pane_id ? "God's Eye View" : "Example Domain", ends_at: new Date(Date.now() + 120_000).toISOString(), minutes: p.minutes };
    },
    status: () => ({ active: false, steps: 1 }),
    finish: async () => ({ saved: [{ title: "Example Domain", steps: 1 }], steps: 1, refused: 0 }),
    ...(o.open === null
      ? {}
      : {
          open:
            o.open ??
            (async (url) => {
              opened.push(url);
              return { pane_id: "p-new", app: "https://example.com", title: "Example Domain", url, owner_opened: true, in_canvas: false };
            }),
        }),
  };
  const ask = createExploreChat({ session: port, turn: async (t) => (turns.push(t.prompt), { text: "done" }) });
  return { ask, started, opened, turns };
}

test("D93: extractExploreUrl finds the address in the owner's words", () => {
  assert.equal(extractExploreUrl("explore https://example.com for 2 minutes"), "https://example.com");
  assert.equal(extractExploreUrl("please explore http://192.168.1.5:8080/app, then tell me"), "http://192.168.1.5:8080/app");
  assert.equal(extractExploreUrl("explore www.example.com"), "https://www.example.com");
  assert.equal(extractExploreUrl("explore example.org"), "https://example.org");
  assert.equal(extractExploreUrl("explore the God's Eye View app for 8 minutes"), undefined);
  assert.equal(extractExploreUrl("explore this app. Then look at the map"), undefined);
});

test("D93: 'explore <url>' opens that address in a new pane and explores it, not the attached tab", async () => {
  const t = d93Rig();
  const say = await t.ask({ text: "explore https://example.com for 2 minutes", session_id: "c1", addonPane: GEV.pane_id, agent: "missioner" });
  assert.deepEqual(t.opened, ["https://example.com"]);
  assert.equal(t.started.length, 1);
  assert.equal(t.started[0]!.pane_id, "p-new");
  assert.equal(t.started[0]!.minutes, 2);
  assert.match(t.turns[0]!, /on pane p-new, the app Example Domain/);
  assert.match(say ?? "", /Example Domain/);
  assert.doesNotMatch(say ?? "", /God's Eye View/);
});

test("D93: 'explore' without an address still explores the attached tab", async () => {
  const t = d93Rig();
  await t.ask({ text: "explore this app for 2 minutes", session_id: "c1", addonPane: GEV.pane_id, agent: "missioner" });
  assert.deepEqual(t.opened, []);
  assert.equal(t.started[0]!.pane_id, GEV.pane_id);
});

test("D93: an address that cannot be opened is a plain line, nothing starts, and the attached tab is left alone", async () => {
  const t = d93Rig({
    open: async () => {
      throw new Error("only http:// and https:// addresses can be opened");
    },
  });
  const say = await t.ask({ text: "explore https://example.com", session_id: "c1", addonPane: GEV.pane_id, agent: "missioner" });
  assert.equal(t.started.length, 0);
  assert.equal(t.turns.length, 0);
  assert.match(say ?? "", /could not open https:\/\/example\.com/);
  assert.match(say ?? "", /only http/);
});

test("D93: a port that cannot open a pane says so instead of exploring the attached tab", async () => {
  const t = d93Rig({ open: null });
  const say = await t.ask({ text: "explore https://example.com", session_id: "c1", addonPane: GEV.pane_id, agent: "missioner" });
  assert.equal(t.started.length, 0);
  assert.match(say ?? "", /cannot open/i);
});

// ---- named app selection (merged from explore_chat_named.test.ts) ----

const namedAsk = "explore the God's Eye View app for 8 minutes and save what you learn as skills";

test("an app named in the ask is picked when the rows carry only the app name (add-on tabs)", () => {
  const rows = [
    { pane_id: "x-1", app: "God's Eye View", owner_opened: true, via_addon: true },
    { pane_id: "x-2", app: "Example Domain", owner_opened: true, via_addon: true },
  ];
  const r = chooseExplorePane(rows as never, undefined, namedAsk);
  assert.ok("pane" in r, JSON.stringify(r));
  assert.equal(r.pane.pane_id, "x-1");
});

test("a title still wins, and an address-like app name never matches", () => {
  const rows = [
    { pane_id: "x-1", title: "God's Eye View", app: "127.0.0.1:42003", owner_opened: true },
    { pane_id: "x-2", app: "127.0.0.1:47811", owner_opened: true },
  ];
  const r = chooseExplorePane(rows as never, undefined, namedAsk);
  assert.ok("pane" in r && r.pane.pane_id === "x-1");
  const r2 = chooseExplorePane(rows as never, undefined, "explore 127.0.0.1 for 2 minutes");
  assert.ok("say" in r2);
});

// ---- R115: updated skills in closing (merged from explore_chat_objective.test.ts) ----

const objEnd = { saved: [{ id: "learned-a", title: "Fake shop: List orders", name: "List orders", steps: 1 }], refused: 0 };

test("R115: the closing message names the skills that were updated, not added, and what was not reached", () => {
  const msg = exploreClosing("Fake shop", objEnd as never, "", undefined, {
    skipped: [{ name: "Export report", why: "it would change something, so it needs your approval, and I found no safe control on the screen for it" }],
    timeUp: false,
    updated: ["Change the panel setting"],
  });
  assert.match(msg, /I updated one skill I already had.*Change the panel setting/);
  assert.match(msg, /Export report \(it would change something/);
  assert.ok(!/nothing skipped/.test(msg));
});

test("R115: with nothing updated and nothing skipped the closing message is the one it was", () => {
  const msg = exploreClosing("Fake shop", objEnd as never, "", undefined, { skipped: [], timeUp: false, updated: [] });
  assert.ok(!/updated/.test(msg));
  assert.match(msg, /nothing skipped/);
});

test("K1: exploreClosing shows keptSummary in plain words and does not say 'I updated'", () => {
  const summary = "Kept Fake map: Show cloud as it is (2 steps, 20 ms, 2/2 passed) over the new path (3 steps, 30 ms, 2/2 passed): takes more steps (3 vs 2).";
  const msg = exploreClosing("Fake map", objEnd as never, "", undefined, {
    skipped: [],
    timeUp: false,
    updated: [],
    kept: ["Show cloud"],
    keptSummary: [summary],
  } as never);
  assert.ok(msg.includes(summary), msg);
  assert.doesNotMatch(msg, /I updated/);
});

test("K1: exploreClosing falls back to plain kept line when keptSummary is absent", () => {
  const msg = exploreClosing("Fake map", objEnd as never, "", undefined, {
    skipped: [],
    timeUp: false,
    updated: [],
    kept: ["Show cloud"],
  } as never);
  assert.ok(msg.includes("Kept one working skill as-is: Show cloud."), msg);
  assert.doesNotMatch(msg, /I updated/);
});

test("K1: mergeSweeps preserves and merges kept and keptSummary across rounds", () => {
  const a = {
    saved: ["A"],
    skipped: [],
    timeUp: false,
    message: "m1",
    kept: ["Show cloud"],
    keptSummary: ["Kept Fake map: Show cloud as it is."],
  } as never;
  const b = {
    saved: [],
    skipped: [],
    timeUp: false,
    message: "m2",
    kept: ["Show wind"],
    keptSummary: ["Kept Fake map: Show wind as it is."],
  } as never;
  const m = mergeSweeps(a, b) as unknown as { kept?: string[]; keptSummary?: string[] };
  assert.deepEqual(m.kept, ["Show cloud", "Show wind"]);
  assert.deepEqual(m.keptSummary, ["Kept Fake map: Show cloud as it is.", "Kept Fake map: Show wind as it is."]);
});

// ---- R110b: limits and feature sweep (merged from explore_chat_r110.test.ts) ----

test("R110b: every explore path has the same limits: chat default 15 and max 30 minutes, equal to the session's exploreLimitMs", () => {
  assert.equal(EXPLORE_CHAT_DEFAULT_MINUTES, 15);
  assert.equal(EXPLORE_CHAT_MAX_MINUTES, 30);
  assert.equal(EXPLORE_CHAT_DEFAULT_MINUTES * 60_000, EXPLORE_DEFAULT_MS);
  assert.equal(EXPLORE_CHAT_MAX_MINUTES * 60_000, EXPLORE_MAX_MS);
  assert.deepEqual(matchExplore("explore this app"), { minutes: 15 });
  assert.deepEqual(matchExplore("explore this app for 40 minutes"), { minutes: 30 });
  assert.deepEqual(matchExplore("explore this app for 20 minutes"), { minutes: 20 });
  assert.deepEqual(matchExplore("explore this app for 1 minute"), { minutes: 1 });
  for (const m of [matchExplore("explore this app")!, matchExplore("explore this app for 40 minutes")!, matchExplore("explore this app for 20 minutes")!]) {
    assert.equal(exploreLimitMs(m.minutes), m.minutes * 60_000);
  }
});

function r110Rig(o: { sweepMsg?: string; sweepThrows?: boolean; turnMs?: number; stopAfterTurns?: number } = {}) {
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
  const r = r110Rig();
  await r.chat({ text: "explore this app", session_id: "chat:x" });
  assert.equal(r.startMinutes(), 15);
  const r2 = r110Rig();
  await r2.chat({ text: "explore this app for 40 minutes", session_id: "chat:x" });
  assert.equal(r2.startMinutes(), 30);
});

test("R110b: when the agent is done, Kheira runs the feature sweep with the time that is left, before it saves the last skill", async () => {
  const r = r110Rig();
  const out = await r.chat({ text: "explore this app for 20 minutes", session_id: "chat:x" });
  assert.equal(r.log[0], "turn");
  const sweep = r.log.find((l) => l.startsWith("sweep:"));
  assert.ok(sweep, r.log.join(","));
  assert.match(sweep!, /^sweep:s1:\d+$/);
  assert.ok(r.log.indexOf(sweep!) < r.log.indexOf("finish"), "sweep comes before finish");
  assert.ok(Number(sweep!.split(":")[2]) >= 10 && Number(sweep!.split(":")[2]) <= 18, sweep);
  assert.ok(out && out.includes("Show Flights") && out.includes("Show Vessels"), out ?? "null");
  assert.ok(out!.includes("Weather") && out!.includes("Contacts") && out!.includes("it did nothing I could see"), out ?? "null");
});

test("R110b: the agent's turns stop at half of the time, so the sweep always gets its share", async () => {
  const r = r110Rig({ turnMs: 1 * 60_000, stopAfterTurns: 99 });
  await r.chat({ text: "explore this app for 10 minutes", session_id: "chat:x" });
  assert.equal(r.prompts[0], "first|5");
  const sweep = r.log.find((l) => l.startsWith("sweep:"))!;
  assert.ok(Number(sweep.split(":")[2]) >= 4, sweep);
});

test("R110b: a sweep that fails does not lose the session: it is still finished and saved, and the owner is told", async () => {
  const r = r110Rig({ sweepThrows: true });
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

// ---- R117 review 2: kept read operations (merged from explore_chat_readops.test.ts) ----

const readopsBase = { saved: [], steps: 0, refused: 0 };

test("kept read operations: the closing says they were kept and repeats the save's own words, and does not offer the already-saved ops review", () => {
  const end = { ...readopsBase, ops: { kept: [{ name: "quakes", title: "Earthquakes feed" }], review_id: "r1", total: 1, savedMessage: "Sent for your OK in the change review" } };
  const msg = exploreClosing("Fake map", end as never, "", undefined, undefined);
  assert.match(msg, /I also kept one read operation \(Earthquakes feed\) for plans and watches\. Sent for your OK in the change review\./);
  assert.doesNotMatch(msg, /keep, drop, or rename/);
});

test("a save that failed is not reported as kept; the owner is pointed to the ops review where the calls still are", () => {
  const end = { ...readopsBase, ops: { kept: [], review_id: "r1", total: 1, saveFailed: true } };
  const msg = exploreClosing("Fake map", end as never, "", undefined, undefined);
  assert.doesNotMatch(msg, /I also kept/);
  assert.match(msg, /could not save them; you can keep, drop, or rename them in the ops review/);
});

// ---- R114: feature seed list in prompt (merged from explore_chat_seed.test.ts) ----

const seedPort = (over: Partial<ExploreSessionPort> = {}): ExploreSessionPort => ({
  panes: () => [],
  start: async () => {
    throw new Error("must not start");
  },
  status: () => ({ active: false, steps: 0 }),
  finish: async () => ({ saved: [], steps: 0, refused: 0 }),
  ...over,
});

test("R114: a request to see the feature list is NOT taken by chat words: it goes to the agent's turn, which uses app_learn seed_list", async () => {
  for (const t of ["show me the feature list", "what abilities did you find?", "what did you read in the app?"]) {
    assert.equal(matchExplore(t), null, t);
    const chat = createExploreChat({ session: seedPort({ seedList: () => "must not answer here" }), turn: async () => { throw new Error("no explore turn"); } });
    assert.equal(await chat({ text: t, session_id: "s1" }), null, t);
  }
  assert.equal(matchExplore("explore this app for 10 minutes")?.minutes, 10);
});

test("R114: the first exploring prompt carries the seed line; the keep-going prompt does not repeat it", () => {
  const base = { session_id: "s1", pane_id: "p1", app: "Shop", until: Date.now() + 60_000, minutes: 15, minutes_left: 15, ask: "explore the shop", seed: "Kheira read the app's own files first and found these candidate abilities: List orders (read)." };
  assert.match(explorePrompt({ ...base, kind: "first" }), /candidate abilities: List orders \(read\)/);
  assert.ok(!/candidate abilities/.test(explorePrompt({ ...base, kind: "again" })));
  assert.ok(!/candidate abilities/.test(explorePrompt({ ...base, seed: undefined, kind: "first" })));
});

test("R114: an explore start passes the session's seed line to the agent's first turn", async () => {
  const prompts: string[] = [];
  const chat = createExploreChat({
    session: seedPort({
      panes: () => [{ pane_id: "p1", app: "http://fake.test", title: "Shop", owner_opened: true, in_canvas: true }],
      start: async () => ({ session_id: "s1", pane_id: "p1", app: "Shop", ends_at: new Date(Date.now() + 5_000).toISOString(), minutes: 1, seed: "SEEDLINE" }),
      status: () => ({ active: false, steps: 0 }),
    }),
    turn: async ({ prompt }) => (prompts.push(prompt), { text: "done" }),
  });
  await chat({ text: "explore this app", session_id: "c1", canvasPane: "p1" });
  assert.ok(prompts.length >= 1);
  assert.match(prompts[0]!, /SEEDLINE/);
});

// ---- R116: skills that use the app's own tools (merged from explore_chat_tools.test.ts) ----

const toolsEnd = { saved: [{ id: "learned-a", title: "Fake shop: Show orders", name: "Show orders", steps: 0 }], refused: 0 };
const readTool = { name: "Show orders", words: "uses the app's own tool \"list_orders\" (read): only looks, so it runs without asking" };
const changeTool = { name: "Clear cache", words: "uses the app's own tool \"clear_cache\" (change): changes something, so it asks the owner first every time" };

test("R116: the closing message names both tool skills, says reads run without asking and one will ask first every time", () => {
  const msg = exploreClosing("Fake shop", toolsEnd as never, "", undefined, { skipped: [], timeUp: false, viaTool: [readTool, changeTool] });
  assert.match(msg, /Show orders/);
  assert.match(msg, /Clear cache/);
  assert.match(msg, /2 skills use the app's own tools/);
  assert.match(msg, /only look run without asking/);
  assert.match(msg, /one that changes something will ask you first, every time/);
});

test("R116: only reads: nothing about asking first", () => {
  const msg = exploreClosing("Fake shop", toolsEnd as never, "", undefined, { skipped: [], timeUp: false, viaTool: [readTool] });
  assert.match(msg, /One skill uses the app's own tools instead of clicks: Show orders/);
  assert.ok(!/ask you first/.test(msg));
});

test("R116: with no viaTool nothing about tools appears", () => {
  for (const sweep of [{ skipped: [], timeUp: false }, { skipped: [], timeUp: false, viaTool: [] }]) {
    const msg = exploreClosing("Fake shop", toolsEnd as never, "", undefined, sweep as never);
    assert.ok(!/own tools/.test(msg));
    assert.ok(!/ask you first/.test(msg));
  }
});

test("K2: asked_here reaches session.start only when the chat gives it, and a denied start says nothing was recorded", async () => {
  const seen: Array<boolean | undefined> = [];
  const session: ExploreSessionPort = {
    ...fakeD78Session().session,
    start: async (p) => {
      seen.push(p.asked_here);
      assert.equal("asked_here" in p, p.asked_here === true, "absent when not typed here");
      throw Object.assign(new Error("denied"), { code: "E_DENIED" });
    },
  };
  const chat = createExploreChat({ session, turn: async () => assert.fail("no turn after a denied start") });
  const denied = /^You did not approve exploring .+, so I did not start, and nothing was recorded\.$/;
  assert.match((await chat(D78_INPUT))!, denied);
  assert.match((await chat({ ...D78_INPUT, asked_here: true }))!, denied);
  assert.deepEqual(seen, [undefined, true]);
});
