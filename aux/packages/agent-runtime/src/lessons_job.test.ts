// v1.1.2 M10 strategy lessons (research/v1.1-memory-skills/06-v1.1.2-design.md decisions 1 and 6): the background agent's
// side against a fake aux-node bus at the process edge and a stub model. The job reads its one turn (history.turn), makes ONE
// curation call, saves at most 2 one-sentence lessons through D2's save check (type lesson, subject lesson, kind = the goal
// fingerprint, from = the turn's event id), changes nothing on a junk answer, merges a duplicate, never reads a trivial turn and
// stops at once on bg.stop. The queue side (which turns make a job) is memory/src/lesson_jobs.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";

import { JOB_RUNNERS, type JobCtx, type JobEnv } from "./background/jobs.ts";
import { DECISION_SYSTEM } from "./background/save_check.ts";
import {
  goalFingerprint,
  LESSON_JOB,
  LESSON_MAX,
  LESSON_MAX_AGE_MS,
  LESSON_SUBJECT,
  LESSON_SYSTEM,
  lessonKind,
  lessonPrompt,
  makeLessonJob,
  parseLessons,
  runLessonJob,
  type LessonCount,
} from "./background/jobs/lessons.ts";
import { normaliseText } from "../../memory/src/text.ts";

type Ev = { event_id: string; seq: number; kind: string; ts: string; session_id: string; sensitivity?: string; payload: Record<string, unknown> };

interface Task {
  turn: string;
  goal: string;
  result: string;
  steps: number;
  reply: string;
  failedTool?: boolean;
  task_id?: string;
}

let seq = 0;
function turnEvents(t: Task): Ev[] {
  const ev = (kind: string, payload: Record<string, unknown>): Ev => ({ event_id: `${t.turn}-e${++seq}`, seq, kind, ts: new Date().toISOString(), session_id: `s-${t.turn}`, sensitivity: "internal", payload });
  const out: Ev[] = [ev("user_msg", { content: [{ type: "text", text: t.goal }] })];
  for (let i = 0; i < t.steps; i++) {
    out.push(ev("tool_call", { tool_call_id: `${t.turn}-c${i}`, tool: i === 0 ? "browser" : "shell" }));
    out.push(ev("tool_result", { tool_call_id: `${t.turn}-c${i}`, ok: !(t.failedTool && i === t.steps - 1) }));
  }
  if (t.reply) out.push(ev("assistant_msg", { content: [{ type: "text", text: t.reply }] }));
  out.push(
    ev("turn_outcome", {
      turn_id: t.turn,
      session_id: `s-${t.turn}`,
      agent_id: "overlord",
      goal: t.goal,
      result: t.result,
      steps: t.steps,
      tools_failed: t.failedTool ? 1 : 0,
      owner_signal: "none",
      ms: 10,
      ...(t.task_id ? { mission_id: "m1", task_id: t.task_id } : {}),
    }),
  );
  return out;
}

const TASKS: Task[] = [
  { turn: "ok-1", goal: "Save the March report in Excel on effibit01", result: "done", steps: 3, reply: "Saved the report." },
  { turn: "ok-2", goal: "Restart the backup service on ryzen", result: "done", steps: 2, reply: "Restarted." },
  { turn: "ok-3", goal: "Mission task: export the invoices", result: "done", steps: 1, reply: "Exported.", task_id: "task-7" },
  { turn: "fail-1", goal: "Upload the build to the shared drive", result: "failed", steps: 4, reply: "", failedTool: true },
  { turn: "fail-2", goal: "Fix the flaky cron test", result: "capped", steps: 5, reply: "I ran out of steps.", failedTool: true },
  { turn: "trivial", goal: "What time is it?", result: "done", steps: 1, reply: "It is 9." },
];

type Call = { method: string; params: Record<string, unknown> };
interface Item {
  item_id: string;
  text: string;
  open: boolean;
  subject?: string;
  kind?: string;
}

