// D1 (v1.1.1 M8, research/v1.1-memory-skills/05-v1.1.1-design.md D1): facts with time. remember with subject + kind closes the
// open value of the same (agent, subject, kind); recall as_of answers "what was true on <date>"; memory_facts is rebuilt from
// the ledger. Prints MEMEVAL m8_asof_ok=<n>/<n> over the 6 M8 cases (3 "true on <date>", 3 knowledge update).
// The M8 cases live here, not in evalset/cases-m8.json: eval.ts loadEvalCases reads every evalset/cases-*.json and
// eval.test.ts pins that set at exactly 50 cases (the same reason recall_query.test.ts keeps its M3_EXTRA inline).

import { test } from "node:test";
import assert from "node:assert/strict";
import { CoreError } from "@trellis/aux-sdk";
import type { NodeDb } from "./db.ts";
import { Projector } from "./projection.ts";
import { recall } from "./recall.ts";
import { remember } from "./remember.ts";
import { fixture, type FakeLedger } from "./testdata/helpers.ts";

const isCode = (code: string) => (e: unknown) => e instanceof CoreError && e.code === code;
const at = (iso: string) => Date.parse(iso);

interface FactRow { item_id: string; agent_id: string | null; subject: string; kind: string; valid_from: string; valid_to: string | null }

function facts(db: NodeDb): FactRow[] {
  return db.db.prepare("SELECT item_id, agent_id, subject, kind, valid_from, valid_to FROM memory_facts ORDER BY valid_from, item_id").all() as unknown as FactRow[];
}

/** remember with a movable clock (the day the owner said it). */
function rememberAt(db: NodeDb, ledger: FakeLedger, clock: { now: number }) {
  return (text: string, extra: { agent_id?: string; subject?: string; kind?: string; valid_from?: string } = {}) => {
    const src = ledger.userMsg(text);
    return remember(
      db,
      { text, agent_id: extra.agent_id ?? "a1", session_id: "s1", source_event_ids: [src.event_id], ...extra },
      { append: ledger.append, now: () => clock.now },
    );
  };
}

test("D1 proof: owner timezone saved 2 Dec then 9 Dec: now gives 9 Dec's, as_of 5 Dec gives 2 Dec's, old row closed, rebuild equal", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  const clock = { now: at("2026-12-02T10:00:00.000Z") };
  const say = rememberAt(db, ledger, clock);
  const r1 = await say("The owner timezone is Europe/Paris (UTC+1).", { subject: "owner", kind: "timezone" });
  assert.equal(r1.closed, undefined, "the first value closes nothing");
  clock.now = at("2026-12-09T10:00:00.000Z");
  // the key is normalised: case, outer spaces
  const r2 = await say("The owner timezone is now Asia/Bangkok (UTC+7).", { subject: " Owner ", kind: "TimeZone" });
  assert.equal(r2.closed, r1.item_id, "the new value closes the open one");

  // ledger: add (with subject + kind) then one close of the old value, valid_to = the new value's valid_from
  const [add, close] = ledger.events.slice(-2).map((e) => e.payload as Record<string, unknown>);
  assert.equal(add!.op, "add");
  assert.equal(add!.subject, "owner");
  assert.equal(add!.kind, "timezone");
  assert.equal(add!.supersedes, r1.item_id);
  assert.equal(close!.op, "close");
  assert.equal(close!.item_id, r1.item_id);
  assert.equal(close!.valid_to, "2026-12-09T10:00:00.000Z");

  const old = db.db.prepare("SELECT valid_to, close_reason FROM memory_items WHERE item_id = ?").get(r1.item_id) as { valid_to: string | null; close_reason: string };
  assert.equal(old.valid_to, "2026-12-09T10:00:00.000Z", "the old row has valid_to (history kept, not deleted)");
  assert.match(old.close_reason, /superseded by/);

  const now = at("2026-12-10T08:00:00.000Z");
  const cur = await recall(db, { text: "owner timezone", agent_id: "a1", now });
  assert.deepEqual(cur.map((h) => h.ref), [r2.item_id], "recall now gives only the 9 Dec value");
  const dec5 = await recall(db, { text: "owner timezone", agent_id: "a1", now, as_of: "2026-12-05" });
  assert.deepEqual(dec5.map((h) => h.ref), [r1.item_id], "as_of 5 Dec gives the 2 Dec value");
  assert.equal(dec5[0]!.valid_to, "2026-12-09T10:00:00.000Z");
  const dec9 = await recall(db, { text: "owner timezone", agent_id: "a1", now, as_of: "2026-12-09" });
  assert.deepEqual(dec9.map((h) => h.ref), [r2.item_id], "on 9 Dec (end of the day) the new value holds");
  const dec1 = await recall(db, { text: "owner timezone", agent_id: "a1", now, as_of: "2026-12-01" });
  assert.deepEqual(dec1, [], "before the first value nothing was true");
  const exact = await recall(db, { text: "owner timezone", agent_id: "a1", now, as_of: "2026-12-09T09:59:59.000Z" });
  assert.deepEqual(exact.map((h) => h.ref), [r1.item_id], "an ISO time works too");
  await assert.rejects(recall(db, { text: "owner timezone", agent_id: "a1", now, as_of: "last week" }), isCode("E_BAD_REQUEST"));

  const before = facts(db);
  assert.deepEqual(
    before.map((f) => [f.item_id, f.agent_id, f.subject, f.kind, f.valid_from, f.valid_to]),
    [
      [r1.item_id, "a1", "owner", "timezone", "2026-12-02T10:00:00.000Z", "2026-12-09T10:00:00.000Z"],
      [r2.item_id, "a1", "owner", "timezone", "2026-12-09T10:00:00.000Z", null],
    ],
    "history: both values, the old one closed",
  );
  await new Projector({ db, read: ledger.read }).rebuild();
  assert.deepEqual(facts(db), before, "a projection rebuild gives the same memory_facts rows");
  const again = await recall(db, { text: "owner timezone", agent_id: "a1", now, as_of: "2026-12-05" });
  assert.deepEqual(again.map((h) => h.ref), [r1.item_id]);
});

