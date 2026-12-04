// R112f: an ended mission (done, stopped, failed) gets one plain report in Agent Chat and on its board card.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";
import type { FleetDelivery } from "./fleet.ts";

async function getBoard(h: MissionsHandle, missionId: string): Promise<{ report?: { steps: unknown[]; pictures: unknown[]; met: boolean } }> {
  return new Promise((resolve, reject) => {
    const req = Object.assign(new http.IncomingMessage(null as never), {
      method: "GET",
      url: `/mission/api/${missionId}/kanban`,
      headers: { "trellis-login": "owner" },
    });
    const chunks: Buffer[] = [];
    const res = {
      statusCode: 200,
      writeHead(code: number) { this.statusCode = code; },
      write(c: Buffer | string) { chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)); },
      end(c?: Buffer | string) {
        if (c) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      },
      setHeader() {},
    };
    void h.http!(req, res as never).then((done) => done || reject(new Error("kanban route not served")));
  });
}

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "r112f-"));
}

interface Ev {
  seq: number;
  event_id: string;
  kind: string;
  ts: string;
  payload: Record<string, unknown>;
}

class FakeCore implements MissionsCorePort {
  ledger: Ev[] = [];
  calls: Array<{ method: string; params: unknown }> = [];
  subscribers: Array<{ kinds: string[]; cb: (d: FleetDelivery) => void }> = [];
  readonly role = "overlord";
  readonly nodeId = "overlord-1";
  async hello() {
    return { role: this.role, node_id: this.nodeId };
  }
  async call<T>(method: string, params?: unknown): Promise<T> {
    this.calls.push({ method, params });
    if (method === "fleet.send") return { msg_id: "msg-1" } as T;
    if (method === "fleet.status") return { node_id: this.nodeId, nodes: [] } as T;
    if (method === "ledger.append") {
      const events = (params as { events: Array<{ kind: string; payload: Record<string, unknown> }> }).events;
      return (await this.ledgerAppend(events)) as T;
    }
    throw new Error(`unexpected ${method}`);
  }
  subscribe(kinds: string[], cb: (d: FleetDelivery) => void) {
    const sub = { kinds, cb };
    this.subscribers.push(sub);
    return () => {
      const idx = this.subscribers.indexOf(sub);
      if (idx >= 0) this.subscribers.splice(idx, 1);
    };
  }
  emit(d: FleetDelivery) {
    for (const sub of this.subscribers) {
      if (sub.kinds.includes(d.envelope.kind)) sub.cb(d);
    }
  }
  async reply() {}
  async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
    return events.map((e) => {
      const seq = this.ledger.length + 1;
      const ev: Ev = {
        seq,
        event_id: `ev-${seq}`,
        kind: e.kind,
        ts: "2026-12-05T03:00:00Z",
        payload: (e.payload ?? {}) as Record<string, unknown>,
      };
      this.ledger.push(ev);
      return { event_id: ev.event_id, seq };
    });
  }
  async ledgerRead(from: number, limit: number) {
    return this.ledger.filter((e) => e.seq >= from).slice(0, limit);
  }
}

