// v1.1.1 D3 M9 nightly sleep pass (research/v1.1-memory-skills/05-v1.1.1-design.md D3, decision 4): the background agent's
// side against a fake aux-node bus at the process edge and a stub model. Background / silent / fleet / secret turns are never
// sent; chunks of 30 turns, one proposal call each; proposals are validated (from must be a message of the chunk); every
// change line quotes its source words; bg.stop mid-pass takes back the save whose check did not finish; the job kind and the
// undo route are registered (JOB_RUNNERS, runOwnerChangeJob). The end-to-end run on the real bus is aux-node memory_m9.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { JOB_RUNNERS, runOwnerChangeJob, type JobCtx, type JobEnv } from "./background/jobs.ts";
import { DECISION_SYSTEM } from "./background/save_check.ts";
import { undoPath } from "./background/jobs/failure_notes.ts";
import {
  changeWithFrom,
  makeSleepJob,
  parseProposals,
  runSleepJob,
  skipReason,
  SLEEP_CHUNK,
  SLEEP_SYSTEM,
  SLEEP_UNDO_RE,
  type SleepCount,
  type SleepTurn,
  type SleepUndoRecord,
} from "./background/jobs/sleep.ts";

const id = (n: number) => `0193a000-0000-7000-8000-${String(n).padStart(12, "0")}`;

function turn(n: number, text: string, extra: Partial<SleepTurn> = {}): SleepTurn {
  return { event_id: id(n), session_id: "s1", ts: `2026-12-09T${String(4 + Math.floor(n / 4)).padStart(2, "0")}:00:00.000Z`, text, reply: "Done.", sensitivity: "internal", ...extra };
}

