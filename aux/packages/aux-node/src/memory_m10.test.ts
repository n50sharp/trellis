// v1.1.2 M10b (lessons ranked by use) on the real bus path: registerMemoryBusHandlers -> MemoryService.manage
// {action: "lessons", days?} (real node.db, real projection, FakeLedger). Lists open lessons in the days window
// with used/helped/hurt counts, validates days, and excludes forgotten lessons.

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";

import { fixture } from "../../memory/src/testdata/helpers.ts";
import { MemoryService, registerMemoryBusHandlers } from "./memory.ts";

const DAY_MS = 86_400_000;
const NOW = Date.parse("2026-12-11T10:00:00.000Z");

async function open(t: Parameters<typeof fixture>[0]) {
  const { ledger, dir } = await fixture(t, { vectors: false });
  const clock = { now: NOW - 10 * DAY_MS };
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
    const src = ledger.userMsg(text, { agent_id: "overlord", session_id: "s1", ts: new Date(clock.now).toISOString() });
    return bus("memory.remember", { text, session_id: "s1", source_event_ids: [src.event_id], ...extra });
  };
  return { ledger, mem, clock, bus, say };
}

const code = (c: string) => (e: unknown) =>
  (e as { code?: string; data?: { code?: string } }).code === c || (e as { data?: { code?: string } }).data?.code === c;

interface ListedLessonRow {
  item_id: string;
  ref: string;
  text: string;
  used: number;
  helped: number;
  hurt: number;
}

test("M10b bus: memory.manage action lessons lists week lessons with counts, honors days, validates days, and drops forgotten lessons", async (t) => {
  const { ledger, mem, clock, bus, say } = await open(t);

  // 10 days ago: older lesson
  clock.now = NOW - 10 * DAY_MS;
  const older = await say("Lesson: Rotate stale build logs every Monday.", { subject: "lesson", kind: "fp:2" });

  // 2 days ago: recent lesson + regular non-lesson item
  clock.now = NOW - 2 * DAY_MS;
  const recent = await say("Lesson: Check disk space before deploy.", { subject: "lesson", kind: "fp:1" });
  const regular = await say("Staging server is 10.0.0.5");

  // Push turn_outcome events recalling the recent lesson (2 done, 1 failed)
  clock.now = NOW - DAY_MS;
  const recentId = String(recent.item_id);
  const olderId = String(older.item_id);
  const regularId = String(regular.item_id);
  for (const [turnId, result] of [
    ["t-m10-1", "done"],
    ["t-m10-2", "done"],
    ["t-m10-3", "failed"],
  ] as const) {
    ledger.push({
      kind: "turn_outcome",
      agent_id: "overlord",
      session_id: "s1",
      ts: new Date(clock.now).toISOString(),
      payload: {
        turn_id: turnId,
        session_id: "s1",
        agent_id: "overlord",
        goal: `goal ${turnId}`,
        result,
        steps: 3,
        tools_failed: result === "done" ? 0 : 1,
        recall_ids: [recentId, regularId],
        owner_signal: "none",
        ms: 50,
      },
    });
  }
  await mem.sync();

  clock.now = NOW;

  // Default 7-day window: only the recent lesson with (used 3, helped 2, hurt 1)
  const weekRes = await bus("memory.manage", { action: "lessons", session_id: "s1" });
  const weekLessons = weekRes.lessons as ListedLessonRow[];
  assert.equal(weekLessons.length, 1);
  assert.equal(weekLessons[0]!.item_id, recentId);
  assert.equal(weekLessons[0]!.ref, `item:${recentId}`);
  assert.equal(weekLessons[0]!.used, 3);
  assert.equal(weekLessons[0]!.helped, 2);
  assert.equal(weekLessons[0]!.hurt, 1);
  assert.match(String(weekRes.text), new RegExp(`item:${recentId} \\(used 3, helped 2, hurt 1\\): Lesson: Check disk space before deploy\\.`));
  assert.ok(!String(weekRes.text).includes(olderId), "10-day lesson must not appear in 7-day window");
  assert.ok(!String(weekRes.text).includes(regularId), "non-lesson item must not appear");

  // 14-day window: both lessons listed, still no non-lesson item
  const twoWeeksRes = await bus("memory.manage", { action: "lessons", days: 14, session_id: "s1" });
  const twoWeeksIds = (twoWeeksRes.lessons as ListedLessonRow[]).map((l) => l.item_id);
  assert.equal(twoWeeksIds.length, 2);
  assert.ok(twoWeeksIds.includes(recentId));
  assert.ok(twoWeeksIds.includes(olderId));
  assert.ok(!twoWeeksIds.includes(regularId));

  // Invalid days rejected with E_BAD_REQUEST
  await assert.rejects(bus("memory.manage", { action: "lessons", days: 0, session_id: "s1" }), code("E_BAD_REQUEST"));

  // Forget recent lesson -> sync -> no longer listed by lessons
  await bus("memory.manage", { action: "forget", ref: `item:${recentId}`, session_id: "s1" });
  await mem.sync();
  const afterForget = await bus("memory.manage", { action: "lessons", session_id: "s1" });
  assert.equal((afterForget.lessons as ListedLessonRow[]).length, 0);
  assert.match(String(afterForget.text), /No lessons learned in the last 7 days\./);
});