test("D1: facts are per agent and per subject + kind; plain items never close each other", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  const clock = { now: at("2026-12-02T10:00:00.000Z") };
  const say = rememberAt(db, ledger, clock);
  const a1 = await say("Owner timezone is Europe/Paris.", { subject: "owner", kind: "timezone" });
  const a2 = await say("Owner timezone is America/New_York.", { agent_id: "a2", subject: "owner", kind: "timezone" });
  const lang = await say("Owner language is French.", { subject: "owner", kind: "language" });
  const plain1 = await say("Owner likes short answers.");
  clock.now = at("2026-12-03T10:00:00.000Z");
  const plain2 = await say("Owner likes short answers with links.");
  assert.equal(plain2.closed, undefined, "no subject + kind: nothing is closed automatically");
  const a1b = await say("Owner timezone is Europe/Lisbon.", { subject: "owner", kind: "timezone" });
  assert.equal(a1b.closed, a1.item_id, "only a1's open timezone closes");
  const open = db.db.prepare("SELECT item_id FROM memory_items WHERE valid_to IS NULL ORDER BY item_id").all().map((r) => (r as { item_id: string }).item_id);
  assert.deepEqual(open.sort(), [a2.item_id, lang.item_id, plain1.item_id, plain2.item_id, a1b.item_id].sort());
});

test("D1: a value that started before the open one is history (ends where it starts) and closes nothing", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  const clock = { now: at("2026-12-09T10:00:00.000Z") };
  const say = rememberAt(db, ledger, clock);
  const cur = await say("Owner timezone is Asia/Bangkok.", { subject: "owner", kind: "timezone" });
  const past = await say("Owner timezone was Europe/Paris.", { subject: "owner", kind: "timezone", valid_from: "2026-11-01T00:00:00.000Z" });
  assert.equal(past.closed, undefined);
  const rows = facts(db);
  assert.deepEqual(rows.map((f) => [f.item_id, f.valid_to]), [[past.item_id, "2026-12-09T10:00:00.000Z"], [cur.item_id, null]]);
  const nov = await recall(db, { text: "owner timezone", agent_id: "a1", now: clock.now, as_of: "2026-11-15" });
  assert.deepEqual(nov.map((h) => h.ref), [past.item_id]);
});

test("D1: subject and kind go together and are short lowercase words; nothing is appended for a bad one", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  const deps = { append: ledger.append };
  const base = { text: "Owner timezone is UTC.", agent_id: "a1", source_event_ids: ["e1"] };
  await assert.rejects(remember(db, { ...base, subject: "owner" }, deps), isCode("E_BAD_REQUEST"));
  await assert.rejects(remember(db, { ...base, kind: "timezone" }, deps), isCode("E_BAD_REQUEST"));
  await assert.rejects(remember(db, { ...base, subject: "owner!", kind: "timezone" }, deps), isCode("E_BAD_REQUEST"));
  await assert.rejects(remember(db, { ...base, subject: "x".repeat(65), kind: "timezone" }, deps), isCode("E_BAD_REQUEST"));
  assert.equal(ledger.events.length, 0);
});

