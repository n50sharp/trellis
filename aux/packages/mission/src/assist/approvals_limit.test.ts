// R113k (Kheira v1.0.7, Cheng 5 Dec: "approval should run out after 15 mins"): every kind of approval ends at 15 minutes as
// "ran out of time" and its action is not done; Stop closes every open approval. A fake clock drives all of it.
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import { createRunApprovals } from "../trust/run_approvals.ts";
import { handleAssist } from "./api.ts";
import { APPROVAL_LIMIT_MS, createChatApprovals, runApprovalRanOut, type ApprovalNoticeIn } from "./approvals.ts";

const MIN = 60_000;

/** One fake clock: now() and the timers that fire when the clock passes them. */
function fakeClock(start = Date.parse("2026-12-05T10:00:00.000Z")) {
  let t = start;
  const timers: Array<{ at: number; fn: () => void; live: boolean }> = [];
  return {
    now: () => new Date(t),
    ms: () => t,
    timer: (fn: () => void, ms: number) => {
      const e = { at: t + ms, fn, live: true };
      timers.push(e);
      return () => void (e.live = false);
    },
    advance(ms: number) {
      const to = t + ms;
      for (;;) {
        const next = timers.filter((e) => e.live && e.at <= to).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        t = Math.max(t, next.at);
        next.live = false;
        next.fn();
      }
      t = to;
    },
  };
}

function setup() {
  const clock = fakeClock();
  const runs = createRunApprovals(clock.now);
  const decided: string[] = [];
  const planned: string[] = [];
  const chat = createChatApprovals({
    runApprovals: runs,
    decide: async (id, d) => void decided.push(`${id}:${d}`),
    now: clock.now,
    timer: clock.timer,
    onPlanDecision: (p) => void planned.push(`${p.mission_id}:${p.decision}`),
  });
  return { clock, runs, chat, decided, planned };
}

function notice(clock: ReturnType<typeof fakeClock>, over: Partial<ApprovalNoticeIn> = {}): ApprovalNoticeIn {
  return { request_id: "pane-1", state: "pending", pane_id: "p1", step: 1, kind: "click", label: "Click Pay", summary: "Click the Pay button", wait_ms: APPROVAL_LIMIT_MS, deadline: clock.ms() + APPROVAL_LIMIT_MS, ...over };
}

const only = (chat: ReturnType<typeof setup>["chat"], id: string) => chat.messages().find((m) => m.approval.request_id === id)!;

test("the limit is 15 minutes", () => {
  assert.equal(APPROVAL_LIMIT_MS, 15 * MIN);
});

test("a pane approval ends at 15 minutes as 'ran out of time'; answering it later is refused and nothing is done", async () => {
  const { clock, chat, decided } = setup();
  chat.notice(notice(clock));
  clock.advance(15 * MIN - 1000);
  assert.equal(only(chat, "pane-1").approval.state, "pending", "still open at 14:59");
  clock.advance(1000);
  const m = only(chat, "pane-1");
  assert.equal(m.approval.state, "expired");
  assert.match(m.text, /Ran out of time: Click the Pay button/);
  assert.match(m.text, /I did not do it/);
  assert.equal(m.approval.late, undefined, "it is not reopened as 'late'");
  assert.deepEqual(chat.open?.(), [], "no longer open");
  await assert.rejects(chat.decide("pane-1", "approve", "sam"), (e: { code?: string; message?: string }) => e.code === "E_CONFLICT" && /ran out of time/.test(e.message ?? ""));
  assert.deepEqual(decided, [], "the waiting action was never told to go ahead");
});

test("when the pane controller gives up (timeout or expired) the card ends as 'ran out of time' and a later notice does not reopen it", () => {
  const { clock, chat } = setup();
  for (const state of ["timeout", "expired"] as const) {
    const id = `pane-${state}`;
    chat.notice(notice(clock, { request_id: id }));
    chat.notice(notice(clock, { request_id: id, state }));
    assert.equal(only(chat, id).approval.state, "expired");
    assert.match(only(chat, id).text, /^Ran out of time/);
    chat.notice(notice(clock, { request_id: id }));
    assert.equal(only(chat, id).approval.state, "expired", "a pending notice after the end does not reopen it");
  }
});

test("a terminal approval runs out the same way", () => {
  const { clock, chat } = setup();
  chat.notice(notice(clock, { request_id: "term-1", pane_id: "terminal", kind: "terminal", summary: "Run in the terminal: ls" }));
  clock.advance(15 * MIN);
  assert.equal(only(chat, "term-1").approval.state, "expired");
});

test("a plan approval runs out at 15 minutes: the plan is not started and not cancelled", async () => {
  const { clock, chat, planned } = setup();
  const posted = chat.postPlan({ mission_id: "m1", revision: 1, title: "Check prices", steps: [{ step_no: 1, instruction: "Open the list", assignee: "minion:effibit01" }] });
  assert.ok(posted.approval.expires_at, "the plan card has an end time");
  assert.equal(Date.parse(posted.approval.expires_at!) - clock.ms(), 15 * MIN);
  clock.advance(15 * MIN);
  const m = only(chat, "plan:m1:r1");
  assert.equal(m.approval.state, "expired");
  assert.match(m.text, /Ran out of time/);
  await assert.rejects(chat.decide("plan:m1:r1", "approve"), (e: { code?: string }) => e.code === "E_CONFLICT");
  assert.deepEqual(planned, [], "no start, no cancel");
});