/** aux-node at the process edge: history.turn per turn id, memory.remember with D1's supersede, save_check_facts with exact twins. */
function fakeBus(tasks: Task[]) {
  const calls: Call[] = [];
  const turns = new Map(tasks.map((t) => [t.turn, turnEvents(t)]));
  const items: Item[] = [];
  const bus = {
    request: async <R>(method: string, params: unknown): Promise<R> => {
      const p = (params ?? {}) as Record<string, unknown>;
      calls.push({ method, params: p });
      if (method === "history.turn") return { events: turns.get(String(p.turn_id)) ?? [] } as R;
      if (method === "memory.remember") {
        let closed: string | undefined;
        if (typeof p.subject === "string") {
          const old = items.find((i) => i.open && i.subject === p.subject && i.kind === p.kind);
          if (old) {
            old.open = false;
            closed = old.item_id;
          }
        }
        const it: Item = { item_id: `item${items.length + 1}`, text: String(p.text), open: true, ...(typeof p.subject === "string" ? { subject: p.subject, kind: String(p.kind) } : {}) };
        items.push(it);
        return { item_id: it.item_id, event_id: `ev-${it.item_id}`, ...(closed ? { closed } : {}) } as R;
      }
      if (method === "memory.save_check_facts") {
        const it = items.find((i) => i.item_id === p.item_id);
        const twin = it && items.find((i) => i.open && i.item_id !== it.item_id && normaliseText(i.text) === normaliseText(it.text));
        return { ...(it ? { item: { ...it } } : {}), ...(twin ? { duplicate_of: { ...twin } } : {}), similar: [] } as R;
      }
      if (method === "memory.forget") {
        const it = items.find((i) => i.item_id === p.item_id);
        if (it) it.open = false;
        return { item_id: p.item_id } as R;
      }
      return { ok: true } as R;
    },
  };
  return { bus, calls, items };
}

function ctxFor(ref: string, ac = new AbortController(), agent = "overlord"): JobCtx {
  return { job: { job_id: `lesson:${ref}`, kind: LESSON_JOB, for_agent: agent, ref, attempt: 1 }, signal: ac.signal, usage: async () => undefined, touch: () => undefined };
}

type Ask = { system: string; prompt: string };

/** A stub model: lesson answers by turn, the save check never asked (nothing similar is stored). */
function stubModel(answer: (prompt: string) => string) {
  const asks: Ask[] = [];
  const ask = () => async (req: { system: string; prompt: string; signal: AbortSignal }) => {
    asks.push({ system: req.system, prompt: req.prompt });
    if (req.system === DECISION_SYSTEM) return JSON.stringify({ action: "add", why: "new" });
    return answer(req.prompt);
  };
  return { ask, asks };
}

const userMsgId = (events: Ev[]) => events.find((e) => e.kind === "user_msg")!.event_id;

test("M10 registration: lesson is a default job kind", () => {
  assert.equal(LESSON_JOB, "lesson");
  assert.equal(JOB_RUNNERS.lesson, runLessonJob);
  assert.equal(LESSON_MAX, 2);
  assert.equal(LESSON_SUBJECT, "lesson");
});

