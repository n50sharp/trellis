// Gating table for parent-child links (E31-S01).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskStore, type TaskState } from "./store.ts";
import { checkParents, gatedState, linkParents, promoteChildren } from "./links.ts";

const AT = "2026-11-23T00:00:00.000Z";
let seq = 0;
function add(store: TaskStore, id: string, state: TaskState, parents: string[] = []): void {
  store.insertTask({ task_id: id, idempotency_key: id, title: id, body: "", assignee: "capability:web", state,
    priority: 0, model: null, skills: [], mission_id: null, app: null, at: AT, seq: ++seq });
  linkParents(store, id, parents);
}
function withStore(fn: (s: TaskStore) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "fleet-links-"));
  const s = new TaskStore(join(dir, "fleet.db"));
  try { fn(s); } finally { s.close(); rmSync(dir, { recursive: true, force: true }); }
}

test("gating table: entry state by parent states", () => {
  const rows: { parents: TaskState[]; want: "todo" | "ready" }[] = [
    { parents: [], want: "ready" },
    { parents: ["done"], want: "ready" },
    { parents: ["done", "done"], want: "ready" },
    { parents: ["todo"], want: "todo" },
    { parents: ["ready"], want: "todo" },
    { parents: ["running"], want: "todo" },
    { parents: ["review"], want: "todo" },
    { parents: ["accepted"], want: "todo" },
    { parents: ["blocked"], want: "todo" },
    { parents: ["done", "returned"], want: "todo" },
  ];
  for (const r of rows) {
    withStore((s) => {
      const ids = r.parents.map((st, i) => { add(s, `p${i}`, st); return `p${i}`; });
      assert.equal(gatedState(s, ids), r.want, JSON.stringify(r.parents));
    });
  }
});

test("a child becomes ready only when its last parent is done", () => {
  withStore((s) => {
    add(s, "a", "running");
    add(s, "b", "running");
    add(s, "c", gatedState(s, ["a", "b"]), ["a", "b"]);
    assert.equal(s.get("c")!.state, "todo");
    s.setState("a", "done", AT);
    assert.deepEqual(promoteChildren(s, "a", AT), []);
    assert.equal(s.get("c")!.state, "todo");
    s.setState("b", "done", AT);
    assert.deepEqual(promoteChildren(s, "b", AT), ["c"]);
    assert.equal(s.get("c")!.state, "ready");
    assert.deepEqual(s.parents("c"), ["a", "b"]);
    assert.deepEqual(s.children("a"), ["c"]);
  });
});

test("promotion leaves non-todo children alone", () => {
  withStore((s) => {
    add(s, "a", "done");
    add(s, "c", "blocked", ["a"]);
    assert.deepEqual(promoteChildren(s, "a", AT), []);
    assert.equal(s.get("c")!.state, "blocked");
  });
});

test("checkParents rejects unknown, repeated and self parents", () => {
  withStore((s) => {
    add(s, "a", "done");
    assert.equal(checkParents(s, ["a"]), null);
    assert.match(checkParents(s, ["x"])!, /not found/);
    assert.match(checkParents(s, ["a", "a"])!, /twice/);
    assert.match(checkParents(s, ["a"], "a")!, /own parent/);
  });
});
