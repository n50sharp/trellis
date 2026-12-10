// v1.1.1 D2 M7 save check (research/v1.1-memory-skills/05-v1.1.1-design.md D2, decisions 1-2) end to end on the real bus
// path: a chat agent remembers 20 saves (memory/src/evalset/save_check_fixture.jsonl: 6 new, 5 duplicates, 4 updates,
// 2 retractions, 3 contradictions) through registerMemoryBusHandlers -> MemoryService (real node.db, real projection, the
// fake in-memory ledger of memory/src/testdata/helpers.ts). Each save queues one save_check job (projection.ts); the
// background agent runs them (agent-runtime background/save_check.ts) over its own peer (memory.save_check_facts,
// memory.forget, memory.flag_conflict, memory.set_fact) with a stub model. Then the owner settles a pair in chat
// (memory.manage keep). Prints MEMEVAL m7_dup_after / m7_conflicts / m7_lost.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { makeSaveCheckJob, type SaveCheckOutcome } from "../../agent-runtime/src/background/save_check.ts";
import { JOB_RUNNERS, type JobEnv } from "../../agent-runtime/src/background/jobs.ts";
import { bgReadyJobs } from "../../memory/src/projection.ts";
import { normaliseText } from "../../memory/src/text.ts";
import { fixture } from "../../memory/src/testdata/helpers.ts";
import { BUS_EXTENSION_METHODS } from "./agents.ts";
import { MEMORY_BACKGROUND_METHODS, MemoryService, memoryExtensionHandler, registerMemoryBusHandlers } from "./memory.ts";

interface Save {
  n: number;
  group: "new" | "duplicate" | "update" | "retraction" | "contradiction";
  of?: number;
  text: string;
  model?: { action: string; subject?: string; kind?: string; why: string };
  end: "open" | "closed";
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SAVES: Save[] = fs
  .readFileSync(path.join(HERE, "../../memory/src/evalset/save_check_fixture.jsonl"), "utf8")
  .split("\n")
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l) as Save);

const code = (c: string) => (e: unknown) => (e as { code?: string }).code === c || (e as { data?: { code?: string } }).data?.code === c;

async function open(t: Parameters<typeof fixture>[0]) {
  const { ledger, dir } = await fixture(t, { vectors: false });
  const clock = { now: Date.parse("2026-12-10T08:00:00.000Z") };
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
  /** One agent's peer: the memory bus methods plus the background extensions (agents.ts registers them the same way). */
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
  const say = async (text: string) => {
    clock.now += 60_000;
    const src = ledger.userMsg(text, { agent_id: "overlord", session_id: "s1" });
    return owner<{ item_id: string }>("memory.remember", { text, session_id: "s1", source_event_ids: [src.event_id] });
  };
  return { ledger, mem, clock, owner, bg, say };
}

/** The stub model: answers the fixture's decision for the new memory; the target is the stored memory shown with the fixture's text. */
function stubModel(ids: Map<number, string>, calls: string[]) {
  return () => async ({ prompt }: { prompt: string }): Promise<string> => {
    calls.push(prompt);
    const newText = /^New memory: (.*)$/m.exec(prompt)?.[1] ?? "";
    const save = SAVES.find((s) => s.text === newText);
    if (!save?.model) return JSON.stringify({ action: "add", why: "new information" });
    const target = save.of !== undefined ? ids.get(save.of) : undefined;
    const shown = target !== undefined && prompt.includes(`[${target}] `);
    return JSON.stringify(shown ? { ...save.model, target } : { action: "add", why: "the expected memory was not shown" });
  };
}