test("M10: the 5 queued tasks each get one model call; lessons are saved with from, subject lesson, kind = the goal fingerprint", async () => {
  const { bus, calls, items } = fakeBus(TASKS);
  const env = { bus } as unknown as JobEnv;
  const model = stubModel((prompt) => {
    if (prompt.includes("Upload the build")) return JSON.stringify({ lessons: [{ text: "Check the shared drive is mounted before uploading a build." }, { text: "Do not retry an upload that failed for lack of space." }] });
    if (prompt.includes("Save the March report")) return "```json\n" + JSON.stringify({ lessons: [{ text: "When Excel asks to save, press Enter, not Ctrl+S." }] }) + "\n```";
    return JSON.stringify({ lessons: [] });
  });
  const counts: LessonCount[] = [];
  const job = makeLessonJob({ ask: model.ask, onCount: (c) => void counts.push(c) });
  const queued = ["ok-1", "ok-2", "ok-3", "fail-1", "fail-2"]; // what memory/src/lesson_jobs.test.ts queues for the same 6 tasks
  const results = [];
  for (const ref of queued) results.push(await job(env, ctxFor(ref)));
  assert.deepEqual(results.map((r) => r.status), ["done", "done", "done", "done", "done"]);

  // the trivial turn is never read, never sent
  const read = calls.filter((c) => c.method === "history.turn").map((c) => c.params.turn_id);
  assert.deepEqual(read, queued);
  assert.ok(!model.asks.some((a) => a.prompt.includes("What time is it?")));
  // ONE lesson call per task; the save check made no call (nothing similar)
  assert.equal(model.asks.filter((a) => a.system === LESSON_SYSTEM).length, 5);
  assert.equal(model.asks.filter((a) => a.system === DECISION_SYSTEM).length, 0);
  // ok and failed tasks are both asked, each with its result
  const failPrompt = model.asks.find((a) => a.prompt.includes("Upload the build"))!.prompt;
  assert.match(failPrompt, /failed/i);
  assert.match(failPrompt, /avoid/i);
  assert.match(model.asks.find((a) => a.prompt.includes("Save the March report"))!.prompt, /worked/i);

  // 3 lessons saved, each from its turn's event id, type lesson (the "Lesson:" mark), subject lesson, kind = goal fingerprint
  const saves = calls.filter((c) => c.method === "memory.remember");
  assert.equal(saves.length, 3);
  for (const s of saves) {
    assert.equal(s.params.agent, "overlord");
    assert.equal(s.params.subject, LESSON_SUBJECT);
    assert.match(String(s.params.text), /^Lesson: /);
    assert.equal((s.params.source_event_ids as string[]).length, 1);
  }
  const failSaves = saves.filter((s) => /shared drive|upload/i.test(String(s.params.text)));
  assert.equal(failSaves.length, 2);
  const failRead = (await bus.request<{ events: Ev[] }>("history.turn", { turn_id: "fail-1" })).events;
  for (const s of failSaves) {
    assert.deepEqual(s.params.source_event_ids, [userMsgId(failRead)]);
    assert.ok(String(s.params.kind).startsWith(`${goalFingerprint("Upload the build to the shared drive")}:`), String(s.params.kind));
  }
  assert.notEqual(failSaves[0]!.params.kind, failSaves[1]!.params.kind, "two lessons of one task both stay (D1 keeps one open value per kind)");
  assert.equal(items.filter((i) => i.open).length, 3);
  // every change line names the lesson and where it came from
  const lines = results.flatMap((r) => r.changes);
  assert.equal(lines.length, 3);
  for (const l of lines) {
    assert.ok(l.length <= 200);
    assert.match(l, /^saved lesson ".*" \((done|failed) task\) from \S+ ".*"$/);
  }
  assert.equal(counts.reduce((n, c) => n + c.saved, 0), 3);
});

test("M10: at most 2 lessons, one sentence each; a junk answer changes nothing", async () => {
  assert.deepEqual(
    parseLessons(JSON.stringify({ lessons: [{ text: "One." }, { text: "Use the staging copy first, then the real file." }, { text: "Check   the\nmount first." }, { text: "A third." }, { text: "Use the staging copy first, then the real file." }] })),
    ["Use the staging copy first, then the real file.", "Check the mount first."],
  );
  assert.deepEqual(parseLessons("[]"), []);
  assert.deepEqual(parseLessons(JSON.stringify(["Always keep a backup before an upgrade."])), ["Always keep a backup before an upgrade."]);
  assert.equal(parseLessons("Sure! Here are some lessons: be careful."), null);
  assert.equal(parseLessons('{"facts": []}'), null);
  assert.equal(parseLessons(JSON.stringify({ lessons: [{ text: "x".repeat(400) }] }))?.length, 0, "a lesson longer than one sentence is dropped");

  const { bus, calls } = fakeBus(TASKS);
  const model = stubModel(() => "I think the task went well overall.");
  const r = await makeLessonJob({ ask: model.ask })({ bus } as unknown as JobEnv, ctxFor("ok-2"));
  assert.equal(r.status, "done");
  assert.deepEqual(r.changes, []);
  assert.match(r.error ?? "", /no usable answer/);
  assert.equal(calls.filter((c) => c.method === "memory.remember" || c.method === "memory.forget").length, 0);
});