test("an ended mission gets one plain report in chat and on its card with steps, ways, targets with times and pictures", async () => {
  const core = new FakeCore();
  const h = (await startMissions({
    core: null,
    missionsCore: core,
    stateDir: tmp(),
    configDir: tmp(),
    pollMs: 60_000,
    appHost: { open: async () => ({ pane_id: "p1" }), close: async () => {} } as never,
  })) as MissionsHandle;
  try {
    const created = (await h.web!.createMission({
      text: "Track any aircraft leaving Changi airport for 10 mins",
      objective: "Track any aircraft leaving Changi airport for 10 mins",
    }, "human:cheng")) as { mission: { mission_id: string } };
    const id = created.mission.mission_id;

    await core.ledgerAppend([
      { kind: "mission_state_change", payload: { mission_id: id, from: "draft", to: "planned", by: "overlord" } },
      { kind: "mission_state_change", payload: { mission_id: id, from: "planned", to: "running", by: "overlord" } },
      { kind: "task_assigned", payload: { task_id: "t1", mission_id: id, assignee: "minion:n1", title: "Run plan", idempotency_key: "k1" } },
      {
        kind: "task_result",
        payload: {
          task_id: "t1",
          run_id: "r1",
          mission_id: id,
          outcome: "done",
          text: "All steps done.",
          step_results: [
            { step: 1, instruction: "Go to Changi Airport", way: "skill", tried: ["skill"], confirmed: true, evidence: "Changi Airport" },
            {
              step: 2,
              instruction: "Follow aircraft for 10 min",
              way: "agent",
              tried: ["agent"],
              confirmed: true,
              evidence: "following SQ21",
              watch: {
                checks: 21,
                lines: ["Check 1 (0:00 of 10:00): following UAL12"],
                pictures: [
                  { at_s: 0, why: "start", ref: "sha256:startpic" },
                  { at_s: 600, why: "end", ref: "sha256:endpic" },
                ],
                ended: "time",
                target: "SQ21",
                targets: [
                  { target: "UAL12", from_s: 0, to_s: 300, summary: "climbing FL120" },
                  { target: "SQ21", from_s: 330, to_s: 600, summary: "climbing FL180" },
                ],
              },
            },
          ],
        },
      },
      { kind: "mission_state_change", payload: { mission_id: id, from: "running", to: "judging", by: "overlord" } },
      { kind: "mission_goal_confirmed", payload: { mission_id: id, judgement_id: "j1", note: "all goals met", outcome: "done", by: "overlord" } },
      { kind: "mission_state_change", payload: { mission_id: id, from: "judging", to: "done", by: "overlord" } },
    ]);

    await h.poll();
    await h.poll(); // second poll must not duplicate the report

    const msgs = h.chat!.list(id).filter((m) => m.msg_id === `report:${id}`);
    assert.equal(msgs.length, 1, "exactly one report posted in Agent Chat");
    const text = msgs[0]!.text;
    assert.match(text, /Track any aircraft leaving Changi/);
    assert.match(text, /Objective met/);
    assert.match(text, /Go to Changi Airport/);
    assert.match(text, /skill/);
    assert.match(text, /UAL12.*0:00.*5:00/);
    assert.match(text, /SQ21.*5:30.*10:00/);
    assert.match(text, /sha256:startpic/);
    assert.match(text, /sha256:endpic/);

    const board = await getBoard(h, id);
    assert.ok(board.report, "report kept on the mission's board card");
    assert.equal(board.report!.steps.length, 2);
    assert.equal(board.report!.pictures.length, 2);
  } finally {
    await h.close();
  }
});

test("a stopped mission also gets one plain report in chat and on its board card", async () => {
  const core = new FakeCore();
  const h = (await startMissions({
    core: null,
    missionsCore: core,
    stateDir: tmp(),
    configDir: tmp(),
    pollMs: 60_000,
    appHost: { open: async () => ({ pane_id: "p1" }), close: async () => {} } as never,
  })) as MissionsHandle;
  try {
    const created = (await h.web!.createMission({
      text: "Watch the map",
      objective: "Watch the map",
    }, "human:cheng")) as { mission: { mission_id: string } };
    const id = created.mission.mission_id;

    await core.ledgerAppend([
      { kind: "mission_state_change", payload: { mission_id: id, from: "draft", to: "planned", by: "overlord" } },
      { kind: "mission_state_change", payload: { mission_id: id, from: "planned", to: "running", by: "overlord" } },
      { kind: "task_assigned", payload: { task_id: "t1", mission_id: id, assignee: "minion:n1", title: "Watch", idempotency_key: "k1" } },
      {
        kind: "task_blocked",
        payload: {
          task_id: "t1",
          run_id: "r1",
          mission_id: id,
          block_reason: "owner_stopped",
          detail: "Stopped by the owner while watching",
          step_results: [
            { step: 1, instruction: "Watch the map", way: "agent", tried: ["agent"], confirmed: false, evidence: "stopped at 0:30" },
          ],
        },
      },
    ]);
    await h.poll();
    await h.web!.archiveMission!(id, "human:cheng");
    await h.poll();

    const msgs = h.chat!.list(id).filter((m) => m.msg_id === `report:${id}`);
    assert.equal(msgs.length, 1, "stopped mission gets one report in chat");
    assert.match(msgs[0]!.text, /stopped/i);
    assert.match(msgs[0]!.text, /Watch the map/);
    const board = await getBoard(h, id);
    assert.ok(board.report, "stopped mission keeps report on board");
    assert.equal(board.report!.met, false);
  } finally {
    await h.close();
  }
});

