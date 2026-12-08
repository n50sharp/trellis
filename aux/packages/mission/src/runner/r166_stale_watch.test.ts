// R166 (Kheira v1.0.14; CHANGELOG R166): the Ryzen run of 7 Dec 14:08Z followed QFA2 for ten minutes on data stamped 12:57:37Z (an hour
// and eleven minutes old) and said "no change" at every check. A watch must notice that the data it reads is old (its own timestamp is
// older than a few minutes, default 5) or frozen (a moving thing whose reading is identical over 3 checks), say so plainly, try another
// way ONCE (look for a fresh pick, else the agent reads the live page) and never call old data "following".
// Real mission runner on the real TaskRunner; a fake host, sender, agent, clock and page/command at the edge (no app, no network).
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { createMissionRunner } from "./run.ts";
import { ageWords, stampInText, stampMs, DEFAULT_STALE_AFTER_S } from "./fresh.ts";
import type { StepPort, WatchReading } from "./steps.ts";
import type { MissionAgentPort, MissionTurnRequest } from "./types.ts";

const origin = "http://app.test:4173";
/** The real run's clock: the watch starts at 14:08:41Z on 7 Dec 2026. */
const T0 = Date.parse("2026-12-07T14:08:41Z");
const Z = (hhmmss: string): number => Date.parse(`2026-12-07T${hhmmss}Z`);

// ---- the helpers -------------------------------------------------------------------------------------------------------------------

test("a timestamp is read from an ISO text, epoch seconds or milliseconds, and \"at HH:MM:SSZ\" in an answer", () => {
  assert.equal(stampMs("2026-12-07T12:57:37Z"), Z("12:57:37"));
  assert.equal(stampMs("2026-12-07T12:57:37.000Z"), Z("12:57:37"));
  assert.equal(stampMs(Z("12:57:37") / 1000), Z("12:57:37"), "epoch seconds");
  assert.equal(stampMs(Z("12:57:37")), Z("12:57:37"), "epoch milliseconds");
  assert.equal(stampMs(String(Z("12:57:37") / 1000)), Z("12:57:37"), "epoch seconds as text");
  assert.equal(stampMs("not a time"), undefined);
  assert.equal(stampMs(12), undefined, "a small number is not a time");
  assert.equal(stampMs(undefined), undefined);
  assert.equal(stampInText("position -0.2130, 105.8257, altitude 8534 m, at 12:57:37Z", T0), Z("12:57:37"));
  assert.equal(stampInText("seen 2026-12-07T12:32:59Z by the feed", T0), Z("12:32:59"));
  assert.equal(stampInText("position 1.3646, 104.0001", T0), undefined);
  // a time of day later than now is yesterday's (the feed stamped 23:50Z, it is 00:05Z now)
  assert.equal(stampInText("at 23:50:00Z", Date.parse("2026-12-08T00:05:00Z")), Date.parse("2026-12-07T23:50:00Z"));
});

test("old data is told in plain words: the time and how old", () => {
  assert.equal(DEFAULT_STALE_AFTER_S, 300, "a few minutes: 5 by default");
  assert.equal(ageWords(Z("12:57:37"), T0), "12:57Z, over an hour old");
  assert.equal(ageWords(Z("14:03:00"), T0), "14:03Z, 5 minutes old");
  assert.equal(ageWords(Z("11:30:00"), T0), "11:30Z, over 2 hours old");
});

// ---- the runner --------------------------------------------------------------------------------------------------------------------

interface Rig {
  sent: Array<{ kind: string; payload: Record<string, unknown> }>;
  turns: MissionTurnRequest[];
  calls: Array<{ target: string | undefined; t: number }>;
  refreshes: Array<{ target: string | undefined; t: number }>;
  blobs: string[];
  clock: { now: number };
  runner: minion.TaskRunner;
  assign(body: Record<string, unknown>): Promise<void>;
  steer(text: string): Promise<void>;
}