test("D1: memory_facts is created on open of a node.db made before it (no schema_version bump)", async (t) => {
  const fx = await fixture(t, { vectors: false });
  const v = fx.db.schemaVersion();
  fx.db.db.exec("DROP TABLE memory_facts");
  await fx.db.close();
  const db2 = fx.open(false);
  assert.equal(db2.schemaVersion(), v, "schema_version unchanged");
  assert.ok(db2.db.prepare("SELECT name FROM sqlite_master WHERE name = 'memory_facts'").get(), "memory_facts exists again");
});

// ---- MEMEVAL m8: 3 "true on <date>" + 3 knowledge update ----------------------------------------------------------

interface M8Case { id: string; ability: "true_on_date" | "knowledge_update"; ask: string; as_of?: string; expect: string; absent: string }

/** The M8 evalset: facts said on two days each; the ask is what the agent's recall_query rules send (as_of from the words). */
const M8_FACTS: Array<{ ref: string; day: string; subject: string; kind: string; text: string }> = [
  { ref: "tz-old", day: "2026-12-02", subject: "owner", kind: "timezone", text: "The owner timezone is Europe/Paris (UTC+1)." },
  { ref: "tz-new", day: "2026-12-09", subject: "owner", kind: "timezone", text: "The owner timezone is Asia/Bangkok (UTC+7) now." },
  { ref: "db-old", day: "2026-11-01", subject: "staging database", kind: "host", text: "The staging database host is db-old.internal port 5432." },
  { ref: "db-new", day: "2026-11-20", subject: "staging database", kind: "host", text: "The staging database host moved to db-new.internal port 6432." },
  { ref: "su-old", day: "2026-11-03", subject: "team", kind: "standup time", text: "The team standup is at 09:30 every weekday." },
  { ref: "su-new", day: "2026-11-25", subject: "team", kind: "standup time", text: "The team standup moved to 10:15 every weekday." },
];

const M8_CASES: M8Case[] = [
  { id: "m8-on-01", ability: "true_on_date", ask: "What was the owner timezone on 5 Dec?", as_of: "2026-12-05", expect: "tz-old", absent: "tz-new" },
  { id: "m8-on-02", ability: "true_on_date", ask: "Which staging database host did we use back on 10 Nov?", as_of: "2026-11-10", expect: "db-old", absent: "db-new" },
  { id: "m8-on-03", ability: "true_on_date", ask: "When was the team standup on November 4th?", as_of: "2026-11-04", expect: "su-old", absent: "su-new" },
  { id: "m8-ku-01", ability: "knowledge_update", ask: "What is the owner timezone?", expect: "tz-new", absent: "tz-old" },
  { id: "m8-ku-02", ability: "knowledge_update", ask: "What is the staging database host?", expect: "db-new", absent: "db-old" },
  { id: "m8-ku-03", ability: "knowledge_update", ask: "When is the team standup?", expect: "su-new", absent: "su-old" },
];

test("MEMEVAL m8: what was true on a date and the newest value of a fact, over the 6 M8 cases", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  const clock = { now: 0 };
  const say = rememberAt(db, ledger, clock);
  const refOf = new Map<string, string>();
  for (const f of [...M8_FACTS].sort((a, b) => a.day.localeCompare(b.day))) {
    clock.now = at(`${f.day}T10:00:00.000Z`);
    const r = await say(f.text, { agent_id: "ops", subject: f.subject, kind: f.kind });
    refOf.set(r.item_id, f.ref);
  }
  const now = at("2026-12-10T08:00:00.000Z");
  let ok = 0;
  const by = { true_on_date: 0, knowledge_update: 0 };
  for (const c of M8_CASES) {
    const hits = await recall(db, { text: c.ask, agent_id: "ops", k: 5, now, ...(c.as_of ? { as_of: c.as_of } : {}) });
    const refs = hits.map((h) => refOf.get(h.ref) ?? h.ref);
    const good = refs.includes(c.expect) && !refs.includes(c.absent);
    assert.ok(good, `${c.id}: got ${refs.join(",")}`);
    if (good) {
      ok += 1;
      by[c.ability] += 1;
    }
  }
  console.log(`MEMEVAL m8_asof_ok=${ok}/${M8_CASES.length} m8_true_on_ok=${by.true_on_date}/3 m8_update_ok=${by.knowledge_update}/3`);
  assert.equal(ok, M8_CASES.length);
});
