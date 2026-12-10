// v1.1.1 D3 M9 nightly sleep pass (research/v1.1-memory-skills/05-v1.1.1-design.md D3, decision 4) end to end on the real
// bus path: a fixture day of 40 turns (37 owner turns of overlord, 1 silent scheduled run, 2 turns of the background agent)
// in the fake ledger; the daily run queues one sleep job for overlord (memory projection.ts); the background agent runs it
// (agent-runtime background/jobs/sleep.ts) over its own peer (memory.sleep_input, memory.remember, D2's save check,
// memory.set_importance) with a stub model. Then the change rows (from + the owner's words), undo of the whole pass, bg.stop
// mid-pass, and the heartbeat (sleep stale after 26 h without a run). Prints MEMEVAL m9_changes / m9_closed / m9_quotes_ok.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { JOB_RUNNERS, runOwnerChangeJob, type JobCtx, type JobEnv } from "../../agent-runtime/src/background/jobs.ts";
import { DECISION_SYSTEM } from "../../agent-runtime/src/background/save_check.ts";
import { makeSleepJob, SLEEP_SYSTEM, type SleepCount } from "../../agent-runtime/src/background/jobs/sleep.ts";
import { BG_DAILY_JOB_ID, Projector, bgReadyJobs } from "../../memory/src/projection.ts";
import { normaliseText } from "../../memory/src/text.ts";
import { fixture } from "../../memory/src/testdata/helpers.ts";
import { BUS_EXTENSION_METHODS } from "./agents.ts";
import { BackgroundService, SCHEDULED_KINDS } from "./background.ts";
import { BackgroundGate, type BackgroundAgentsPort, type GateClock } from "./background_gate.ts";
import { MEMORY_BACKGROUND_METHODS, MemoryService, memoryExtensionHandler, registerMemoryBusHandlers } from "./memory.ts";

const code = (c: string) => (e: unknown) => (e as { code?: string }).code === c || (e as { data?: { code?: string } }).data?.code === c;
const at = (s: string) => Date.parse(s);

/** What the owner said during the day that is worth keeping (turn number -> words). */
const SAYS: Record<number, string> = {
  3: "By the way I moved, my timezone is Asia/Bangkok now.",
  10: "The build server is now ryzen, not effibit01 any more.",
  15: "Please always answer me in short bullet points, I read on my phone.",
  25: "My daughter's name is Lina, she starts school in January.",
  33: "Our staging database lives on effibit02, next to the backups.",
};
const SILENT_TEXT = "SILENT DAILY CHECK: look at the disk usage";
const BG_TEXT = "BACKGROUND WORK TEXT: review the turn";

async function open(t: Parameters<typeof fixture>[0]) {
  const { ledger, dir } = await fixture(t, { vectors: false });
  const clock = { now: at("2026-12-10T03:30:00.000Z") };
  const mem = await MemoryService.open({
    stateDir: path.join(dir, "state"),
    embedder: "off",
    read: ledger.read,
    append: ledger.append,
    agentHome: (a) => path.join(dir, "homes", a),
    now: () => clock.now,
  });
  t.after(async () => {
    await mem.close();
  });
  const peer = (agent: string) => {
    const handlers = new Map<string, (p: unknown) => unknown>();
    registerMemoryBusHandlers({ handle: (m: string, fn: (p: unknown) => unknown) => void handlers.set(m, fn) } as never, agent, mem);
    for (const m of BUS_EXTENSION_METHODS) {
      const h = memoryExtensionHandler(mem, m);
      if (h) handlers.set(m, (p) => h(agent, p));
    }
    return async <R = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<R> => {
      const h = handlers.get(method);
      if (!h) throw Object.assign(new Error(`${method}: not served`), { code: "-32601" });
      return (await h(params)) as R;
    };
  };
  const owner = peer("overlord");
  const bg = peer("background");
  /** The owner tells overlord to remember something (at the ledger's time). */
  const remember = async (text: string, extra: Record<string, unknown> = {}) => {
    const src = ledger.userMsg(text, { agent_id: "overlord", session_id: "s0" });
    return (await owner<{ item_id: string }>("memory.remember", { text, session_id: "s0", source_event_ids: [src.event_id], ...extra })).item_id;
  };
  return { ledger, mem, clock, owner, bg, remember, dir };
}

