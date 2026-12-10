// v1.1.1 D1 (research/v1.1-memory-skills/05-v1.1.1-design.md D1, M8): the turn's recall rules (no model) turn "what was true on
// <date>" into as_of on memory.recall: "on <date>", "back on <date>", "as of <date>", "what was ... in <month>", "back in
// <month>". Episode questions (what happened / what did we decide / what was audited) keep date_hint only. End to end: the
// plan's params through the builtin provider find the value that was true then.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BuiltinProvider, ProviderRegistry, remember } from "../../memory/src/index.ts";
import { fixture } from "../../memory/src/testdata/helpers.ts";
import { extractAsOf, planRecall, recallParams } from "./recall_query.ts";

// 2026-12-10T08:00Z, a Thursday.
const NOW = Date.parse("2026-12-10T08:00:00.000Z");

test("D1 extractAsOf: on / back on / as of a date, what was ... in a month, back in a month", () => {
  const cases: Array<[string, string | null]> = [
    ["What was the owner timezone on 5 Dec?", "2026-12-05"],
    ["Which host did we use back on December 2nd?", "2026-12-02"],
    ["As of 2026-11-30, what was the plan?", "2026-11-30"],
    ["what was the standup time on the 4th of November", "2026-11-04"],
    ["What was the owner timezone on Monday?", "2026-12-07"],
    ["What was my timezone in November?", "2026-11-30"],
    ["Where did the build run back in March?", "2026-03-31"],
    ["what was the price on 12/01/2026", "2026-12-01"],
    // no year and later than today: the last one before today
    ["What was the owner timezone on 15 Dec?", "2025-12-15"],
    // never after today
    ["What will the timezone be on 5 Dec 2030?", "2026-12-10"],
    // not a "what was true" question
    ["What is the owner timezone?", null],
    ["Turn on the light in the hall", null],
    ["What was in the email?", null],
    ["What happened on Tuesday?", null],
    ["What did we decide on 5 Dec?", null],
    ["What was audited on 2026-11-13?", null],
  ];
  for (const [ask, want] of cases) assert.equal(extractAsOf(ask, NOW), want, ask);
});

test("D1 planRecall / recallParams carry as_of; a plain prompt sends none", () => {
  const plan = planRecall("What was the owner timezone on 5 Dec?", { now: NOW });
  assert.equal(plan.as_of, "2026-12-05");
  const p = recallParams(plan, { k: 5, max_tokens: 3000 });
  assert.equal(p.as_of, "2026-12-05");
  assert.equal(p.query, "What was the owner timezone on 5 Dec?");
  const plain = recallParams(planRecall("What is the owner timezone?", { now: NOW }), { k: 5 });
  assert.equal("as_of" in plain, false);
});

test("D1 end to end: the plan's params through the builtin provider give the value true on that day, and today's without a date", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  const clock = { now: Date.parse("2026-12-02T10:00:00.000Z") };
  const say = async (text: string) => {
    const src = ledger.userMsg(text);
    return remember(db, { text, agent_id: "overlord", session_id: "s1", source_event_ids: [src.event_id], subject: "owner", kind: "timezone" }, { append: ledger.append, now: () => clock.now });
  };
  const paris = await say("The owner timezone is Europe/Paris (UTC+1).");
  clock.now = Date.parse("2026-12-09T10:00:00.000Z");
  const bangkok = await say("The owner timezone is Asia/Bangkok (UTC+7) now.");
  const registry = new ProviderRegistry();
  registry.register(new BuiltinProvider({ db, append: async () => [], now: () => NOW }));

  const ask = async (prompt: string) => {
    const p = recallParams(planRecall(prompt, { now: NOW }), { k: 5, max_tokens: 3000 });
    const hits = await registry.recall(
      {
        text: String(p.query),
        sources: p.sources as Array<"item" | "capsule">,
        max_capsules: p.max_capsules as number,
        ...(p.date_hint ? { date_hint: p.date_hint as { from: string; to: string } } : {}),
        ...(typeof p.as_of === "string" ? { as_of: p.as_of } : {}),
        k: 5,
        max_tokens: 3000,
        now: NOW,
      },
      { agent_id: "overlord" },
    );
    return hits.map((h) => h.ref);
  };
  assert.deepEqual(await ask("What was the owner timezone on 5 Dec?"), [paris.item_id]);
  assert.deepEqual(await ask("What was the owner timezone back in November?"), []);
  assert.deepEqual(await ask("What is the owner timezone?"), [bangkok.item_id]);
});
