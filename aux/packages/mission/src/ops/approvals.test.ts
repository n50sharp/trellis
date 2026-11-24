// T126 step 1 tests: GET /mission/api/approvals and projectApprovals (requested, decided, expired, newest first).

import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { Alerts, memoryNotifications } from "../chat/alerts.ts";
import { MissionChat, handleChatHttp, type ChatTask } from "../chat/api.ts";
import type { ChatEvent } from "../chat/project.ts";
import { KanbanProjection } from "../kanban/project.ts";
import { projectApprovals } from "./approvals.ts";
import { createOps } from "./index.ts";

function ev(seq: number, kind: string, payload: Record<string, unknown>, ts?: string, node_id?: string): ChatEvent {
  return { seq, event_id: `e${seq}`, kind, ...(ts ? { ts } : {}), ...(node_id ? { node_id } : {}), payload };
}

test("projectApprovals builds rows from recorded events (requested, decided, expired), newest first", () => {
  const tasks: Record<string, { task_id: string; mission_id: string; assignee: string; minion?: string }> = {
    t1: { task_id: "t1", mission_id: "m1", assignee: "minion:ryzen", minion: "minion:ryzen" },
    t2: { task_id: "t2", mission_id: "m2", assignee: "minion:winbox" },
  };
  const events: ChatEvent[] = [
    ev(
      1,
      "approval_requested",
      { task_id: "t1", request_id: "req-1", digest: "Click submit on invoice", risk: "medium", reason: "posts payment" },
      "2026-11-24T10:00:00.000Z",
    ),
    ev(
      2,
      "approval_decided",
      { task_id: "t1", request_id: "req-1", digest: "Click submit on invoice", risk: "medium", reason: "posts payment", decision: "approved", approver: "human:cheng" },
      "2026-11-24T10:00:20.000Z",
    ),
    ev(
      3,
      "approval_requested",
      { task_id: "t2", request_id: "req-2", summary: "Open external link", risk: "low", reason: "check status", expires_at: "2026-11-24T10:05:00.000Z" },
      "2026-11-24T10:01:00.000Z",
    ),
    ev(
      4,
      "approval_expired",
      { task_id: "t2", request_id: "req-2", digest: "Open external link", risk: "low", reason: "check status" },
      "2026-11-24T10:05:00.000Z",
    ),
    ev(
      5,
      "approval_requested",
      { task_id: "t1", request_id: "req-3", digest: "Delete yesterday clips", risk: "high", reason: "disk 92% full", expires_at: "2026-11-24T10:04:00.000Z" },
      "2026-11-24T10:02:00.000Z",
    ),
  ];

  const pending = projectApprovals(events, { task: (id) => tasks[id] ?? null });
  assert.equal(pending.length, 1);
  assert.deepEqual(pending[0], {
    request_id: "req-3",
    msg_id: "ev:e5",
    mission_id: "m1",
    task_id: "t1",
    minion: "ryzen",
    what: "Delete yesterday clips",
    risk: "high",
    reason: "disk 92% full",
    requested_at: "2026-11-24T10:02:00.000Z",
    expires_at: "2026-11-24T10:04:00.000Z",
    state: "pending",
  });

  const all = projectApprovals([...events].reverse(), { task: (id) => tasks[id] ?? null }, { state: "all" });
  assert.deepEqual(
    all.map((r) => [r.request_id, r.state, r.minion, r.decided_by ?? null]),
    [
      ["req-3", "pending", "ryzen", null],
      ["req-2", "expired", "winbox", null],
      ["req-1", "approved", "ryzen", "human:cheng"],
    ],
  );
  // Default expires_at = requested_at + 120s when omitted
  assert.equal(all[2]!.expires_at, "2026-11-24T10:02:00.000Z");
});