type Ctx = Awaited<ReturnType<typeof open>>;

/** Items before the day: two stale ones, one recalled (not stale), two that today's turns update. */
async function before(c: Ctx) {
  c.ledger.clock = at("2026-10-01T09:00:00.000Z");
  const dog = await c.remember("The owner's dog is called Rex.");
  const tea = await c.remember("The owner likes green tea in the afternoon.");
  const kheira = await c.remember("The owner works on the Kheira project every day.");
  c.ledger.clock = at("2026-12-01T09:00:00.000Z");
  c.ledger.push({
    kind: "turn_outcome",
    agent_id: "overlord",
    session_id: "s0",
    payload: { turn_id: "t-old", session_id: "s0", agent_id: "overlord", goal: "g", result: "done", steps: 0, tools_failed: 0, owner_signal: "none", ms: 1, recall_ids: [kheira] },
  });
  c.ledger.clock = at("2026-12-08T09:00:00.000Z");
  const paris = await c.remember("The owner's timezone is Europe/Paris.", { subject: "owner", kind: "timezone" });
  const build = await c.remember("The build server is effibit01.");
  return { dog, tea, kheira, paris, build };
}

/** The fixture day: 40 turns on 9 Dec (37 owner turns, 1 silent scheduled run, 2 background turns). */
function day(c: Ctx): Map<number, string> {
  c.ledger.clock = at("2026-12-09T04:00:00.000Z");
  const ids = new Map<number, string>();
  for (let n = 1; n <= 40; n++) {
    if (n === 7 || n === 29) {
      c.ledger.userMsg(BG_TEXT, { agent_id: "background", session_id: "bg-2026-12-09" });
      c.ledger.assistantMsg("saved nothing", { agent_id: "background", session_id: "bg-2026-12-09" });
      continue;
    }
    if (n === 20) {
      ids.set(n, c.ledger.userMsg(SILENT_TEXT, { agent_id: "overlord", session_id: "cron-1" }).event_id);
      c.ledger.assistantMsg("[SILENT]", { agent_id: "overlord", session_id: "cron-1" });
      continue;
    }
    const text = SAYS[n] ?? `Can you look at the logs of job ${n} and tell me what failed?`;
    ids.set(n, c.ledger.userMsg(text, { agent_id: "overlord", session_id: "s1" }).event_id);
    c.ledger.assistantMsg("working on it", { agent_id: "overlord", session_id: "s1", payload: { content: [{ type: "text", text: "working on it" }], progress: true } });
    c.ledger.assistantMsg(`Done with ${n}.`, { agent_id: "overlord", session_id: "s1" });
  }
  return ids;
}