test("D2 save check: 20 saves -> duplicates end as one item, updates supersede, 3 conflict pairs flagged with both open, nothing lost; keep settles a pair", async (t) => {
  assert.equal(SAVES.length, 20);
  assert.deepEqual(
    ["new", "duplicate", "update", "retraction", "contradiction"].map((g) => SAVES.filter((s) => s.group === g).length),
    [6, 5, 4, 2, 3],
  );
  for (const m of ["memory.save_check_facts", "memory.flag_conflict", "memory.set_fact"]) {
    assert.ok((MEMORY_BACKGROUND_METHODS as readonly string[]).includes(m), m);
    assert.ok((BUS_EXTENSION_METHODS as readonly string[]).includes(m), `${m} is registered on every agent's peer`);
  }
  assert.equal(typeof JOB_RUNNERS.save_check, "function", "save_check is a default job kind");
  const { mem, clock, owner, bg, say } = await open(t);

  // the turn: remember writes as today (no model, no check in the turn)
  const ids = new Map<number, string>();
  for (const s of SAVES) ids.set(s.n, (await say(s.text)).item_id);
  const nowIso = () => new Date(clock.now).toISOString();
  const queued = bgReadyJobs(mem.db, nowIso(), 100).filter((j) => j.kind === "save_check");
  assert.deepEqual(queued.map((j) => j.ref), SAVES.map((s) => ids.get(s.n)), "one save_check job per save, in save order");
  assert.ok(queued.every((j) => j.for_agent === "overlord"));

  // the background agent runs the jobs (the chat agent cannot call the check's methods)
  await assert.rejects(owner("memory.save_check_facts", { item_id: ids.get(1)! }), code("E_FORBIDDEN"));
  const prompts: string[] = [];
  const outcomes = new Map<string, SaveCheckOutcome>();
  const job = makeSaveCheckJob({ ask: stubModel(ids, prompts), onOutcome: (o, j) => void outcomes.set(j.ref, o) });
  const env = { bus: { request: (m: string, p: unknown) => bg(m, p as Record<string, unknown>) } } as unknown as JobEnv;
  const changes: string[] = [];
  const run = async (s: Save) => {
    clock.now += 1_000;
    const j = queued.find((q) => q.ref === ids.get(s.n))!;
    const r = await job(env, { job: { job_id: j.job_id, kind: j.kind, for_agent: j.for_agent!, ref: j.ref, attempt: 1 }, signal: new AbortController().signal, usage: async () => undefined, touch: () => undefined });
    assert.equal(r.status, "done", `save ${s.n}: ${r.error ?? ""}`);
    changes.push(...r.changes);
  };
  const item = (n: number) => mem.db.stmt("SELECT item_id, text, valid_to, close_reason FROM memory_items WHERE item_id = ?").get(ids.get(n)!) as { valid_to: string | null; close_reason: string | null; text: string };
  const isOpen = (n: number) => {
    const v = item(n).valid_to;
    return v === null || v > nowIso();
  };

  for (const s of SAVES.slice(0, 11)) await run(s);
  // duplicates end as one item, with 0 model calls
  for (const s of SAVES.filter((x) => x.group === "duplicate")) {
    assert.equal(isOpen(s.n), false, `duplicate ${s.n} closed`);
    assert.equal(isOpen(s.of!), true, `its original ${s.of} kept`);
    assert.equal(item(s.n).close_reason, `same as item:${ids.get(s.of!)} (save check)`);
    assert.equal(outcomes.get(ids.get(s.n)!)!.model_calls, 0, `0 model calls for exact duplicate ${s.n}`);
  }
  for (const s of SAVES.slice(11)) await run(s);

  // updates supersede, retractions close the old one, the new ones stay
  for (const s of SAVES.filter((x) => x.group === "update")) {
    assert.match(item(s.of!).close_reason ?? "", new RegExp(`^superseded by item:${ids.get(s.n)} \\(save check\\)`), `update ${s.n} supersedes ${s.of}`);
  }
  for (const s of SAVES.filter((x) => x.group === "retraction")) {
    assert.match(item(s.of!).close_reason ?? "", new RegExp(`^taken back by item:${ids.get(s.n)} \\(save check\\)`), `retraction ${s.n}`);
  }
  // D1's fields: the timezone values are one fact over time (the model named it once; the next update inherits it)
  const hist = await owner<{ facts: Array<{ item_id: string; valid_to: string | null }> }>("memory.manage", { action: "history", subject: "owner", kind: "timezone", session_id: "s1" });
  assert.deepEqual(hist.facts.map((f) => [f.item_id, f.valid_to === null]), [
    [ids.get(12), false],
    [ids.get(15), true],
  ]);

  // contradictions: 3 flagged pairs, both items open, listed for the owner
  const listed = await owner<{ text: string; conflicts: Array<{ a: string; b: string; why: string }> }>("memory.manage", { action: "conflicts", session_id: "s1" });
  const pairs = SAVES.filter((s) => s.group === "contradiction").map((s) => [`item:${ids.get(s.of!)}`, `item:${ids.get(s.n)}`].sort().join(" "));
  assert.deepEqual(listed.conflicts.map((c) => [c.a, c.b].sort().join(" ")).sort(), [...pairs].sort());
  for (const s of SAVES.filter((x) => x.group === "contradiction")) assert.ok(isOpen(s.n) && isOpen(s.of!), `both sides of ${s.n} stay open`);
  assert.match(listed.text, /disagree \(vegetarian vs eats steak\)/);
  assert.match(listed.text, /To settle one, say which to keep, for example: keep item:/);
  // the page shows conflict_with per item (read-only)
  const rows = await mem.readView().items({ agent: "overlord" });
  assert.deepEqual(rows.find((r) => r.ref === `item:${ids.get(18)}`)?.conflict_with, [`item:${ids.get(4)}`]);
  assert.equal(rows.find((r) => r.ref === `item:${ids.get(15)}`)?.conflict_with, undefined);

  // every decision is a change line; nothing lost
  assert.equal(changes.length, 20);
  const openSaves = SAVES.filter((s) => isOpen(s.n));
  const openNorm = openSaves.map((s) => normaliseText(item(s.n).text));
  const dupAfter = openNorm.length - new Set(openNorm).size;
  const lost = SAVES.filter((s) => s.end === "open" && !isOpen(s.n)).length;
  const wrongClosed = SAVES.filter((s) => s.end === "closed" && isOpen(s.n)).map((s) => s.n);
  assert.equal(dupAfter, 0);
  assert.equal(lost, 0);
  assert.deepEqual(wrongClosed, []);
  assert.equal(mem.db.stmt("SELECT COUNT(*) AS n FROM memory_items WHERE agent_id = 'overlord'").get()!.n, 20, "no item deleted (closed ones stay in the table)");
  const exactCalls = SAVES.filter((s) => s.group === "duplicate").reduce((n, s) => n + outcomes.get(ids.get(s.n)!)!.model_calls, 0);
  console.log(`MEMEVAL m7_dup_after=${dupAfter} m7_conflicts=${listed.conflicts.length} m7_lost=${lost} m7_dup_model_calls=${exactCalls} m7_model_calls=${prompts.length}`);

  // the owner settles one pair in chat: keep the steak item; the vegetarian one is closed, never deleted
  const kept = await owner<{ text: string; closed: string[] }>("memory.manage", { action: "keep", ref: `item:${ids.get(18)}`, session_id: "s1" });
  assert.deepEqual(kept.closed, [`item:${ids.get(4)}`]);
  assert.match(kept.text, /^Kept item:\S+\. No longer used: item:\S+\./);
  assert.equal(isOpen(4), false);
  assert.equal(item(4).close_reason, `the owner kept item:${ids.get(18)} instead`);
  const after = await owner<{ conflicts: unknown[] }>("memory.manage", { action: "conflicts", session_id: "s1" });
  assert.equal(after.conflicts.length, 2, "that pair is settled; the other two stay flagged");
  const again = await owner<{ text: string }>("memory.manage", { action: "keep", ref: `item:${ids.get(18)}`, session_id: "s1" });
  assert.match(again.text, /has no open conflict; nothing changed/);
  await assert.rejects(owner("memory.manage", { action: "keep", ref: `item:${ids.get(4)}`, session_id: "s1" }), code("E_CONFLICT"));
  await assert.rejects(owner("memory.manage", { action: "keep", ref: "skill:deploy", session_id: "s1" }), code("E_BAD_REQUEST"));
});

