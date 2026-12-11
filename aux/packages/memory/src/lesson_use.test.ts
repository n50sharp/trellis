// v1.1.2 M10b (lessons ranked by use): derived `lesson_use` table from `turn_outcome` events recalling lesson items,
// recall ranking by helped - hurt with hurt-only floor (hurt >= 2, helped = 0 suppressed, kept not deleted),
// listLessons over a days window (default 7), and MEMEVAL m10 over evalset/cases-m10.json.

import assert from "node:assert/strict";
import { test } from "node:test";
import { DERIVED_TABLES, type NodeDb } from "./db.ts";
import { loadEvalCases } from "./eval.ts";
import { Projector, listLessons } from "./projection.ts";
import { recall } from "./recall.ts";
import { remember } from "./remember.ts";
import { fixture, NOW, type FakeLedger } from "./testdata/helpers.ts";

const DAY_MS = 86_400_000;

interface LessonUseRow {
  item_id: string;
  used: number;
  helped: number;
  hurt: number;
  last_used: string | null;
}

function lessonUseRows(db: NodeDb): LessonUseRow[] {
  return db.db
    .prepare("SELECT item_id, used, helped, hurt, last_used FROM lesson_use ORDER BY item_id")
    .all() as unknown as LessonUseRow[];
}

function pushLessonItem(
  ledger: FakeLedger,
  itemId: string,
  text: string,
  kind: string,
  tsMs: number,
  agentId = "overlord",
): void {
  const ts = new Date(tsMs).toISOString();
  const src = ledger.userMsg(text, { agent_id: agentId, session_id: `src-${itemId}`, ts });
  ledger.push({
    kind: "memory_write",
    agent_id: agentId,
    session_id: `src-${itemId}`,
    ts,
    payload: {
      item_id: itemId,
      op: "add",
      scope: "node",
      sensitivity: "internal",
      text,
      valid_from: ts,
      importance: 0.5,
      source_event_ids: [src.event_id],
      subject: "lesson",
      kind,
    },
  });
}

function pushOutcome(
  ledger: FakeLedger,
  turnId: string,
  result: "done" | "failed" | "capped",
  recallIds: string[],
  extra: Record<string, unknown> = {},
  tsMs?: number,
): void {
  ledger.push({
    kind: "turn_outcome",
    agent_id: "overlord",
    session_id: `s-${turnId}`,
    ...(tsMs !== undefined ? { ts: new Date(tsMs).toISOString() } : {}),
    payload: {
      turn_id: turnId,
      session_id: `s-${turnId}`,
      agent_id: "overlord",
      goal: `goal for ${turnId}`,
      result,
      steps: 3,
      tools_failed: result === "done" ? 0 : 1,
      recall_ids: recallIds,
      owner_signal: "none",
      ms: 100,
      ...extra,
    },
  });
}

test("lesson_use table is created on open without schema_version bump and is in DERIVED_TABLES", async (t) => {
  const f = await fixture(t, { vectors: false });
  assert.ok(DERIVED_TABLES.includes("lesson_use"), "lesson_use must be in DERIVED_TABLES");
  const versionBefore = f.db.schemaVersion();
  assert.deepEqual(lessonUseRows(f.db), []);

  f.db.db.exec("DROP TABLE lesson_use");
  await f.db.close();

  const db2 = f.open(false);
  assert.equal(db2.schemaVersion(), versionBefore, "schemaVersion must stay unchanged");
  const table = db2.db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'lesson_use'")
    .get() as { name: string } | undefined;
  assert.equal(table?.name, "lesson_use");
  assert.deepEqual(lessonUseRows(db2), []);
});