test("cross-node path: captures step_results from fleet.subscribe task.result when ledger task_result has none", async () => {
  const core = new FakeCore();
  const h = (await startMissions({
    core: null,
    missionsCore: core,
    stateDir: tmp(),
    configDir: tmp(),
    pollMs: 60_000,
    appHost: { open: async () => ({ pane_id: "p1" }), close: async () => {} } as never,
  })) as MissionsHandle;
  try {
    const created = (await h.web!.createMission({
      text: "Track any aircraft leaving Changi airport for 10 mins",
      objective: "Track any aircraft leaving Changi airport for 10 mins",
    }, "human:cheng")) as { mission: { mission_id: string } };
    const id = created.mission.mission_id;

    await core.ledgerAppend([
      { kind: "mission_state_change", payload: { mission_id: id, from: "draft", to: "planned", by: "overlord" } },
      { kind: "mission_state_change", payload: { mission_id: id, from: "planned", to: "running", by: "overlord" } },
      { kind: "task_assigned", payload: { task_id: "t1", mission_id: id, assignee: "minion:n1", title: "Run plan", idempotency_key: "k1" } },
    ]);
    await h.poll();

    core.emit({
      from: "n1",
      envelope: {
        kind: "task.result",
        sender: "n1",
        payload: {
          task_id: "t1",
          run_id: "r1",
          mission_id: id,
          outcome: "done",
          text: "All steps done.",
          step_results: [
            { step: 1, instruction: "Go to Changi Airport", way: "skill", tried: ["skill"], confirmed: true, evidence: "Changi Airport" },
            {
              step: 2,
              instruction: "Follow aircraft for 10 min",
              way: "agent",
              tried: ["agent"],
              confirmed: true,
              evidence: "following SQ21",
              watch: {
                checks: 21,
                lines: ["Check 1 (0:00 of 10:00): following UAL12"],
                pictures: [
                  { at_s: 0, why: "start", ref: "sha256:startpic" },
                  { at_s: 600, why: "end", ref: "sha256:endpic" },
                ],
                ended: "time",
                target: "SQ21",
                targets: [
                  { target: "UAL12", from_s: 0, to_s: 300, summary: "climbing FL120" },
                  { target: "SQ21", from_s: 330, to_s: 600, summary: "climbing FL180" },
                ],
              },
            },
          ],
        },
      },
    });
    await new Promise((r) => setTimeout(r, 0));

    assert.ok(
      core.ledger.some((e) => e.kind === "mission_step_results" && e.payload.mission_id === id && e.payload.task_id === "t1"),
      "mission_step_results persisted to ledger from fleet.subscribe delivery",
    );

    // consumeTaskEvent strips step_results when writing task_result to the overlord ledger.
    await core.ledgerAppend([
      {
        kind: "task_result",
        payload: {
          task_id: "t1",
          run_id: "r1",
          mission_id: id,
          outcome: "done",
          text: "All steps done.",
        },
      },
      { kind: "mission_state_change", payload: { mission_id: id, from: "running", to: "judging", by: "overlord" } },
      { kind: "mission_goal_confirmed", payload: { mission_id: id, judgement_id: "j1", note: "all goals met", outcome: "done", by: "overlord" } },
      { kind: "mission_state_change", payload: { mission_id: id, from: "judging", to: "done", by: "overlord" } },
    ]);

    await h.poll();

    const msgs = h.chat!.list(id).filter((m) => m.msg_id === `report:${id}`);
    assert.equal(msgs.length, 1, "exactly one report posted in Agent Chat");
    const text = msgs[0]!.text;
    assert.match(text, /Objective met/);
    assert.match(text, /Go to Changi Airport/);
    assert.match(text, /skill/);
    assert.match(text, /agent/);
    assert.match(text, /UAL12.*0:00.*5:00.*climbing FL120/);
    assert.match(text, /SQ21.*5:30.*10:00.*climbing FL180/);
    assert.match(text, /sha256:startpic/);
    assert.match(text, /sha256:endpic/);

    const board = await getBoard(h, id);
    assert.ok(board.report, "report kept on the mission's board card");
    assert.equal(board.report!.steps.length, 2);
    assert.equal(board.report!.pictures.length, 2);
    const steps = board.report!.steps as Array<{ way?: string; targets?: Array<{ target: string; from_s: number; to_s: number; summary: string }> }>;
    assert.equal(steps[0]!.way, "skill");
    assert.equal(steps[1]!.way, "agent");
    assert.deepEqual(
      steps[1]!.targets?.map((t) => ({ target: t.target, from_s: t.from_s, to_s: t.to_s, summary: t.summary })),
      [
        { target: "UAL12", from_s: 0, to_s: 300, summary: "climbing FL120" },
        { target: "SQ21", from_s: 330, to_s: 600, summary: "climbing FL180" },
      ],
    );
  } finally {
    await h.close();
  }
});