/** The stub model: proposals for the turns that say something; the save check updates the build server item. */
function stub(prompts: string[], buildId: () => string) {
  return () => async ({ system, prompt, signal }: { system: string; prompt: string; signal: AbortSignal }): Promise<string> => {
    if (signal.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
    prompts.push(prompt);
    if (system === SLEEP_SYSTEM) {
      const items: Array<Record<string, string>> = [];
      for (const m of prompt.matchAll(/^\[(\S+)\] (.*)$/gm)) {
        const from = m[1]!;
        const text = m[2]!;
        if (/timezone is Asia\/Bangkok/.test(text)) items.push({ text: "The owner's timezone is Asia/Bangkok.", type: "fact", from, subject: "owner", kind: "timezone" });
        if (/build server is now ryzen/.test(text)) items.push({ text: "The build server is ryzen.", type: "fact", from });
        if (/short bullet points/.test(text)) items.push({ text: "Answer the owner in short bullet points.", type: "lesson", from });
        if (/daughter's name is Lina/.test(text)) items.push({ text: "The owner's daughter is called Lina.", type: "fact", from });
        if (/staging database/.test(text)) items.push({ text: "The staging database lives on effibit02.", type: "fact", from });
      }
      return JSON.stringify({ items });
    }
    assert.equal(system, DECISION_SYSTEM);
    if (/^New memory: The build server is ryzen\.$/m.test(prompt) && prompt.includes(`[${buildId()}] `)) return JSON.stringify({ action: "update", target: buildId(), why: "the build server moved" });
    return JSON.stringify({ action: "add", why: "new information" });
  };
}

function ctxOf(job: { job_id: string; kind: string; for_agent: string | null; ref: string }, ac = new AbortController()): JobCtx {
  return { job: { job_id: job.job_id, kind: job.kind, ...(job.for_agent ? { for_agent: job.for_agent } : {}), ref: job.ref, attempt: 1 }, signal: ac.signal, usage: async () => undefined, touch: () => undefined };
}

interface ItemRow {
  item_id: string;
  text: string;
  valid_to: string | null;
  close_reason: string | null;
  importance: number;
  source_event_ids: string;
}

test("D3 sleep pass: 40 turns -> saved facts quote their source, background and silent turns never read, 2 merges, nothing else closed, undo restores all", async (t) => {
  for (const m of ["memory.sleep_input", "memory.set_importance"]) {
    assert.ok((MEMORY_BACKGROUND_METHODS as readonly string[]).includes(m), m);
    assert.ok((BUS_EXTENSION_METHODS as readonly string[]).includes(m), `${m} is registered on every agent's peer`);
  }
  assert.equal(typeof JOB_RUNNERS.sleep, "function", "sleep is a default job kind");
  const c = await open(t);
  const { mem, clock, owner, bg, ledger } = c;
  const old = await before(c);
  const ids = day(c);
  ledger.clock = at("2026-12-10T03:30:00.000Z");
  ledger.push({ kind: "cron_run", agent_id: null as never, payload: { job_id: BG_DAILY_JOB_ID, run_id: "r1", outcome: "ok" } });
  await mem.sync();
  const nowIso = () => new Date(clock.now).toISOString();
  const jobs = bgReadyJobs(mem.db, nowIso(), 100).filter((j) => j.kind === "sleep");
  assert.deepEqual(jobs.map((j) => [j.job_id, j.for_agent]), [["sleep:r1:overlord", "overlord"]], "one sleep job, for overlord only (never background)");

  // the chat agent cannot read or write through the pass's methods
  await assert.rejects(owner("memory.sleep_input", {}), code("E_FORBIDDEN"));
  await assert.rejects(owner("memory.set_importance", { item_id: old.dog, importance: 0.1 }), code("E_FORBIDDEN"));
  const input = await bg<{ turns: Array<{ event_id: string; text: string; reply: string }>; stale: Array<{ item_id: string }> }>("memory.sleep_input", { agent: "overlord" });
  assert.equal(input.turns.length, 38, "37 owner turns + the silent run; background turns are not overlord's");
  assert.ok(input.turns.every((x) => x.text !== BG_TEXT));
  assert.equal(input.turns.find((x) => x.event_id === ids.get(20))?.reply, "[SILENT]");
  assert.equal(input.turns.find((x) => x.event_id === ids.get(3))?.reply, "Done with 3.", "the reply, not the progress line");
  assert.deepEqual(input.stale.map((s) => s.item_id).sort(), [old.dog, old.tea].sort(), "not recalled or written for 30 days; the recalled one is not stale");

  const item = (id: string) => mem.db.stmt("SELECT item_id, text, valid_to, close_reason, importance, source_event_ids FROM memory_items WHERE item_id = ?").get(id) as unknown as ItemRow;
  const openItems = () => mem.db.stmt("SELECT item_id, text, importance FROM memory_items WHERE agent_id = 'overlord' AND (valid_to IS NULL OR valid_to > ?) ORDER BY rowid").all(nowIso()) as Array<{ item_id: string; text: string; importance: number }>;
  const beforeOpen = openItems();

  // the background agent runs the job
  const prompts: string[] = [];
  let count: SleepCount | undefined;
  const job = makeSleepJob({ ask: stub(prompts, () => old.build), onCount: (x) => void (count = x) });
  const env = { bus: { request: (m: string, p: unknown) => bg(m, p as Record<string, unknown>) }, home: path.join(c.dir, "homes", "background"), now: () => new Date(clock.now) } as unknown as JobEnv;
  const r = await job(env, ctxOf(jobs[0]!));
  assert.equal(r.status, "done", r.error);

  // background and silent turns are never read
  const sleepPrompts = prompts.filter((p) => p.startsWith("Below are messages"));
  assert.equal(sleepPrompts.length, 2, "37 turns: one call for 30, one for 7");
  for (const p of prompts) {
    assert.ok(!p.includes(BG_TEXT), "a background turn reached the model");
    assert.ok(!p.includes(SILENT_TEXT), "a silent run reached the model");
  }
  assert.deepEqual(count!.skipped.map((s) => s.event_id), [ids.get(20)]);
  assert.equal(count!.read.length, 37);

  // saved facts and lessons, each sourced from the message that said it
  const want: Array<[string, number]> = [
    ["The owner's timezone is Asia/Bangkok.", 3],
    ["The build server is ryzen.", 10],
    ["Lesson: Answer the owner in short bullet points.", 15],
    ["The owner's daughter is called Lina.", 25],
    ["The staging database lives on effibit02.", 33],
  ];
  const after = openItems();
  for (const [text, n] of want) {
    const it = after.find((x) => x.text === text);
    assert.ok(it, `saved: ${text}`);
    assert.deepEqual(JSON.parse(item(it!.item_id).source_event_ids), [ids.get(n)], `${text} comes from turn ${n}`);
  }

  // 2 near duplicates merged by supersede (same subject + kind; the save check said update), text kept in the ledger/table
  assert.match(item(old.paris).close_reason ?? "", /^superseded by /);
  assert.match(item(old.build).close_reason ?? "", /^superseded by item:\S+ \(save check\)/);
  assert.equal(item(old.paris).text, "The owner's timezone is Europe/Paris.", "the merged text is kept");
  // nothing else closed: every item open before the pass is open after, except the two merges
  const closedNow = beforeOpen.filter((b) => !after.some((a) => a.item_id === b.item_id)).map((b) => item(b.item_id));
  const notMerge = closedNow.filter((x) => !/^(superseded by|same as) /.test(x.close_reason ?? ""));
  assert.deepEqual(closedNow.map((x) => x.item_id).sort(), [old.paris, old.build].sort());
  assert.equal(notMerge.length, 0);
  // stale: lower importance, never closed
  assert.equal(item(old.dog).importance, 0.4);
  assert.equal(item(old.tea).importance, 0.4);
  assert.equal(item(old.kheira).importance, 0.5, "recalled on 1 Dec: not stale");
  assert.equal(item(old.dog).valid_to, null);

  // every change is one line quoting the owner's exact words of its source message
  const lines = r.changes.slice(1);
  assert.match(r.changes[0]!, /^went over 37 of 38 messages for overlord: 3 saved, 2 merged, 0 already known, 0 flagged, 2 lowered \(to undo, say "undo background change sleep:r1:overlord"\)$/);
  const fromLines = lines.filter((l) => / from [0-9a-f-]{36} "/.test(l));
  assert.equal(fromLines.length, 5);
  let quotesOk = 1;
  for (const [, n] of want) {
    const l = fromLines.find((x) => x.includes(` from ${ids.get(n)} "`));
    const q = l ? / from \S+ "(.*)"$/.exec(l)?.[1] : undefined;
    if (!l || !q || !SAYS[n]!.startsWith(q) || q.length < Math.min(40, SAYS[n]!.length)) quotesOk = 0;
  }
  assert.equal(quotesOk, 1, JSON.stringify(fromLines));
  assert.ok(r.changes.every((l) => l.length <= 200));

  // the Memory page's change row carries from = the event id and up to 200 characters of the exact words
  ledger.push({ kind: "bg_job_run", agent_id: "background", payload: { job_id: jobs[0]!.job_id, status: "done", attempt: 1, changes: r.changes } });
  await mem.sync();
  const rows = await mem.readView().changes({});
  const row = rows.find((x) => x.ref === `change:${jobs[0]!.job_id}`);
  assert.ok(row, JSON.stringify(rows.map((x) => x.ref)));
  const from = row!.from as Array<{ event_id: string; words: string }>;
  assert.deepEqual(from.map((f) => f.event_id), want.map(([, n]) => ids.get(n)));
  for (const [, n] of want) assert.equal(from.find((f) => f.event_id === ids.get(n))!.words, SAYS[n]);
  const m9Changes = lines.length;
  const m9Closed = notMerge.length;

  // undo restores all: what the pass added is closed, the merged ones come back, importance goes back
  clock.now += 60_000;
  const u = await runOwnerChangeJob(env, ctxOf({ job_id: "own-1", kind: "owner_change", for_agent: "overlord", ref: "undo sleep:r1:overlord" }));
  assert.equal(u.status, "done", u.error);
  assert.match(u.changes[0]!, /^undid background change sleep:r1:overlord: closed 5 new memories, put back 2 merged, 2 importances back$/);
  const restored = openItems();
  assert.deepEqual(restored.map((x) => normaliseText(x.text)).sort(), beforeOpen.map((x) => normaliseText(x.text)).sort(), "the open memories are what they were before the pass");
  assert.equal(item(old.dog).importance, 0.5);
  assert.equal(item(old.tea).importance, 0.5);
  const hist = await owner<{ facts: Array<{ text: string; valid_to: string | null }> }>("memory.manage", { action: "history", subject: "owner", kind: "timezone", session_id: "s1" });
  assert.equal(hist.facts.find((f) => f.valid_to === null)?.text, "The owner's timezone is Europe/Paris.", "the fact is Paris again");
  const again = await runOwnerChangeJob(env, ctxOf({ job_id: "own-2", kind: "owner_change", for_agent: "overlord", ref: "undo sleep:r1:overlord" }));
  assert.match(again.changes[0]!, /was undone already/);
  console.log(`MEMEVAL m9_changes=${m9Changes} m9_closed=${m9Closed} m9_quotes_ok=${quotesOk} m9_merged=${count!.merged} m9_read=${count!.read.length} m9_skipped=${count!.skipped.length} m9_model_calls=${count!.model_calls}`);
});

test("D3 bg.stop mid-pass leaves no half change: every save left open went through its check, undo takes back the rest", async (t) => {
  const c = await open(t);
  const old = await before(c);
  day(c);
  c.ledger.clock = at("2026-12-10T03:30:00.000Z");
  await c.mem.sync();
  const nowIso = () => new Date(c.clock.now).toISOString();
  const openRows = () => c.mem.db.stmt("SELECT item_id, text FROM memory_items WHERE agent_id = 'overlord' AND (valid_to IS NULL OR valid_to > ?)").all(nowIso()) as Array<{ item_id: string; text: string }>;
  const openIds = () => new Set(openRows().map((x) => x.item_id));
  const openTexts = () => openRows().map((x) => normaliseText(x.text)).sort();
  const beforeTexts = openTexts();
  const beforeIds = openIds();
  const ac = new AbortController();
  const prompts: string[] = [];
  const inner = stub(prompts, () => old.build)();
  let checks = 0;
  const job = makeSleepJob({
    ask: () => async (req) => {
      if (req.system === DECISION_SYSTEM && ++checks === 2) ac.abort(); // bg.stop while the second save's check waits
      return inner(req);
    },
  });
  const env = { bus: { request: (m: string, p: unknown) => c.bg(m, p as Record<string, unknown>) }, home: path.join(c.dir, "homes", "background"), now: () => new Date(c.clock.now) } as unknown as JobEnv;
  c.clock.now += 1_000;
  const r = await job(env, ctxOf({ job_id: "sleep:r9:overlord", kind: "sleep", for_agent: "overlord", ref: "r9" }, ac));
  assert.equal(r.status, "failed");
  assert.equal(r.error, "stopped");
  // the cut save was taken back; the finished one stays; no stale item was touched (the pass stopped before)
  const added = [...openIds()].filter((x) => !beforeIds.has(x));
  assert.equal(added.length, 1, "only the save whose check finished is left");
  const cut = c.mem.db.stmt("SELECT close_reason FROM memory_items WHERE agent_id = 'overlord' AND close_reason LIKE 'stopped before its check%'").all();
  assert.equal(cut.length, 1);
  const dog = c.mem.db.stmt("SELECT importance FROM memory_items WHERE item_id = ?").get(old.dog) as { importance: number };
  assert.equal(dog.importance, 0.5);
  const rec = JSON.parse(fs.readFileSync(path.join(c.dir, "homes", "background", "background", "undo", "sleep_r9_overlord.json"), "utf8")) as { ops: Array<{ t: string; item_id: string }> };
  assert.deepEqual(rec.ops.filter((o) => o.t === "item_added").map((o) => o.item_id), added);
  // undo of the stopped pass takes back exactly what it left
  const u = await runOwnerChangeJob(env, ctxOf({ job_id: "own-9", kind: "owner_change", for_agent: "overlord", ref: "undo sleep:r9:overlord" }));
  assert.equal(u.status, "done", u.error);
  c.clock.now += 60_000;
  assert.deepEqual(openTexts(), beforeTexts, "the open memories are what they were before the stopped pass");
});

test("D3 heartbeat: sleep is a scheduled kind; once queued, it is reported stale after 26 h without a run", async (t) => {
  assert.ok(SCHEDULED_KINDS.includes("sleep"));
  const { db, ledger, dir } = await fixture(t, { vectors: false });
  ledger.clock = at("2026-12-09T10:00:00.000Z");
  const proj = new Projector({ db, read: ledger.read });
  const gate = new BackgroundGate({ settleMs: 0, claimFile: path.join(dir, "job.claim") });
  const clock: GateClock = { now: () => ledger.clock, setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 10)), clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout) };
  const agents: BackgroundAgentsPort = {
    async startAgent() {
      return { launch_id: "L-1" };
    },
    getRunningEntry: () => null,
    async signalAgent() {
      return { ok: true };
    },
    async launchCaps() {
      return { enforced: false, note: "test" };
    },
  };
  const svc = new BackgroundService({ gate, db: () => db, sync: () => proj.sync(), append: ledger.append, agents, stateDir: dir, machine: () => "ryzen", clock, log: () => undefined });
  t.after(() => {
    svc.close();
    gate.close();
  });
  // a quiet machine: no sleep job ever queued -> sleep is never reported
  ledger.push({ kind: "cron_run", agent_id: null as never, payload: { job_id: BG_DAILY_JOB_ID, run_id: "r0", outcome: "ok" } });
  await proj.sync();
  assert.equal(svc.staleKinds().filter((s) => s.startsWith("sleep")).length, 0);
  // overlord spoke; the next daily run queues its sleep job, which never runs
  ledger.userMsg("my timezone is Asia/Bangkok", { agent_id: "overlord" });
  ledger.push({ kind: "cron_run", agent_id: null as never, payload: { job_id: BG_DAILY_JOB_ID, run_id: "r1", outcome: "ok" } });
  await proj.sync();
  ledger.clock += 25 * 3_600_000;
  assert.equal(svc.staleKinds().filter((s) => s.startsWith("sleep")).length, 0, "25 h: not yet");
  ledger.clock += 2 * 3_600_000;
  const stale = svc.staleKinds().filter((s) => s.startsWith("sleep"));
  assert.deepEqual(stale, ["sleep has not run since 2026-12-09 10:00"]);
});