test("D2 save check: a junk model answer changes nothing (both items open, no conflict) and the job says so", async (t) => {
  const { mem, owner, say, bg } = await open(t);
  const a = (await say("The owner is vegetarian.")).item_id;
  const b = (await say("The owner eats steak every week.")).item_id;
  const job = makeSaveCheckJob({ ask: () => async () => "I think these disagree, maybe?" });
  const env = { bus: { request: (m: string, p: unknown) => bg(m, p as Record<string, unknown>) } } as unknown as JobEnv;
  const r = await job(env, { job: { job_id: `save_check:${b}`, kind: "save_check", for_agent: "overlord", ref: b, attempt: 1 }, signal: new AbortController().signal, usage: async () => undefined, touch: () => undefined });
  assert.equal(r.status, "done");
  assert.match(r.changes[0]!, /no usable answer/);
  assert.match(r.error ?? "", /no usable answer, nothing changed/);
  const stillOpen = mem.db.stmt("SELECT COUNT(*) AS n FROM memory_items WHERE valid_to IS NULL AND item_id IN (?, ?)").get(a, b)!.n;
  assert.equal(stillOpen, 2);
  assert.equal((await owner<{ conflicts: unknown[] }>("memory.manage", { action: "conflicts", session_id: "s1" })).conflicts.length, 0);
});

test("D2 bus: flag_conflict and set_fact are background-only; a pair is flagged once; set_fact leaves another open value alone", async (t) => {
  const { owner, say, bg, ledger } = await open(t);
  const a = (await say("The owner is vegetarian.")).item_id;
  const b = (await say("The owner eats steak every week.")).item_id;
  await assert.rejects(owner("memory.flag_conflict", { a, b, why: "x" }), code("E_FORBIDDEN"));
  await assert.rejects(owner("memory.set_fact", { item_id: a, subject: "owner", kind: "diet" }), code("E_FORBIDDEN"));
  assert.deepEqual(await bg("memory.flag_conflict", { agent: "overlord", a, b, why: "vegetarian vs steak" }).then((r) => r.flagged), true);
  assert.deepEqual(await bg("memory.flag_conflict", { agent: "overlord", a: b, b: a, why: "again" }).then((r) => r.flagged), false);
  const ev = ledger.events.filter((e) => e.kind === "memory_conflict");
  assert.equal(ev.length, 1, "one ledger event per pair");
  assert.equal(ev[0]!.agent_id, "overlord");
  assert.deepEqual(ev[0]!.payload, { a, b, why: "vegetarian vs steak", by: "background" });
  await assert.rejects(bg("memory.flag_conflict", { agent: "overlord", a, b: "no-such-item", why: "x" }), code("E_NOT_FOUND"));

  assert.equal((await bg("memory.set_fact", { agent: "overlord", item_id: a, subject: "owner", kind: "diet" })).set, true);
  assert.equal((await bg("memory.set_fact", { agent: "overlord", item_id: b, subject: "owner", kind: "diet" })).set, false, "one open value per fact (D1)");
  const w = ledger.events.filter((e) => e.kind === "memory_write" && (e.payload as { op?: string }).op === "update");
  assert.deepEqual(w.map((e) => e.payload), [{ item_id: a, op: "update", subject: "owner", kind: "diet", by: "background" }]);
});