test("local runner path: captures step_results via runner.sender when ledger task_result has none", async () => {
  const core = new FakeCore();
  const h = (await startMissions({
    core: null,
    missionsCore: core,
    stateDir: tmp(),
    configDir: tmp(),
    pollMs: 60_000,
    appHost: { open: async () => ({ pane_id: "p1" }), close: async () => {} } as never,
  })) as MissionsHandle;
  try {
    assert.ok(h.runner, "local runner is exposed");
    const created = (await h.web!.createMission({
      text: "Open local app and watch",
      objective: "Open local app and watch",
    }, "human:cheng")) as { mission: { mission_id: string } };
    const id = created.mission.mission_id;

    await core.ledgerAppend([
      { kind: "mission_state_change", payload: { mission_id: id, from: "draft", to: "planned", by: "overlord" } },
      { kind: "mission_state_change", payload: { mission_id: id, from: "planned", to: "running", by: "overlord" } },
      { kind: "task_assigned", payload: { task_id: "t1", mission_id: id, assignee: "overlord-1", title: "Run local", idempotency_key: "k1" } },
    ]);

    const sender = h.runner!.sender({ send: async () => ({ msg_id: "self" }) });
    await sender.send("task.result", {
      task_id: "t1",
      run_id: "r1",
      mission_id: id,
      outcome: "done",
      text: "Local steps done.",
      step_results: [
        { step: 1, instruction: "Open local app", way: "skill", tried: ["skill"], confirmed: true, evidence: "opened" },
        {
          step: 2,
          instruction: "Watch local pane",
          way: "agent",
          tried: ["agent"],
          confirmed: true,
          evidence: "watched",
          watch: {
            checks: 3,
            lines: ["Check 1"],
            pictures: [{ at_s: 0, why: "start", ref: "sha256:localpic" }],
            ended: "time",
            target: "LOCAL1",
            targets: [{ target: "LOCAL1", from_s: 0, to_s: 60, summary: "steady" }],
          },
        },
      ],
    });
    await new Promise((r) => setTimeout(r, 0));

    assert.ok(
      core.ledger.some((e) => e.kind === "mission_step_results" && e.payload.mission_id === id && e.payload.task_id === "t1"),
      "mission_step_results persisted to ledger from local runner.sender",
    );

    await core.ledgerAppend([
      {
        kind: "task_result",
        payload: {
          task_id: "t1",
          run_id: "r1",
          mission_id: id,
          outcome: "done",
          text: "Local steps done.",
        },
      },
      { kind: "mission_state_change", payload: { mission_id: id, from: "running", to: "judging", by: "overlord" } },
      { kind: "mission_goal_confirmed", payload: { mission_id: id, judgement_id: "j1", note: "all goals met", outcome: "done", by: "overlord" } },
      { kind: "mission_state_change", payload: { mission_id: id, from: "judging", to: "done", by: "overlord" } },
    ]);

    await h.poll();

    const msgs = h.chat!.list(id).filter((m) => m.msg_id === `report:${id}`);
    assert.equal(msgs.length, 1, "exactly one report posted in Agent Chat");
    const text = msgs[0]!.text;
    assert.match(text, /Objective met/);
    assert.match(text, /Open local app/);
    assert.match(text, /skill/);
    assert.match(text, /Watch local pane/);
    assert.match(text, /agent/);
    assert.match(text, /LOCAL1.*0:00.*1:00.*steady/);
    assert.match(text, /sha256:localpic/);

    const board = await getBoard(h, id);
    assert.ok(board.report, "report kept on the mission's board card");
    assert.equal(board.report!.steps.length, 2);
    assert.equal(board.report!.pictures.length, 1);
  } finally {
    await h.close();
  }
});