test("three turns recalling a lesson (2 ok, 1 failed) give used 3 helped 2 hurt 1; a projection rebuild gives the same row", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  const src = ledger.userMsg("upload file to mount", { agent_id: "overlord" });
  const deps = { append: ledger.append, now: () => NOW - 2 * DAY_MS };

  const lesson = await remember(
    db,
    {
      text: "Lesson: Always check mount before upload.",
      agent_id: "overlord",
      session_id: "s0",
      source_event_ids: [src.event_id],
      subject: "lesson",
      kind: "fp1:abc123",
    },
    deps,
  );
  const nonLesson = await remember(
    db,
    {
      text: "Staging host is 10.0.0.5",
      agent_id: "overlord",
      session_id: "s0",
      source_event_ids: [src.event_id],
    },
    deps,
  );

  pushOutcome(ledger, "t-1", "done", [lesson.item_id, nonLesson.item_id], {}, NOW - DAY_MS);
  pushOutcome(ledger, "t-2", "done", [lesson.item_id, nonLesson.item_id], {}, NOW - 12 * 3_600_000);
  pushOutcome(ledger, "t-3", "failed", [lesson.item_id, nonLesson.item_id], {}, NOW - 3_600_000);

  const p = new Projector({ db, read: ledger.read });
  await p.sync();

  const rows1 = lessonUseRows(db);
  assert.equal(rows1.length, 1, "only lesson items get lesson_use rows");
  assert.equal(rows1[0]!.item_id, lesson.item_id);
  assert.equal(rows1[0]!.used, 3);
  assert.equal(rows1[0]!.helped, 2);
  assert.equal(rows1[0]!.hurt, 1);
  assert.ok(typeof rows1[0]!.last_used === "string" && rows1[0]!.last_used.length > 0);

  // Late owner_signal correction on one done turn flips it from helped to hurt.
  pushOutcome(
    ledger,
    "t-1",
    "done",
    [lesson.item_id, nonLesson.item_id],
    { owner_signal: "correction", update: true },
    NOW - 1_800_000,
  );
  await p.sync();

  const rows2 = lessonUseRows(db);
  assert.equal(rows2.length, 1);
  assert.equal(rows2[0]!.used, 3);
  assert.equal(rows2[0]!.helped, 1);
  assert.equal(rows2[0]!.hurt, 2);

  await p.rebuild();
  assert.deepEqual(lessonUseRows(db), rows2);
});

test("recall orders lessons by helped - hurt and a hurt-only lesson (hurt >= 2, helped 0) is not recalled (kept, not deleted)", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  const src = ledger.userMsg("staging deploy check notes", { agent_id: "overlord" });

  // L1: newest, unused (helped=0, hurt=0)
  const l1 = await remember(
    db,
    {
      text: "Lesson: Staging deploy check verifies environment variables first.",
      agent_id: "overlord",
      session_id: "s0",
      source_event_ids: [src.event_id],
      subject: "lesson",
      kind: "fp3:111111",
    },
    { append: ledger.append, now: () => NOW - 1_000 },
  );
  // L2: older, helped=3, hurt=0
  const l2 = await remember(
    db,
    {
      text: "Lesson: Staging deploy check verifies disk space and service health.",
      agent_id: "overlord",
      session_id: "s0",
      source_event_ids: [src.event_id],
      subject: "lesson",
      kind: "fp3:222222",
    },
    { append: ledger.append, now: () => NOW - 10 * DAY_MS },
  );
  // L3: hurt-only (helped=0, hurt=2)
  const l3 = await remember(
    db,
    {
      text: "Lesson: Staging deploy check skips lockfile validation.",
      agent_id: "overlord",
      session_id: "s0",
      source_event_ids: [src.event_id],
      subject: "lesson",
      kind: "fp3:333333",
    },
    { append: ledger.append, now: () => NOW - 5 * DAY_MS },
  );

  pushOutcome(ledger, "t-h1", "done", [l2.item_id], {}, NOW - 4 * DAY_MS);
  pushOutcome(ledger, "t-h2", "done", [l2.item_id], {}, NOW - 3 * DAY_MS);
  pushOutcome(ledger, "t-h3", "done", [l2.item_id], {}, NOW - 2 * DAY_MS);
  pushOutcome(ledger, "t-x1", "failed", [l3.item_id], {}, NOW - 2 * DAY_MS);
  pushOutcome(ledger, "t-x2", "failed", [l3.item_id], {}, NOW - DAY_MS);

  await new Projector({ db, read: ledger.read }).sync();

  const hits = await recall(db, {
    text: "staging deploy check",
    agent_id: "overlord",
    k: 5,
    now: NOW,
  });
  assert.deepEqual(
    hits.map((h) => h.ref),
    [l2.item_id, l1.item_id],
    "L2 (helped=3) ranks ahead of L1 (helped=0); L3 (hurt-only >= 2) is suppressed",
  );

  const l3Row = db.db
    .prepare("SELECT valid_to FROM memory_items WHERE item_id = ?")
    .get(l3.item_id) as { valid_to: string | null } | undefined;
  assert.ok(l3Row !== undefined, "L3 must remain in memory_items");
  assert.equal(l3Row.valid_to, null, "L3 must stay open (valid_to IS NULL), kept not deleted");

  const allHits = await recall(db, {
    text: "staging deploy check",
    agent_id: "overlord",
    k: 5,
    now: NOW,
    abstain: false,
  });
  assert.ok(
    allHits.some((h) => h.ref === l3.item_id),
    "L3 is still returned when abstain is false",
  );
});