function rig(o: {
  read: (target: string | undefined, t: number) => WatchReading;
  refresh?: (target: string | undefined, t: number) => WatchReading | undefined;
  agentText?: (req: MissionTurnRequest) => string;
  staleAfterS?: number;
  pauseWaitMs?: number;
}): Rig {
  const sent: Rig["sent"] = [];
  const turns: MissionTurnRequest[] = [];
  const calls: Rig["calls"] = [];
  const refreshes: Rig["refreshes"] = [];
  const blobs: string[] = [];
  const clock = { now: T0 };
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload }) };
  const agent: MissionAgentPort = {
    runTurn: async (req) => {
      turns.push(req);
      return { stop_reason: "end", text: o.agentText ? o.agentText(req) : '{"readable":false,"detail":"the page shows nothing I can read"}' };
    },
  };
  const steps: StepPort = {
    look: async () => ['textbox "Flight: QFA2"'],
    watchRead: async (p) => {
      calls.push({ target: p.target, t: clock.now - T0 });
      return o.read(p.target, clock.now - T0);
    },
    ...(o.refresh
      ? {
          watchRefresh: async (p) => {
            refreshes.push({ target: p.target, t: clock.now - T0 });
            return o.refresh!(p.target, clock.now - T0);
          },
        }
      : {}),
  };
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: () => true,
    storeBlob: async (t) => (blobs.push(t), "sha256:x"),
    sender,
    steps,
    watchClock: { now: () => clock.now, sleep: async (ms) => void (clock.now += ms) },
    ...(o.staleAfterS !== undefined ? { staleAfterS: o.staleAfterS } : {}),
    pauseWaitMs: o.pauseWaitMs ?? 10_000,
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  return {
    sent, turns, calls, refreshes, blobs, clock, runner,
    assign: (body) =>
      runner.assign({
        task_id: "t1", run_id: "run-t1", mission_id: "mis-1", app_id: "app-1",
        app: { app_id: "app-1", source: "web", origin, name: "Map" },
        body: JSON.stringify({ mission_id: "mis-1", app_origin: origin, ...body }),
      } as never),
    steer: (text) => mr.steer({ task_id: "t1", text, by: "owner" }),
  };
}

const watchStep = {
  step_no: 1,
  instruction: "Follow that aircraft for 10 minutes",
  goal: "Keep following one aircraft leaving Changi",
  done_when: "10 minutes have passed",
  kind: "watch",
  every_s: 30,
  for_min: 10,
  way_hint: "agent",
};

const progress = (r: Rig): string[] => r.sent.filter((s) => s.kind === "task.progress").map((s) => String(s.payload["text"] ?? ""));
const checkLines = (r: Rig): string[] => progress(r).filter((t) => /^Check \d+/.test(t));
const questions = (r: Rig): string[] => progress(r).filter((t) => /Retry/.test(t) && /Skip/.test(t) && /Stop/.test(t));
const resultOf = (r: Rig): { step_results: Array<Record<string, any>> } => JSON.parse(r.blobs.at(-1)!);
const until = async (f: () => boolean, what: string): Promise<void> => {
  for (let i = 0; i < 400; i++) {
    if (f()) return;
    await new Promise((res) => setTimeout(res, 5));
  }
  assert.fail(`timed out waiting for ${what}`);
};

/** What the run's check 1 read: QFA2 at -0.2130, 105.8257 from the track's last point, stamped 12:57:37Z, and it never moves. */
const old: WatchReading = { readable: true, target: "QFA2", detail: "position -0.2130, 105.8257, altitude 8534 m, at 12:57:37Z", at_ms: Z("12:57:37") };
/** A fresh reading of another aircraft: a moving position, stamped a few seconds before the check. */
const moving = (target: string, t: number): WatchReading => ({
  readable: true,
  target,
  detail: `position ${(1.36 + t / 1e6).toFixed(4)}, 104.0001, altitude ${200 + Math.round(t / 1000)} m, at ${new Date(T0 + t - 4000).toISOString().slice(11, 19)}Z`,
  at_ms: T0 + t - 4000,
});

test("R166: data an hour old is reported as not live at check 1; it is never \"following\" and never \"no change\"", async () => {
  const r = rig({ read: () => old });
  await r.assign({ instruction: "do the steps", steps_meta: [watchStep] });
  await until(() => questions(r).length === 1, "the owner's question");
  const lines = checkLines(r);
  assert.match(lines[0]!, /^Check 1 \(0:00 of 10:00\)/);
  assert.match(lines[0]!, /QFA2/);
  assert.match(lines[0]!, /12:57Z/, "the time the data is from");
  assert.match(lines[0]!, /over an hour old/);
  assert.match(lines[0]!, /not current/);
  for (const l of lines) {
    assert.doesNotMatch(l, /following/i, "old data is never followed");
    assert.doesNotMatch(l, /no change/i, "and never \"no change\"");
    assert.doesNotMatch(l, /failed|no live feed|feed is down/i, "old data is not a failed feed");
    assert.ok(l.length <= 200);
  }
  assert.equal(lines.length, 2, "not ten minutes of the same line: it stops and asks at the second old reading");
  assert.match(questions(r)[0]!, /not current/);
  await r.steer("Skip");
  await r.runner.idle();
  const step = resultOf(r).step_results[0]!;
  assert.equal(step["confirmed"], false, "a watch that only ever saw old data is not a done watch");
  assert.doesNotMatch(String(step["evidence"]), /following/);
});