function home(t: { after: (fn: () => void) => void }): string {
  const d = mkdtempSync(join(tmpdir(), "sleep-job-"));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

type Call = { method: string; params: Record<string, unknown> };

function fakeBus(turns: SleepTurn[], over: Record<string, (p: Record<string, unknown>) => unknown> = {}) {
  const calls: Call[] = [];
  let n = 0;
  const bus = {
    request: async <R>(method: string, params: unknown): Promise<R> => {
      const p = (params ?? {}) as Record<string, unknown>;
      calls.push({ method, params: p });
      if (over[method]) return over[method]!(p) as R;
      if (method === "memory.sleep_input") return { turns, stale: [] } as R;
      if (method === "memory.remember") return { item_id: `new${++n}`, event_id: `ev${n}` } as R;
      if (method === "memory.save_check_facts") return { item: { item_id: p.item_id, text: "x", open: true }, similar: [] } as R;
      return { ok: true } as R;
    },
  };
  return { bus, calls };
}

function ctxFor(jobId: string, agent: string | undefined, ac = new AbortController()): JobCtx {
  return { job: { job_id: jobId, kind: "sleep", ...(agent ? { for_agent: agent } : {}), ref: "r1", attempt: 1 }, signal: ac.signal, usage: async () => undefined, touch: () => undefined };
}

test("D3 registration: sleep is a default job kind; undo sleep:<job> goes to the sleep undo", async (t) => {
  assert.equal(JOB_RUNNERS.sleep, runSleepJob);
  assert.equal(SLEEP_UNDO_RE.exec("undo sleep:r1:overlord")?.[1], "sleep:r1:overlord");
  const { bus } = fakeBus([]);
  const env = { bus, home: home(t) } as unknown as JobEnv;
  const r = await runOwnerChangeJob(env, { ...ctxFor("own1", "overlord"), job: { job_id: "own1", kind: "owner_change", for_agent: "overlord", ref: "undo sleep:r1:overlord", attempt: 1 } });
  assert.equal(r.status, "done");
  assert.match(r.changes[0]!, /^background change sleep:r1:overlord: nothing to put back/);
});

test("D3 K5: background, silent scheduled, another agent's and secret turns are never read", () => {
  assert.equal(skipReason(turn(1, "my timezone is Asia/Bangkok")), null);
  assert.match(skipReason(turn(2, "daily check", { reply: "[SILENT]" }))!, /silent/);
  assert.match(skipReason(turn(3, "daily check", { reply: "" }))!, /silent/);
  assert.match(skipReason(turn(4, "from coder", { trigger: "fleet" }))!, /not the owner/);
  assert.match(skipReason(turn(5, "my key is ...", { sensitivity: "secret" }))!, /secret/);
  assert.equal(skipReason(turn(6, "the reply mentions [SILENT] inside a sentence", { reply: "I will not print [SILENT] here." })), null);
});

test("D3 proposals are validated: fenced JSON, from must be a message of the chunk, lessons marked, fact keys kept", () => {
  const ids = new Set([id(1), id(2)]);
  const raw = "```json\n" + JSON.stringify({
    items: [
      { text: "The owner's timezone is Asia/Bangkok.", type: "fact", from: id(1), subject: "Owner", kind: "timezone" },
      { text: "Always run the tests on Ryzen.", type: "lesson", from: id(2) },
      { text: "Invented.", type: "fact", from: id(99) },
      { text: "The owner's timezone is Asia/Bangkok.", type: "fact", from: id(1) },
      { text: 5, from: id(1) },
      { text: "bad type", type: "joke", from: id(1) },
    ],
  }) + "\n```";
  assert.deepEqual(parseProposals(raw, ids), [
    { text: "The owner's timezone is Asia/Bangkok.", type: "fact", from: id(1), subject: "owner", kind: "timezone" },
    { text: "Lesson: Always run the tests on Ryzen.", type: "lesson", from: id(2) },
  ]);
  assert.deepEqual(parseProposals("[]", ids), []);
  assert.equal(parseProposals("sure, here are some facts", ids), null);
  assert.equal(parseProposals('{"facts": []}', ids), null);
});

test("D3 change line: what happened, then from <event id> and the owner's exact words, at most 200 characters", () => {
  const long = "Please remember that the staging database lives on effibit02 and that the backups run every night at two, " + "x".repeat(300);
  const l = changeWithFrom('saved fact "The staging database lives on effibit02."', turn(7, long));
  assert.ok(l.length <= 200, String(l.length));
  const m = new RegExp(`from ${id(7)} "(.*)"$`).exec(l);
  assert.ok(m, l);
  assert.ok(long.startsWith(m![1]!), "the quote is the start of the owner's exact words");
  assert.ok(m![1]!.length >= 60);
});

test("D3 a day of 40 turns: 37 read in chunks of 30 and 7 (one call each); skipped turns never reach a prompt", async (t) => {
  const turns: SleepTurn[] = [];
  for (let i = 1; i <= 40; i++) turns.push(turn(i, `owner message number ${i} about the project`));
  turns[4] = turn(5, "SILENT CRON TEXT", { reply: "[SILENT]" });
  turns[10] = turn(11, "FLEET TEXT", { trigger: "fleet" });
  turns[20] = turn(21, "SECRET TEXT", { sensitivity: "secret" });
  const { bus, calls } = fakeBus(turns);
  const prompts: string[] = [];
  let count: SleepCount | undefined;
  const job = makeSleepJob({
    ask: () => async ({ system, prompt }) => {
      assert.equal(system, SLEEP_SYSTEM, "no save-check call: nothing similar is stored");
      prompts.push(prompt);
      const first = /^\[(\S+)\] /m.exec(prompt)![1]!;
      return JSON.stringify({ items: [{ text: `A fact from ${first}.`, type: "fact", from: first }] });
    },
    onCount: (c) => void (count = c),
  });
  const env = { bus, home: home(t) } as unknown as JobEnv;
  const r = await job(env, ctxFor("sleep:r1:overlord", "overlord"));
  assert.equal(r.status, "done", r.error);
  assert.equal(prompts.length, 2);
  assert.equal(SLEEP_CHUNK, 30);
  assert.equal((prompts[0]!.match(/^\[/gm) ?? []).length, 30);
  assert.equal((prompts[1]!.match(/^\[/gm) ?? []).length, 7);
  for (const p of prompts) for (const bad of ["SILENT CRON TEXT", "FLEET TEXT", "SECRET TEXT"]) assert.ok(!p.includes(bad), bad);
  assert.deepEqual(count!.skipped.map((s) => s.event_id), [id(5), id(11), id(21)]);
  assert.equal(count!.read.length, 37);
  // two saves, each remembered with its source message; one change line each, quoting it
  const rem = calls.filter((c) => c.method === "memory.remember");
  assert.deepEqual(rem.map((c) => c.params.source_event_ids), [[id(1)], [id(34)]]);
  assert.ok(rem.every((c) => c.params.agent === "overlord" && c.params.session_id === "background-sleep"));
  assert.match(r.changes[0]!, /^went over 37 of 40 messages for overlord: 2 saved, 0 merged, .*to undo, say "undo background change sleep:r1:overlord"/);
  assert.match(r.changes[1]!, new RegExp(`^saved fact "A fact from ${id(1)}\\." from ${id(1)} "owner message number 1 about the project"$`));
  const rec = JSON.parse(readFileSync(undoPath(env, "sleep:r1:overlord"), "utf8")) as SleepUndoRecord;
  assert.deepEqual(rec.ops.map((o) => [o.t, o.item_id]), [["item_added", "new1"], ["item_added", "new2"]]);
  // the background agent never gets a pass
  assert.equal((await job(env, ctxFor("sleep:r1:background", "background"))).status, "skipped");
});

test("D3 decision 4: a save-check retraction is flagged for the owner, never a close", async (t) => {
  const turns = [turn(1, "I no longer drink coffee")];
  const { bus, calls } = fakeBus(turns, {
    "memory.save_check_facts": (p) => ({ item: { item_id: p.item_id, text: "The owner no longer drinks coffee.", open: true }, similar: [{ item_id: "old1", text: "The owner drinks coffee every morning.", open: true, score: 1 }] }),
  });
  const job = makeSleepJob({
    ask: () => async ({ system }) =>
      system === SLEEP_SYSTEM ? JSON.stringify({ items: [{ text: "The owner no longer drinks coffee.", from: id(1) }] }) : JSON.stringify({ action: "delete", target: "old1", why: "taken back" }),
  });
  const r = await job({ bus, home: home(t) } as unknown as JobEnv, ctxFor("sleep:r2:overlord", "overlord"));
  assert.equal(r.status, "done");
  assert.equal(calls.filter((c) => c.method === "memory.forget").length, 0, "nothing closed");
  assert.deepEqual(calls.find((c) => c.method === "memory.flag_conflict")?.params, { agent: "overlord", a: "old1", b: "new1", why: "the owner may have taken this back" });
  assert.match(r.changes[1]!, /^flagged for the owner: ".*" may take back item:old1; both kept from /);
});

test("D3 bg.stop mid-pass: the save whose check was cut is taken back; no half change; the undo record lists only finished saves", async (t) => {
  const turns = [turn(1, "my timezone is Asia/Bangkok"), turn(2, "the build server is ryzen"), turn(3, "I prefer short answers")];
  const ac = new AbortController();
  let checks = 0;
  const { bus, calls } = fakeBus(turns, {
    "memory.save_check_facts": (p) => ({ item: { item_id: p.item_id, text: "the build server is ryzen", open: true }, similar: [{ item_id: "o1", text: "the build server was effibit01 ryzen", open: true, score: 1 }] }),
  });
  const job = makeSleepJob({
    ask: () => async ({ system, signal }) => {
      if (system === SLEEP_SYSTEM) return JSON.stringify({ items: turns.map((x) => ({ text: x.text, from: x.event_id })) });
      assert.equal(system, DECISION_SYSTEM);
      if (++checks === 2) {
        ac.abort(); // bg.stop arrives while the second save's check waits for the model
        assert.ok(signal.aborted);
        throw Object.assign(new Error("aborted"), { name: "AbortError" });
      }
      return JSON.stringify({ action: "add", why: "new" });
    },
  });
  const env = { bus, home: home(t) } as unknown as JobEnv;
  const r = await job(env, ctxFor("sleep:r3:overlord", "overlord", ac));
  assert.equal(r.status, "failed");
  assert.equal(r.error, "stopped");
  assert.equal(calls.filter((c) => c.method === "memory.remember").length, 2, "the third save never started");
  assert.deepEqual(calls.filter((c) => c.method === "memory.forget").map((c) => c.params.item_id), ["new2"], "the cut save is taken back");
  const rec = JSON.parse(readFileSync(undoPath(env, "sleep:r3:overlord"), "utf8")) as SleepUndoRecord;
  assert.deepEqual(rec.ops, [{ t: "item_added", agent: "overlord", item_id: "new1" }]);
  assert.equal(r.changes.length, 2, "summary + the one finished save");
});