test("listLessons lists open lessons for the requested days window (default 7) with counts", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  const src = ledger.userMsg("lesson listing seed", { agent_id: "overlord" });

  const recent = await remember(
    db,
    {
      text: "Lesson: Check disk space before running migrations.",
      agent_id: "overlord",
      session_id: "s0",
      source_event_ids: [src.event_id],
      subject: "lesson",
      kind: "fp4:recent1",
    },
    { append: ledger.append, now: () => NOW - 2 * DAY_MS },
  );
  await remember(
    db,
    {
      text: "Lesson: Old migration checklist from ten days ago.",
      agent_id: "overlord",
      session_id: "s0",
      source_event_ids: [src.event_id],
      subject: "lesson",
      kind: "fp4:oldone1",
    },
    { append: ledger.append, now: () => NOW - 10 * DAY_MS },
  );

  pushOutcome(ledger, "t-w1", "done", [recent.item_id], {}, NOW - DAY_MS);
  pushOutcome(ledger, "t-w2", "done", [recent.item_id], {}, NOW - 3_600_000);
  await new Projector({ db, read: ledger.read }).sync();

  const week = listLessons(db, { agent_id: "overlord", days: 7, now: NOW });
  assert.equal(week.length, 1);
  assert.equal(week[0]!.item_id, recent.item_id);
  assert.equal(week[0]!.used, 2);
  assert.equal(week[0]!.helped, 2);
  assert.equal(week[0]!.hurt, 0);

  const defaultWindow = listLessons(db, { agent_id: "overlord", now: NOW });
  assert.deepEqual(defaultWindow, week);
});

