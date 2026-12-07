// D73 (Kheira v1.0.2): Kheira starts the safe exploring session itself, by time, saved to Learned skills.
import assert from "node:assert/strict";
import test from "node:test";
import { canvasHint, chooseExplorePane, createExploreChat, exploreClosing, matchExplore, splitCanvasHint, type ExplorePaneRow, type ExploreSessionPort } from "./explore_chat.ts";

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
function rig(o: { panes?: ExplorePaneRow[]; deny?: boolean; limitMin?: number; turns: Array<{ ms: number; steps: number; stop_reason?: string; text?: string; endSession?: boolean }> }) {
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
      if (o.deny) throw Object.assign(new Error("the owner did not approve"), { code: "E_DENIED" });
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

test("explore this app for 10 minutes: one approval, the session starts BEFORE the first agent turn, guard on, Learned skill listed", async () => {
  const r = rig({ turns: [{ ms: 11 * 60_000, steps: 8 }] });
  const out = await r.chat({ text: ASK, session_id: "chat:x" });
  assert.deepEqual(r.log.slice(0, 2), ["start:p1:10", "turn:session-active"]);
  assert.equal(r.log.filter((l) => l.startsWith("start")).length, 1);
  assert.equal(r.log.at(-1), "finish");
  assert.ok(out && /Learned skills/.test(out) && out.includes('"Mission Control" (8 steps)'), out ?? "null");
  assert.ok(r.prompts[0]!.startsWith("first|s1|"));
});

test("denied: a plain line, no agent turn at all", async () => {
  const r = rig({ deny: true, turns: [{ ms: 1000, steps: 1 }] });
  const out = await r.chat({ text: ASK, session_id: "chat:x" });
  assert.match(out ?? "", /did not approve/i);
  assert.deepEqual(r.log, ["start:p1:10"]);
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
    // v1.0.12 (item 5): Kheira waits for the cancelled turn to END before her own pass; a real cancel ends it, so the fake does too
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