test("R166: old data gets ONE other try: a fresher pick is taken and followed from then on", async () => {
  const r = rig({
    read: (target, t) => (target === "SIA5" ? moving("SIA5", t) : old),
    refresh: (_target, t) => moving("SIA5", t),
  });
  await r.assign({ instruction: "do the steps", steps_meta: [watchStep] });
  await r.runner.idle();
  assert.equal(r.refreshes.length, 1, "one fresh try, not one per check");
  assert.equal(r.refreshes[0]!.target, "QFA2", "it was told which pick went old");
  const lines = checkLines(r);
  assert.equal(lines.length, 21, "the watch ran its ten minutes");
  assert.match(lines[0]!, /over an hour old/);
  assert.doesNotMatch(lines[0]!, /following/);
  assert.ok(progress(r).some((t) => /fresh/i.test(t) && /SIA5/.test(t) && !/^Check/.test(t)), "the chat says a fresh pick was taken");
  for (const l of lines.slice(1)) {
    assert.match(l, /SIA5/);
    assert.doesNotMatch(l, /not current|old/);
  }
  assert.ok(r.calls.slice(1).every((c) => c.target === "SIA5"), "the fresh pick is the one read from then on");
  assert.equal(r.turns.length, 0, "no agent turn needed");
  const w = resultOf(r).step_results[0]!;
  assert.equal(w["confirmed"], true);
  assert.equal(w["watch"].target, "SIA5");
});

test("R166: when no fresher pick is found, the agent is handed the step once to read the live page", async () => {
  const r = rig({
    read: (target, t) => (target === "SIA9" ? moving("SIA9", t) : old),
    refresh: () => undefined,
    agentText: () => '{"readable":true,"target":"SIA9","detail":"position 1.4021, 103.9800, altitude 640 m, at 14:08:40Z"}',
  });
  await r.assign({ instruction: "do the steps", steps_meta: [watchStep] });
  await r.runner.idle();
  assert.equal(r.refreshes.length, 1);
  assert.equal(r.turns.length, 1, "the agent reads the live page once");
  assert.match(r.turns[0]!.text, /not current|too old|old/i);
  assert.match(r.turns[0]!.text, /current|live/i);
  assert.match(r.turns[0]!.text, /12:57Z/, "the agent is told which data went old");
  assert.ok(progress(r).some((t) => /SIA9/.test(t) && !/^Check/.test(t)), "the chat says what the agent found");
  assert.equal(checkLines(r).length, 21, "and the watch goes on with it to the end");
  assert.ok(checkLines(r).slice(1).every((l) => /SIA9/.test(l) && !/not current/.test(l)));
});

test("R166: a reading that does not change over 3 checks while it should is tried once more, with the other way", async () => {
  // the stamp is recent (inside 5 minutes) but it never moves and neither does the position: 3 identical readings
  const frozen: WatchReading = { readable: true, target: "QFA2", detail: "position 1.3646, 104.0001, altitude 183 m, at 14:08:20Z", at_ms: Z("14:08:20") };
  const r = rig({
    read: (target, t) => (target === "SIA5" ? moving("SIA5", t) : frozen),
    refresh: (_target, t) => moving("SIA5", t),
  });
  await r.assign({ instruction: "do the steps", steps_meta: [{ ...watchStep, for_min: 5 }] });
  await r.runner.idle();
  const lines = checkLines(r);
  assert.match(lines[0]!, /following QFA2/, "check 1 is normal");
  assert.match(lines[1]!, /no change/, "check 2 is still normal: two readings are no proof");
  assert.match(lines[2]!, /not changed for 3 checks/);
  assert.match(lines[2]!, /not be current/);
  assert.doesNotMatch(lines[2]!, /no change/);
  assert.equal(r.refreshes.length, 1, "exactly one fresh try, at the third check");
  assert.equal(r.refreshes[0]!.t, 60_000);
  assert.match(lines[3]!, /SIA5/);
  assert.equal(r.calls.at(-1)!.target, "SIA5");
});

