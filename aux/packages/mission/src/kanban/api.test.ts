// T109 kanban API and SSE tests on a loopback http server (no network).
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { mountKanbanRoutes } from "./api.ts";
import { KanbanProjection, type KanbanEvent } from "./project.ts";

let seq = 0;
const ev = (kind: string, payload: Record<string, unknown>): KanbanEvent => ({ seq: ++seq, event_id: `e${seq}`, kind, payload });
const create = (task_id: string, mission_id: string, assignee = "minion:m1") =>
  ev("task_assigned", { task_id, idempotency_key: task_id, title: task_id, assignee, mission_id, app: { app_id: "a", source: "web" } });

async function serve(k: KanbanProjection) {
  const server = http.createServer((_req, res) => {
    res.writeHead(404);
    res.end("fallthrough");
  });
  mountKanbanRoutes(server, { projection: k, tickMs: 50 });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { server, base, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

test("GET /mission/api/<id>/kanban and ?minion=<id>", async () => {
  const k = new KanbanProjection();
  k.rebuild([create("t1", "M1"), create("t2", "M2"), create("t3", "M1", "minion:m2")]);
  const s = await serve(k);
  try {
    const one = await (await fetch(`${s.base}/mission/api/M1/kanban`)).json();
    assert.deepEqual(Object.keys(one.columns), ["todo", "assigned", "in_progress", "needs_you", "done"]);
    assert.deepEqual(one.columns.todo.map((c: { task_id: string }) => c.task_id), ["t1", "t3"]);
    const mine = await (await fetch(`${s.base}/mission/api/kanban?minion=m1`)).json();
    assert.deepEqual(mine.columns.todo.map((c: { task_id: string }) => c.task_id), ["t1", "t2"]);
    const other = await fetch(`${s.base}/mission/api/missions`);
    assert.equal(await other.text(), "fallthrough");
  } finally {
    await s.close();
  }
});

test("SSE /mission/api/stream pushes a kanban event when a column set changes", async () => {
  const k = new KanbanProjection();
  k.rebuild([create("t1", "M1")]);
  const s = await serve(k);
  try {
    const ac = new AbortController();
    const res = await fetch(`${s.base}/mission/api/stream`, { signal: ac.signal });
    assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);
    const reader = res.body!.getReader();
    const started = Date.now();
    k.apply(ev("task_claimed", { task_id: "t1", run_id: "r1", claimed_by: "m1" }));
    let text = "";
    while (!text.includes("event: kanban")) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    assert.ok(Date.now() - started < 2000, "pushed within 2 s");
    const data = JSON.parse(/data: (.*)\n/.exec(text.slice(text.indexOf("event: kanban")))![1]);
    assert.equal(data.mission_id, "M1");
    assert.equal(data.columns.assigned[0].task_id, "t1");
    ac.abort();
  } finally {
    await s.close();
  }
});
