// v1.1.1 D1 (research/v1.1-memory-skills/05-v1.1.1-design.md D1, M8 facts with time) on the real bus path: the handlers
// registerMemoryBusHandlers puts on an agent's peer -> MemoryService (real node.db, real projection, the fake in-memory ledger of
// memory/src/testdata/helpers.ts). memory.remember {subject, kind} closes the open value; memory.recall {as_of} answers "what
// was true on <date>"; memory.manage {action: history} lists a fact's values over time; an edit stays a value of the same fact.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";

import { fixture } from "../../memory/src/testdata/helpers.ts";
import { MemoryService, registerMemoryBusHandlers } from "./memory.ts";

async function open(t: Parameters<typeof fixture>[0]) {
  const { ledger, dir } = await fixture(t, { vectors: false });
  const clock = { now: Date.parse("2026-12-02T10:00:00.000Z") };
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
  const handlers = new Map<string, (p: unknown) => unknown>();
  registerMemoryBusHandlers({ handle: (m: string, fn: (p: unknown) => unknown) => void handlers.set(m, fn) } as never, "overlord", mem);
  const bus = async (method: string, params: Record<string, unknown>) => {
    const h = handlers.get(method);
    if (!h) throw new Error(`${method}: not served`);
    return (await h(params)) as Record<string, unknown>;
  };
  const say = async (text: string, extra: Record<string, unknown> = {}) => {
    const src = ledger.userMsg(text, { agent_id: "overlord", session_id: "s1" });
    return bus("memory.remember", { text, session_id: "s1", source_event_ids: [src.event_id], ...extra });
  };
  return { ledger, mem, clock, bus, say };
}

const refs = (r: Record<string, unknown>) => (r.hits as Array<{ ref: string }>).map((h) => h.ref);
const code = (c: string) => (e: unknown) => (e as { code?: string; data?: { code?: string } }).code === c || (e as { data?: { code?: string } }).data?.code === c;

test("D1 bus: owner timezone said 2 Dec then 9 Dec: recall now = 9 Dec's, as_of 5 Dec = 2 Dec's, history lists both", async (t) => {
  const { clock, bus, say } = await open(t);
  const r1 = await say("The owner timezone is Europe/Paris (UTC+1).", { subject: "owner", kind: "timezone" });
  clock.now = Date.parse("2026-12-09T10:00:00.000Z");
  const r2 = await say("The owner timezone is Asia/Bangkok (UTC+7) now.", { subject: "owner", kind: "timezone" });
  assert.equal(r2.closed, r1.item_id, "the bus answer names the closed value");

  clock.now = Date.parse("2026-12-10T08:00:00.000Z");
  assert.deepEqual(refs(await bus("memory.recall", { query: "owner timezone", session_id: "s1" })), [r2.item_id]);
  const dec5 = await bus("memory.recall", { query: "owner timezone", session_id: "s1", as_of: "2026-12-05" });
  assert.deepEqual(refs(dec5), [r1.item_id]);
  assert.equal((dec5.hits as Array<{ valid_to?: string }>)[0]!.valid_to, "2026-12-09T10:00:00.000Z", "the old value carries when it stopped");
  await assert.rejects(bus("memory.recall", { query: "owner timezone", session_id: "s1", as_of: "5 Dec" }), code("E_BAD_REQUEST"));

  const h = await bus("memory.manage", { action: "history", subject: "Owner", kind: "timezone", session_id: "s1" });
  const facts = h.facts as Array<{ ref: string; item_id: string; valid_from: string; valid_to: string | null; text: string }>;
  assert.deepEqual(facts.map((f) => [f.item_id, f.valid_from, f.valid_to]), [
    [r1.item_id, "2026-12-02T10:00:00.000Z", "2026-12-09T10:00:00.000Z"],
    [r2.item_id, "2026-12-09T10:00:00.000Z", null],
  ]);
  assert.match(String(h.text), /owner timezone, 2026-12-02 to 2026-12-09: The owner timezone is Europe\/Paris/);
  assert.match(String(h.text), /owner timezone, 2026-12-09 to now: The owner timezone is Asia\/Bangkok/);
  // kind left out: every kind of the subject
  const all = await bus("memory.manage", { action: "history", subject: "owner", session_id: "s1" });
  assert.equal((all.facts as unknown[]).length, 2);
  const none = await bus("memory.manage", { action: "history", subject: "owner", kind: "language", session_id: "s1" });
  assert.match(String(none.text), /^Nothing remembered about owner language over time\./);
  await assert.rejects(bus("memory.manage", { action: "history", session_id: "s1" }), code("E_BAD_REQUEST"));
});

test("D1 bus: an edit of the current value stays a value of the same fact; subject without kind is refused", async (t) => {
  const { clock, bus, say } = await open(t);
  await assert.rejects(say("Owner timezone is UTC.", { subject: "owner" }), code("E_BAD_REQUEST"));
  const r1 = await say("The owner timezone is Europe/Paris.", { subject: "owner", kind: "timezone" });
  clock.now = Date.parse("2026-12-03T10:00:00.000Z");
  const e = await bus("memory.manage", { action: "edit", ref: `item:${String(r1.item_id)}`, text: "The owner timezone is Europe/Berlin.", session_id: "s1" });
  assert.equal(e.closed, r1.item_id);
  const h = await bus("memory.manage", { action: "history", subject: "owner", kind: "timezone", session_id: "s1" });
  const facts = h.facts as Array<{ item_id: string; valid_to: string | null }>;
  assert.deepEqual(facts.map((f) => [f.item_id, f.valid_to]), [
    [r1.item_id, "2026-12-03T10:00:00.000Z"],
    [e.item_id, null],
  ]);
});
