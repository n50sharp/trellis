// D108d: rounds (agent looks, Kheira's pass) until the time the owner gave is used; mergeSweeps; usedMessage.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createExploreChat, mergeSweeps, usedMessage, type ExploreSessionPort } from "./explore_chat.ts";

const MIN = 60_000;

interface Rig {
  sweeps: number[];
  resumes: number;
  turns: string[];
  clock: () => number;
  chat: ReturnType<typeof createExploreChat>;
}

function rig(o: {
  minutes?: number;
  sweepMs?: number;
  turnMs?: number;
  sweepResult?: (pass: number) => Record<string, unknown>;
  noResume?: boolean;
  failTurn?: boolean;
  noSweep?: boolean;
}): Rig {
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
  return { ...r, get sweeps() { return r.sweeps; }, get resumes() { return r.resumes; }, turns: r.turns, clock: () => clock, chat } as Rig;
}

const ASK = (m: number): string => `explore the Fake map app for ${m} minutes`;

test("D108d: an agent that stops at once, 8 minutes: more than one pass, resume called, time used, 'I used N of the 8 minutes'", async () => {
  const t = rig({});
  const out = (await t.chat({ text: ASK(8), session_id: "c1" })) ?? "";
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
  const t = rig({ sweepMs: 30_000, sweepResult: (p) => (p === 1 ? { saved: ["a"] } : { saved: [] }) });
  const out = (await t.chat({ text: ASK(8), session_id: "c1" })) ?? "";
  assert.deepEqual(t.sweeps, [1, 2]);
  assert.match(out, /I used (less than a minute|\d+) of the 8 minutes you gave me\./);
});

test("D108d: a pass that reports timeUp ends the rounds", async () => {
  const t = rig({ sweepMs: 10_000, sweepResult: () => ({ saved: ["a"], timeUp: true }) });
  await t.chat({ text: ASK(8), session_id: "c1" });
  assert.deepEqual(t.sweeps, [1]);
  assert.equal(t.resumes, 0);
});

test("D108d: a pass that did not run (notRun) ends the rounds", async () => {
  const t = rig({ sweepMs: 10_000, sweepResult: () => ({ saved: [], notRun: "no session" }) });
  await t.chat({ text: ASK(8), session_id: "c1" });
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
  await chat({ text: ASK(30), session_id: "c" });
  assert.deepEqual(passes, [1, 2, 3]);
});

test("D108d: a port without resume still works", async () => {
  const t = rig({ noResume: true });
  const out = (await t.chat({ text: ASK(8), session_id: "c1" })) ?? "";
  assert.ok(t.sweeps.length > 1);
  assert.match(out, /I used \d+ of the 8 minutes/);
});

test("D108d: a port without sweep runs one round and still says what it used", async () => {
  const t = rig({ noSweep: true });
  const out = (await t.chat({ text: ASK(8), session_id: "c1" })) ?? "";
  assert.equal(t.sweeps.length, 0);
  assert.match(out, /I used/);
});

test("D108d: a failing agent turn ends the rounds and the closing says so", async () => {
  const t = rig({ failTurn: true });
  const out = (await t.chat({ text: ASK(8), session_id: "c1" })) ?? "";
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