test("R166: fresh, moving data reads as a normal watch: following, what changed, no fresh try, no agent turn", async () => {
  const r = rig({ read: (_target, t) => moving("UAL12", t), refresh: () => assert.fail("no fresh try for fresh data") as never });
  await r.assign({ instruction: "do the steps", steps_meta: [{ ...watchStep, for_min: 2 }] });
  await r.runner.idle();
  const lines = checkLines(r);
  assert.equal(lines.length, 5);
  assert.match(lines[0]!, /following UAL12/);
  for (const l of lines.slice(1)) {
    assert.match(l, /UAL12: position/);
    assert.match(l, /\(was position/);
    assert.doesNotMatch(l, /not current|old|not changed/);
  }
  assert.equal(r.refreshes.length, 0);
  assert.equal(r.turns.length, 0);
  assert.equal(resultOf(r).step_results[0]!["confirmed"], true);
});

test("R166: a reading with its time only in its words (\"at 12:57:37Z\") is judged too, from the machine's clock", async () => {
  // the page/agent path gives no at_ms: the time is read out of the detail
  const r = rig({ read: () => ({ readable: true, target: "QFA2", detail: "position -0.2130, 105.8257, at 12:57:37Z" }) });
  await r.assign({ instruction: "do the steps", steps_meta: [watchStep] });
  await until(() => checkLines(r).length >= 1, "check 1");
  assert.match(checkLines(r)[0]!, /over an hour old/);
  assert.doesNotMatch(checkLines(r)[0]!, /following/);
  await until(() => questions(r).length === 1, "question");
  await r.steer("Skip");
  await r.runner.idle();
});

test("R166: how old is too old is configurable: an hour old is fine when the limit is two hours", async () => {
  const r = rig({ read: (_t, t) => ({ readable: true, target: "QFA2", detail: `position ${t}, 1.0, at 13:08:00Z`, at_ms: Z("13:08:00") }), staleAfterS: 7200 });
  await r.assign({ instruction: "do the steps", steps_meta: [{ ...watchStep, for_min: 1 }] });
  await r.runner.idle();
  assert.match(checkLines(r)[0]!, /following QFA2/);
  assert.equal(checkLines(r).some((l) => /not current/.test(l)), false);
});

test("R166 (owner: \"Fallback is still working, not no live feed\"): a FALLBACK answer with fresh times reads as a normal watch", async () => {
  // the app says FALLBACK (the backup feed) with a reason text; the times are fresh and moving: nothing is stale, nothing is tried
  const r = rig({
    read: (_target, t) => {
      const m = moving("UAL12", t);
      return { ...m, detail: `Live Flights FALLBACK (no live feed): ${m.detail}` };
    },
    refresh: () => assert.fail("FALLBACK is a working state: no fresh try") as never,
  });
  await r.assign({ instruction: "do the steps", steps_meta: [{ ...watchStep, for_min: 2 }] });
  await r.runner.idle();
  const lines = checkLines(r);
  assert.equal(lines.length, 5);
  assert.match(lines[0]!, /following UAL12/);
  for (const l of lines) assert.doesNotMatch(l, /not current|old|failed|not changed/);
  assert.equal(r.refreshes.length, 0);
  assert.equal(r.turns.length, 0);
  assert.equal(resultOf(r).step_results[0]!["confirmed"], true);
});

test("R166 (owner): FALLBACK data that IS old says only how old it is: not that the feed failed or that there is no live feed", async () => {
  const r = rig({ read: () => ({ ...old, detail: `Live Flights FALLBACK (no live feed): ${old.detail}` }) });
  await r.assign({ instruction: "do the steps", steps_meta: [watchStep] });
  await until(() => questions(r).length === 1, "the owner's question");
  const lines = checkLines(r);
  assert.match(lines[0]!, /the data is from 12:57Z, over an hour old/);
  for (const t of [...lines, ...questions(r)]) assert.doesNotMatch(t, /fallback|no live feed|failed|feed is down/i);
  await r.steer("Skip");
  await r.runner.idle();
});