test("MEMEVAL m10: runs the 4 cases from evalset/cases-m10.json and prints MEMEVAL m10_ok=4/4", async (t) => {
  const cases = await loadEvalCases({ only: "cases-m10.json" });
  assert.equal(cases.length, 4);

  const { db, ledger } = await fixture(t, { vectors: false });

  // m10-01: helped vs new
  pushLessonItem(
    ledger,
    "it-m10-helped-1",
    "Lesson: Run the deploy canary rollback script with dry-run flag first.",
    "m10c1:111111",
    NOW - 5 * DAY_MS,
  );
  pushLessonItem(
    ledger,
    "it-m10-new-1",
    "Lesson: Keep deploy canary rollback script logs in temp directory.",
    "m10c1:222222",
    NOW - 1_000,
  );
  pushOutcome(ledger, "m10-t1a", "done", ["it-m10-helped-1"], {}, NOW - 3 * DAY_MS);
  pushOutcome(ledger, "m10-t1b", "done", ["it-m10-helped-1"], {}, NOW - 2 * DAY_MS);

  // m10-02: helped vs mixed vs hurt-only
  pushLessonItem(
    ledger,
    "it-m10-helped-2",
    "Lesson: Dismiss the excel save dialog prompt using Alt+N shortcut.",
    "m10c2:111111",
    NOW - 5 * DAY_MS,
  );
  pushLessonItem(
    ledger,
    "it-m10-mixed-2",
    "Lesson: Click cancel on the excel save dialog prompt before closing.",
    "m10c2:222222",
    NOW - 4 * DAY_MS,
  );
  pushLessonItem(
    ledger,
    "it-m10-hurt-only-2",
    "Lesson: Ignore the excel save dialog prompt and kill the process.",
    "m10c2:333333",
    NOW - 3 * DAY_MS,
  );
  pushOutcome(ledger, "m10-t2a", "done", ["it-m10-helped-2"], {}, NOW - 3 * DAY_MS);
  pushOutcome(ledger, "m10-t2b", "done", ["it-m10-helped-2"], {}, NOW - 2 * DAY_MS);
  pushOutcome(ledger, "m10-t2c", "done", ["it-m10-mixed-2"], {}, NOW - 3 * DAY_MS);
  pushOutcome(ledger, "m10-t2d", "failed", ["it-m10-mixed-2"], {}, NOW - 2 * DAY_MS);
  pushOutcome(ledger, "m10-t2e", "failed", ["it-m10-mixed-2"], {}, NOW - DAY_MS);
  pushOutcome(ledger, "m10-t2f", "failed", ["it-m10-hurt-only-2"], {}, NOW - 2 * DAY_MS);
  pushOutcome(ledger, "m10-t2g", "failed", ["it-m10-hurt-only-2"], {}, NOW - DAY_MS);

  // m10-03: hurt-only only -> unanswerable (suppressed)
  pushLessonItem(
    ledger,
    "it-m10-hurt-only-3",
    "Lesson: Run windows build cache clean with recursive delete before every build.",
    "m10c3:111111",
    NOW - 3 * DAY_MS,
  );
  pushOutcome(ledger, "m10-t3a", "failed", ["it-m10-hurt-only-3"], {}, NOW - 2 * DAY_MS);
  pushOutcome(ledger, "m10-t3b", "failed", ["it-m10-hurt-only-3"], {}, NOW - DAY_MS);

  // m10-04: lesson from failed turn that helped twice vs decoy that hurt once
  pushLessonItem(
    ledger,
    "it-m10-helped-4",
    "Lesson: Resolve docker compose port conflict by checking listening sockets first.",
    "m10c4:111111",
    NOW - 5 * DAY_MS,
  );
  pushLessonItem(
    ledger,
    "it-m10-hurt-one-4",
    "Lesson: Fix docker compose port conflict by restarting daemon.",
    "m10c4:222222",
    NOW - 2 * DAY_MS,
  );
  pushOutcome(ledger, "m10-t4a", "done", ["it-m10-helped-4"], {}, NOW - 3 * DAY_MS);
  pushOutcome(ledger, "m10-t4b", "done", ["it-m10-helped-4"], {}, NOW - 2 * DAY_MS);
  pushOutcome(ledger, "m10-t4c", "failed", ["it-m10-hurt-one-4"], {}, NOW - DAY_MS);

  await new Projector({ db, read: ledger.read }).sync();

  let ok = 0;
  for (const c of cases) {
    const hits = await recall(db, {
      text: c.ask,
      agent_id: c.agent_id ?? "overlord",
      k: 5,
      now: NOW,
    });
    const refs = hits.map((h) => h.ref);
    const hasExpectedFirst = c.expect_refs.length === 0 || refs[0] === c.expect_refs[0];
    const hasAllExpected = c.expect_refs.every((r) => refs.includes(r));
    const hasNoAbsent = c.expect_absent_refs.every((r) => !refs.includes(r));
    const unanswerableOk = c.unanswerable !== true || refs.length === 0;
    const passed = hasExpectedFirst && hasAllExpected && hasNoAbsent && unanswerableOk;
    if (passed) ok++;
    assert.ok(passed, `case ${c.id} failed: got refs=${JSON.stringify(refs)}`);
  }

  console.log(`MEMEVAL m10_ok=${ok}/${cases.length}`);
  assert.equal(ok, cases.length);
});