test("GET /mission/api/approvals serves pending and all from MissionChat and reflects chat decide", async () => {
  const tasks = new Map<string, ChatTask>([
    ["t1", { task_id: "t1", mission_id: "m1", assignee: "minion:ryzen", minion: "minion:ryzen", state: "running" }],
  ]);
  let seq = 10;
  const chat = new MissionChat({
    append: async (evs) => evs.map(() => ({ seq: ++seq, event_id: `ev-${seq}`, ts: "2026-11-24T11:05:00.000Z" })),
    fleet: { send: async () => ({}) },
    tasks: {
      get: (id) => tasks.get(id) ?? null,
      list: (mid) => [...tasks.values()].filter((t) => t.mission_id === mid),
      create: async () => ({ task: { task_id: "tx" } }),
    },
    approvals: {
      decide: async (request_id, p) => {
        await chat.apply({
          seq: ++seq,
          event_id: `dec-${seq}`,
          kind: "approval_decided",
          ts: "2026-11-24T11:02:00.000Z",
          payload: { task_id: "t1", request_id, digest: "Run app action", risk: "medium", reason: "confirm", decision: p.decision, approver: p.by },
        });
        return {};
      },
    },
    alerts: new Alerts({ notifications: memoryNotifications(), interests: () => [] }),
  });

  await chat.apply(ev(1, "approval_requested", { task_id: "t1", request_id: "a-old", digest: "Old req", risk: "low", reason: "expired one" }, "2026-11-24T11:00:00.000Z"));
  await chat.apply(ev(2, "approval_expired", { task_id: "t1", request_id: "a-old", digest: "Old req", risk: "low", reason: "expired one" }, "2026-11-24T11:02:00.000Z"));
  await chat.apply(ev(3, "approval_requested", { task_id: "t1", request_id: "a-new", digest: "Run app action", risk: "high", reason: "needs ok", expires_at: "2026-11-24T11:03:00.000Z" }, "2026-11-24T11:01:00.000Z"));

  const kanban = new KanbanProjection();
  const ops = createOps({ fleetStatus: async () => ({}), kanban, chat });
  const srv = http.createServer(async (req, res) => {
    if (await ops.http(req, res)) return;
    if (await handleChatHttp(chat, req, res)) return;
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

  try {
    const rPending = await fetch(`${base}/mission/api/approvals`);
    assert.equal(rPending.status, 200);
    const bodyPending = (await rPending.json()) as { approvals: Array<{ request_id: string; msg_id: string; state: string }> };
    assert.equal(bodyPending.approvals.length, 1);
    assert.equal(bodyPending.approvals[0]!.request_id, "a-new");
    assert.equal(bodyPending.approvals[0]!.msg_id, "ev:e3");

    const rAll = await fetch(`${base}/mission/api/approvals?state=all`);
    assert.equal(rAll.status, 200);
    const bodyAll = (await rAll.json()) as { approvals: Array<{ request_id: string; state: string }> };
    assert.deepEqual(
      bodyAll.approvals.map((a) => [a.request_id, a.state]),
      [
        ["a-new", "pending"],
        ["a-old", "expired"],
      ],
    );

    const rBad = await fetch(`${base}/mission/api/approvals?state=bogus`);
    assert.equal(rBad.status, 400);
    await rBad.body?.cancel();

    // Existing chat action route decides the approval, which updates GET /mission/api/approvals.
    const rDecide = await fetch(`${base}/mission/api/m1/chat/ev%3Ae3/deny`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Trellis-Login": "cheng" },
      body: JSON.stringify({ note: "not now" }),
    });
    assert.equal(rDecide.status, 200);
    await rDecide.body?.cancel();

    const rAfterPending = await fetch(`${base}/mission/api/approvals?state=pending`);
    assert.deepEqual(await rAfterPending.json(), { approvals: [] });

    const rAfterAll = await fetch(`${base}/mission/api/approvals?state=all`);
    const bodyAfterAll = (await rAfterAll.json()) as { approvals: Array<{ request_id: string; state: string; decided_by?: string }> };
    assert.deepEqual(
      bodyAfterAll.approvals.map((a) => [a.request_id, a.state, a.decided_by ?? null]),
      [
        ["a-new", "denied", "human:cheng"],
        ["a-old", "expired", null],
      ],
    );
  } finally {
    await new Promise((r) => srv.close(r));
  }
});