test("run, explore and Watch/Learn approvals run out at 15 minutes: the waiting task hears no and the card says 'ran out of time'", async () => {
  const { clock, runs, chat } = setup();
  const run = runs.request({ mission_id: "m1", task_id: "t1", minion: "effibit01", what: "Open the price list" });
  const explore = runs.request({ mission_id: "m1", task_id: "learn-rec:p1:1", minion: "effibit01", what: "Look around the Orders app" });
  const api = runs.request({ mission_id: "m1", task_id: "learn-api:p2:1", minion: "effibit01", what: "Learn the Orders API" });
  assert.equal(only(chat, "run:1").approval.expires_at, new Date(clock.ms() + 15 * MIN).toISOString(), "a run card shows its end time");
  clock.advance(15 * MIN - 1000);
  assert.equal(runs.get("run:1")!.state, "pending", "still waiting at 14:59");
  clock.advance(1000);
  assert.equal(await run.decision, "deny", "the waiting task is refused");
  assert.equal(await explore.decision, "deny");
  assert.equal(await api.decision, "deny");
  for (const [id, kind, r] of [["run:1", "run", run], ["run:2", "learn_api", explore], ["run:3", "learn_api", api]] as const) {
    const m = only(chat, id);
    assert.equal(m.approval.state, "expired");
    assert.equal(m.approval.kind, kind);
    assert.match(m.text, /^Ran out of time/);
    assert.equal(runApprovalRanOut(r.approval), true, "the agent can be told it ran out of time");
  }
  await assert.rejects(chat.decide("run:1", "approve"), (e: { code?: string; message?: string }) => e.code === "E_CONFLICT" && /ran out of time/.test(e.message ?? ""));
});

test("a run approval decided before 15 minutes does not expire later and its timer is dropped", async () => {
  const { clock, runs, chat } = setup();
  const r = runs.request({ mission_id: "m1", task_id: "t1", minion: "m", what: "x" });
  await chat.decide("run:1", "approve", "sam");
  assert.equal(await r.decision, "approve");
  clock.advance(30 * MIN);
  assert.equal(only(chat, "run:1").approval.state, "approved");
  assert.equal(runApprovalRanOut(r.approval), false);
});

test("a run approval read after the limit with no timer firing is closed on that read", async () => {
  const clock = fakeClock();
  const runs = createRunApprovals(clock.now);
  const chat = createChatApprovals({ runApprovals: runs, decide: async () => undefined, now: clock.now, timer: () => () => {} });
  const r = runs.request({ mission_id: "m1", task_id: "t1", minion: "m", what: "x" });
  clock.advance(15 * MIN);
  assert.equal(chat.messages()[0]!.approval.state, "expired");
  assert.equal(await r.decision, "deny");
});

test("Stop closes every open approval of the chat: pane, plan, run and Learn; they say 'Stopped' and nothing runs", async () => {
  const { clock, runs, chat, decided, planned } = setup();
  chat.notice(notice(clock));
  chat.postPlan({ mission_id: "m1", revision: 1, steps: [{ step_no: 1, instruction: "Open", assignee: "minion:a" }] });
  const run = runs.request({ mission_id: "m1", task_id: "t1", minion: "m", what: "Open the list" });
  const learn = runs.request({ mission_id: "m1", task_id: "learn-rec:p1:1", minion: "m", what: "Watch me" });
  assert.equal(chat.cancelAll(), 4);
  assert.equal(await run.decision, "deny");
  assert.equal(await learn.decision, "deny");
  for (const id of ["pane-1", "plan:m1:r1", "run:1", "run:2"]) {
    const m = only(chat, id);
    assert.equal(m.approval.state, "cancelled", id);
    assert.equal(m.approval.stopped, true, id);
    assert.match(m.text, id.startsWith("plan:") ? /^Stopped:/ : /^Cancelled: the run was stopped/, id);
  }
  assert.equal(runApprovalRanOut(run.approval), false, "stopped is not 'ran out of time'");
  assert.equal(chat.cancelAll(), 0, "nothing left open");
  clock.advance(20 * MIN);
  assert.equal(only(chat, "pane-1").approval.state, "cancelled", "the limit does not rewrite a stopped card");
  assert.deepEqual([decided, planned], [[], []]);
});

test("'stop' in the Overlord chat closes the approvals of no mission, a mission's closes from its own chat; other words close nothing (R194)", async () => {
  const { clock, runs, chat } = setup();
  chat.notice(notice(clock));
  runs.request({ mission_id: "m1", task_id: "t1", minion: "m", what: "x" });
  const asked: string[] = [];
  const assist = { ask: async (i: { text: string }) => (asked.push(i.text), { say: "ok" }) } as never;
  const server = http.createServer((req, res) => void handleAssist(req, res, { assist, owner: () => "human:sam", approvals: chat }).then((ok) => ok || res.writeHead(404).end()));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const say = (text: string, mission_id?: string) => fetch(`http://127.0.0.1:${port}/mission/api/assist`, { method: "POST", body: JSON.stringify({ screen: "operate", text, ...(mission_id ? { mission_id } : {}) }) });
  try {
    await say("what is the status of the mission");
    assert.equal(chat.open?.().length, 2, "ordinary words leave the approvals open");
    await say("Stop.");
    assert.deepEqual(chat.open?.().map((o) => o.request_id), ["run:1"], "the Overlord chat's stop closed the pane notice only");
    assert.equal(only(chat, "pane-1").approval.stopped, true);
    assert.equal(runs.get("run:1")!.state, "pending", "mission m1's approval still waits");
    await say("Stop.", "m1");
    assert.deepEqual(chat.open?.(), [], "stop in m1's chat closed it");
    assert.deepEqual(asked, ["what is the status of the mission", "Stop.", "Stop."], "the chat still hears the word");
    assert.equal(only(chat, "run:1").approval.stopped, true);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