test("M10: a duplicate lesson merges (the save check closes the new copy)", async () => {
  const twins: Task[] = [
    { turn: "a", goal: "Upload the build to the shared drive", result: "failed", steps: 3, reply: "", failedTool: true },
    { turn: "b", goal: "Upload the nightly build to the drive", result: "done", steps: 3, reply: "Uploaded." },
  ];
  const { bus, items } = fakeBus(twins);
  const model = stubModel(() => JSON.stringify({ lessons: [{ text: "Check the shared drive is mounted before uploading a build." }] }));
  const job = makeLessonJob({ ask: model.ask });
  const r1 = await job({ bus } as unknown as JobEnv, ctxFor("a"));
  const r2 = await job({ bus } as unknown as JobEnv, ctxFor("b"));
  assert.match(r1.changes[0]!, /^saved lesson/);
  assert.match(r2.changes[0]!, /^already known: /);
  assert.equal(items.filter((i) => i.open).length, 1, "one lesson left in use");
  assert.equal(items[0]!.open, true, "the first copy stays");
});

test("M10: the trivial, background, silent and secret turns are never sent to the model", async () => {
  const silent: Task = { turn: "silent", goal: "nightly check", result: "done", steps: 3, reply: "[SILENT]" };
  const { bus } = fakeBus([...TASKS, silent]);
  const model = stubModel(() => JSON.stringify({ lessons: [{ text: "Never sent." }] }));
  const job = makeLessonJob({ ask: model.ask });
  const env = { bus } as unknown as JobEnv;
  // a trivial turn handed out anyway (an older queue): skipped by the same rule, before any model call
  assert.equal((await job(env, ctxFor("trivial"))).status, "skipped");
  assert.equal((await job(env, ctxFor("silent"))).status, "skipped");
  assert.equal((await job(env, ctxFor("ok-1", new AbortController(), "background"))).status, "skipped");
  // a secret turn
  const secretBus = fakeBus(TASKS);
  const orig = secretBus.bus.request;
  secretBus.bus.request = async <R>(m: string, p: unknown): Promise<R> => {
    const r = await orig<R>(m, p);
    if (m === "history.turn") for (const e of (r as { events: Ev[] }).events) if (e.kind === "user_msg") e.sensitivity = "secret";
    return r;
  };
  assert.equal((await job({ bus: secretBus.bus } as unknown as JobEnv, ctxFor("ok-1"))).status, "skipped");
  // a task older than 7 days (a node.db rebuild queues every old turn again): skipped before any model call
  const later = new Date(Date.now() + LESSON_MAX_AGE_MS + 60_000);
  const old = await job({ bus, now: () => later } as unknown as JobEnv, ctxFor("ok-1"));
  assert.equal(old.status, "skipped");
  assert.match(old.error ?? "", /older than 7 days/);
  assert.equal(model.asks.length, 0);
  // the failed turn with no reply is still read (failures teach)
  assert.ok(lessonPrompt({ goal: "g", result: "failed", tools: [{ name: "shell", ok: false }], steers: [], reply: "" }).includes("failed"));
  assert.match(lessonKind("Upload the build", "Lesson: x"), /^[0-9a-f]{12}:[0-9a-f]{6}$/);
});

test("M10: bg.stop stops at once: before the call nothing is asked; during a save its check is taken back", async () => {
  const { bus, calls } = fakeBus(TASKS);
  const ac = new AbortController();
  ac.abort();
  const model = stubModel(() => JSON.stringify({ lessons: [{ text: "Never sent." }] }));
  const r = await makeLessonJob({ ask: model.ask })({ bus } as unknown as JobEnv, ctxFor("ok-1", ac));
  assert.equal(r.status, "failed");
  assert.equal(r.error, "stopped");
  assert.equal(model.asks.length, 0);
  assert.equal(calls.length, 0);

  // stopped while the save check runs: the new lesson is taken back, no half change
  const two = fakeBus(TASKS);
  const ac2 = new AbortController();
  const orig = two.bus.request;
  two.bus.request = async <R>(m: string, p: unknown): Promise<R> => {
    if (m === "memory.save_check_facts") {
      ac2.abort();
      throw Object.assign(new Error("stopped"), { code: "E_STOPPED" });
    }
    return orig<R>(m, p);
  };
  const m2 = stubModel(() => JSON.stringify({ lessons: [{ text: "Check the mount before uploading." }] }));
  const r2 = await makeLessonJob({ ask: m2.ask })({ bus: two.bus } as unknown as JobEnv, ctxFor("fail-1", ac2));
  assert.equal(r2.status, "failed");
  assert.equal(r2.error, "stopped");
  assert.equal(two.items.filter((i) => i.open).length, 0, "the save went with its check");
});
