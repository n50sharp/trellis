// R82-C1 (v0.11.1; docs/research/v0111-performance-review.md finding 4): the T4 hand-over. After a 30 min pause the
// whole view becomes one capsule and the next epoch holds only the frozen prefix plus that capsule. Under 30 min
// decide() is unchanged. A stop request after the summary changes nothing (the owner wrote in the meantime).
import { test } from "node:test";
import assert from "node:assert/strict";
import { EPOCH_IDLE_MS, SESSION_IDLE_MS, compact, decide } from "./compact.ts";
import { PREFIX, Seq, recorder, redact, turn } from "./fixtures.ts";
import { ContextCompiler } from "./view.ts";

async function longSession(c: ContextCompiler, turns: number) {
  const st = c.createState({ session_id: "sess-r82", prefix: PREFIX });
  const seq = new Seq();
  for (let i = 1; i <= turns; i++) await turn(c, st, seq, i, `step ${i}: ${"word ".repeat(60)}`, `out ${i}\n${"y".repeat(300)}`);
  return st;
}

test("decide(): 29 min idle changes nothing, 30 min asks for the session capsule", () => {
  const B = 100_000;
  assert.deepEqual(decide(5_000, B, SESSION_IDLE_MS - 1, false), { trigger: null, action: "none", immediate: false });
  assert.equal(decide(5_000, B, EPOCH_IDLE_MS, false).action, "none");
  assert.deepEqual(decide(5_000, B, SESSION_IDLE_MS, false), { trigger: "T4", action: "session_capsule", immediate: true });
});

test("coverAll: the capsule covers every event and the next epoch is only prefix + capsule", async () => {
  const c = new ContextCompiler({ budget: 100_000, tail_floor: 400 });
  const st = await longSession(c, 12);
  const firstId = st.items[0].event_id;
  const lastId = st.items[st.items.length - 1].event_id;
  const before = c.liveTokens(st);
  const r = recorder();
  const res = await compact(st, { summarize: r.summarize, append: r.append, redact, trigger: "T4", force: true, coverAll: true, newId: () => "cap-T4" });
  assert.equal(res.status, "compacted");
  assert.deepEqual(res.compaction?.covers, [firstId, lastId]);
  assert.equal(res.compaction?.trigger, "T4");
  assert.equal(st.items.length, 0, "no verbatim tail: the next turn starts from prefix + capsule");
  assert.equal(st.epoch, 1);
  assert.equal(st.capsules.length, 1);
  assert.ok(c.liveTokens(st) < before / 3, `live ${c.liveTokens(st)} vs before ${before}`);
  assert.equal(r.appended.length, 1);
  assert.equal(r.appended[0][0].kind, "compaction");
  assert.equal(r.appended[0][1].kind, "capsule_created");
  // a new message goes on top of the capsule only
  const seq = new Seq();
  seq.n = 10_000;
  const live = c.liveTokens(st);
  await turn(c, st, seq, 99, "Reply OK", "");
  assert.ok(c.liveTokens(st) - live < 200, "the new message adds only its own few tokens");
});

test("without coverAll the verbatim tail stays (nothing else changed)", async () => {
  const c = new ContextCompiler({ budget: 100_000, tail_floor: 400 });
  const st = await longSession(c, 12);
  const r = recorder();
  const res = await compact(st, { summarize: r.summarize, append: r.append, redact, trigger: "T2", force: true });
  assert.equal(res.status, "compacted");
  assert.ok(st.items.length > 0);
});

test("shouldAbort after the summary: nothing is written, the view is untouched", async () => {
  const c = new ContextCompiler({ budget: 100_000, tail_floor: 400 });
  const st = await longSession(c, 6);
  const items = st.items;
  const n = items.length;
  const r = recorder();
  let asked = 0;
  const res = await compact(st, { summarize: r.summarize, append: r.append, redact, trigger: "T4", force: true, coverAll: true, shouldAbort: () => (asked++, true) });
  assert.equal(res.status, "skipped");
  assert.equal(asked, 1);
  assert.equal(r.prompts.length, 1, "the summary call was made");
  assert.equal(r.appended.length, 0, "no ledger write");
  assert.equal(st.epoch, 0);
  assert.equal(st.items.length, n);
  assert.equal(st.capsules.length, 0);
});

test("coverAll on an empty view is skipped", async () => {
  const c = new ContextCompiler({ budget: 100_000 });
  const st = c.createState({ session_id: "s", prefix: PREFIX });
  const r = recorder();
  const res = await compact(st, { summarize: r.summarize, append: r.append, redact, force: true, coverAll: true });
  assert.equal(res.status, "skipped");
  assert.equal(r.prompts.length, 0);
});
