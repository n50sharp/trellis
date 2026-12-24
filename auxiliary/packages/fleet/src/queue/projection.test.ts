// The queue is a projection: task_* events in, tables out; rebuild(events) gives the same tables.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskStore } from "./store.ts";
import { TaskProjection, type QueueEvent } from "./projection.ts";

const REF = "sha256:" + "b".repeat(64);
function withProj(fn: (p: TaskProjection, dir: string) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "fleet-proj-"));
  const p = new TaskProjection(new TaskStore(join(dir, "fleet.db")));
  return Promise.resolve(fn(p, dir)).finally(() => { p.store.close(); rmSync(dir, { recursive: true, force: true }); });
}
let n = 0;
function ev(kind: string, payload: Record<string, unknown>): QueueEvent {
  n++;
  return { seq: n, event_id: `e${n}`, kind, ts: `2026-11-23T00:00:${String(n % 60).padStart(2, "0")}.000Z`, payload };
}

function lifecycle(): QueueEvent[] {
  return [
    ev("task_assigned", { op: "create", task_id: "a", idempotency_key: "ka", title: "A", assignee: "minion:m1", mission_id: "ms" }),
    ev("task_assigned", { op: "create", task_id: "b", idempotency_key: "kb", title: "B", assignee: "capability:web", parents: ["a"], app: { app_id: "x", source: "web", origin: "http://127.0.0.1:9" } }),
    ev("pane_action", { anything: true }),
    ev("task_claimed", { task_id: "a", run_id: "r1", claimed_by: "m1", lease_expires: "2026-11-23T00:05:00Z" }),
    ev("task_claimed", { task_id: "a", run_id: "r1", claimed_by: "m1", lease_expires: "2026-11-23T00:10:00Z" }),
    ev("task_progress", { task_id: "a", run_id: "r1", text: "step 1" }),
    ev("task_progress", { task_id: "a", op: "comment", comment_id: "c1", author: "human:owner", text: "looks good" }),
    ev("task_progress", { task_id: "a", op: "attach", attachment_id: "at1", blob_ref: REF, name: "shot.png", media_type: "image/png", size: 10, author: "minion:m1" }),
    ev("task_result", { task_id: "a", run_id: "r1", outcome: "review", result_ref: REF }),
    ev("task_result", { task_id: "a", outcome: "accepted" }),
    ev("task_result", { task_id: "a", outcome: "done" }),
    ev("task_claimed", { task_id: "b", run_id: "r2", claimed_by: "m2" }),
    ev("task_blocked", { task_id: "b", run_id: "r2", block_reason: "capability_gap", failure: false }),
    ev("task_assigned", { op: "assign", task_id: "b", assignee: "minion:m3" }),
    ev("task_claimed", { task_id: "b", run_id: "r3", claimed_by: "m3" }),
  ];
}

test("live apply walks the lifecycle and gates the child", () => withProj((p) => {
  const evs = lifecycle();
  for (const e of evs.slice(0, 2)) assert.equal(p.apply(e).applied, true);
  assert.equal(p.store.get("a")!.state, "ready");
  assert.equal(p.store.get("b")!.state, "todo");
  const results = evs.slice(2).map((e) => p.apply(e));
  assert.equal(results[0]!.applied, false); // pane_action ignored
  assert.deepEqual(results.slice(1).map((r) => r.applied), Array(12).fill(true));
  assert.deepEqual(results[8]!.promoted, ["b"]);
  const a = p.store.get("a")!;
  assert.equal(a.state, "done");
  assert.equal(a.last_progress, "step 1");
  assert.equal(p.store.run("r1")!.lease_expires, "2026-11-23T00:10:00Z");
  assert.equal(p.store.run("r1")!.outcome, "review");
  assert.equal(p.store.comments("a")[0]!.text, "looks good");
  assert.equal(p.store.attachments("a")[0]!.blob_ref, REF);
  const b = p.store.get("b")!;
  assert.equal(b.state, "claimed");
  assert.equal(b.assignee, "minion:m3");
  assert.equal(b.block_reason, null);
  assert.equal(p.store.run("r2")!.outcome, "blocked");
  assert.equal(p.store.cursor(), evs.at(-1)!.seq);
}));

test("rebuild(events) gives the same tables as live apply", () => withProj(async (live, dir) => {
  const evs = lifecycle();
  for (const e of evs) live.apply(e);
  const other = new TaskProjection(new TaskStore(join(dir, "other.db")));
  try {
    other.rebuild([...evs].reverse());
    assert.deepEqual(other.store.dump(), live.store.dump());
    // Rebuild in place too.
    const before = live.store.dump();
    live.rebuild(evs);
    assert.deepEqual(live.store.dump(), before);
  } finally { other.store.close(); }
}));

test("illegal transitions and bad payloads change nothing", () => withProj((p) => {
  const first = ev("task_assigned", { op: "create", task_id: "a", idempotency_key: "ka", title: "A", assignee: "minion:m1" });
  p.apply(first);
  const before = p.store.dump();
  const bad: [string, Record<string, unknown>, RegExp][] = [
    ["task_claimed", { task_id: "a", run_id: "r", claimed_by: "m2" }, /assigned to minion:m1/],
    ["task_progress", { task_id: "a", run_id: "r", text: "x" }, /no progress on a ready/],
    ["task_result", { task_id: "a", outcome: "done" }, /cannot record done on a ready/],
    ["task_result", { task_id: "a", outcome: "nope" }, /outcome must be/],
    ["task_assigned", { op: "create", task_id: "z", idempotency_key: "ka", title: "Z", assignee: "minion:m1" }, /idempotency_key already used/],
    ["task_assigned", { op: "create", task_id: "z", idempotency_key: "kz", title: "Z", assignee: "node:x" }, /assignee/],
    ["task_assigned", { op: "create", task_id: "z", idempotency_key: "kz", title: "Z", assignee: "minion:m1", parents: ["q"] }, /not found/],
    ["task_progress", { task_id: "a", op: "attach", attachment_id: "x", blob_ref: REF, bytes: "AAAA", author: "m" }, /blob refs, not bytes/],
    ["task_progress", { task_id: "a", op: "attach", attachment_id: "x", blob_ref: "file:///etc/passwd", author: "m" }, /blob_ref/],
    ["task_blocked", { task_id: "missing", block_reason: "x" }, /not found/],
  ];
  for (const [kind, payload, want] of bad) {
    const r = p.apply(ev(kind, payload));
    assert.equal(r.applied, false, kind);
    assert.match(r.reason!, want);
  }
  assert.deepEqual(p.store.dump(), before);
  assert.equal(p.apply({ seq: 99, event_id: first.event_id, kind: "task_blocked", payload: {} }).reason, "event already applied");
}));

test("check() reports without writing", () => withProj((p) => {
  const r = p.check("task_assigned", { op: "create", task_id: "a", idempotency_key: "ka", title: "A", assignee: "minion:m1" });
  assert.equal(r.applied, true);
  assert.equal(p.store.get("a"), null);
}));

test("catchUp replays events after the cursor", () => withProj(async (p) => {
  const evs = lifecycle();
  for (const e of evs.slice(0, 4)) p.apply(e);
  const read = async (from: number, limit: number) => evs.filter((e) => e.seq >= from).slice(0, limit);
  const replayed = await p.catchUp(read, 3);
  assert.equal(replayed, evs.length - 4);
  assert.equal(p.store.get("b")!.state, "claimed");
  assert.equal(await p.catchUp(read), 0);
}));
