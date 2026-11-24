// T125: GET /mission/api/machines tests (online, offline, quarantined, with and without a task, overlord first then host).

import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { KanbanProjection } from "../kanban/project.ts";
import { createOps } from "./index.ts";

const NOW = Date.parse("2026-11-24T12:00:00Z");
const iso = (deltaMs: number) => new Date(NOW + deltaMs).toISOString();

function ev(kind: string, payload: Record<string, unknown>, seq: number, ts = iso(-5_000)) {
  return { seq, event_id: `e-${seq}`, kind, ts, payload };
}

test("GET /mission/api/machines joins fleet.status nodes + overlord with kanban current task, sorted overlord first then host", async () => {
  const kanban = new KanbanProjection({ now: () => NOW, heartbeatTimeoutMs: 30_000 });
  kanban.rebuild([
    ev("task_assigned", { task_id: "t-1", mission_id: "M1", title: "Watch gate", assignee: "minion:n-win" }, 1, iso(-20_000)),
    ev("task_claimed", { task_id: "t-1", run_id: "r-1", claimed_by: "n-win" }, 2, iso(-15_000)),
    ev("pane_opened", { task_id: "t-1", pane_id: "pane-1" }, 3, iso(-12_000)),
    ev("task_progress", { task_id: "t-1", text: "reading arrivals board" }, 4, iso(-5_000)),
  ]);

  const ops = createOps({
    now: () => NOW,
    kanban,
    chat: {} as never,
    fleetStatus: async () => ({
      role: "overlord",
      state: "active",
      outbox_depth: 0,
      degraded: [],
      nodes: [
        {
          node_id: "n-quar",
          host: "alpha-box",
          os: "linux",
          state: "quarantined",
          last_seen: iso(-2_000),
        },
        {
          node_id: "n-win",
          host: "win-host",
          os: "windows",
          state: "active",
          last_seen: iso(-10_000),
          outbox_depth: 2,
        },
        {
          node_id: "n-off",
          host: "beta-box",
          os: "linux",
          state: "active",
          last_seen: iso(-90_000),
        },
      ],
      health: [
        {
          node_id: "n-win",
          state: "healthy",
          last_seen: iso(-5_000),
          missed: 0,
          info: { core_version: "0.1.0", aux_version: "0.1.0", restarts: 0, probation: false },
        },
        {
          node_id: "n-off",
          state: "unhealthy",
          last_seen: iso(-90_000),
          missed: 6,
          info: { core_version: "0.1.0", aux_version: "", restarts: 1, probation: false },
        },
      ],
    }),
  });

  const srv = http.createServer(async (req, res) => {
    if (await ops.http(req, res)) return;
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try {
    const res = await fetch(`${base}/mission/api/machines`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { machines: Array<Record<string, unknown>> };
    assert.equal(body.machines.length, 4);

    // Order: overlord first, then sorted by host (alpha-box, beta-box, win-host).
    assert.deepEqual(
      body.machines.map((m) => [m.role, m.host]),
      [
        ["overlord", body.machines[0].host],
        ["minion", "alpha-box"],
        ["minion", "beta-box"],
        ["minion", "win-host"],
      ],
    );

    const [overlord, quar, off, win] = body.machines;
    assert.equal(overlord.role, "overlord");
    assert.equal(overlord.state, "active");
    assert.equal(overlord.online, true);
    assert.deepEqual(overlord.degraded, []);

    assert.equal(quar.node_id, "n-quar");
    assert.equal(quar.state, "quarantined");
    assert.equal(quar.online, false);
    assert.equal(quar.current, undefined);

    assert.equal(off.node_id, "n-off");
    assert.equal(off.state, "active");
    assert.equal(off.online, false);
    assert.equal(off.heartbeat_age_ms, 90_000);
    assert.deepEqual(off.degraded, [{ what: "heartbeat", detail: "6 missed heartbeats" }]);
    assert.equal(off.current, undefined);

    assert.equal(win.node_id, "n-win");
    assert.equal(win.os, "windows");
    assert.equal(win.state, "active");
    assert.equal(win.online, true);
    assert.equal(win.heartbeat_age_ms, 5_000);
    assert.equal(win.outbox_depth, 2);
    assert.deepEqual(win.degraded, []);
    assert.deepEqual(win.current, {
      mission_id: "M1",
      task_id: "t-1",
      progress: "reading arrivals board",
      pane_id: "pane-1",
    });
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test("GET /mission/api/machines ignores Go zero last_seen and handles empty nodes", async () => {
  const kanban = new KanbanProjection({ now: () => NOW });
  const ops = createOps({
    now: () => NOW,
    kanban,
    chat: {} as never,
    fleetStatus: async () => ({
      role: "overlord",
      state: "active",
      node_id: "ov-1",
      host: "ov-host",
      os: "linux",
      degraded: [{ what: "policy", detail: "no bundle" }],
      nodes: [
        {
          node_id: "n-pend",
          host: "new-box",
          os: "linux",
          state: "pending",
          last_seen: "0001-01-01T00:00:00Z",
        },
      ],
    }),
  });

  const srv = http.createServer(async (req, res) => {
    if (await ops.http(req, res)) return;
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try {
    const res = await fetch(`${base}/mission/api/machines`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { machines: Array<Record<string, unknown>> };
    assert.equal(body.machines.length, 2);
    assert.equal(body.machines[0].node_id, "ov-1");
    assert.deepEqual(body.machines[0].degraded, [{ what: "policy", detail: "no bundle" }]);
    assert.equal(body.machines[1].node_id, "n-pend");
    assert.equal(body.machines[1].online, false);
    assert.equal(body.machines[1].last_seen, undefined);
    assert.equal(body.machines[1].heartbeat_age_ms, undefined);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});
