// R112c: overlord startMissions posts one plain plan approval message in Agent Chat; Approve starts with plan_approved, Change re-plans, Cancel archives.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createChatApprovals } from "../../mission/src/assist/approvals.ts";
import { startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";

class FakeCore implements MissionsCorePort {
  ledger: Array<{ seq: number; event_id: string; kind: string; ts: string; payload: Record<string, unknown> }> = [];
  createdTasks: Array<Record<string, unknown>> = [];
  private seq = 0;

  async hello() {
    return { role: "overlord", node_id: "ov-1" };
  }
  async call<T>(method: string, params?: unknown): Promise<T> {
    if (method === "fleet.status") {
      return { node_id: "ov-1", nodes: [{ node_id: "ryzen", status: "online", capabilities: ["web"] }] } as T;
    }
    if (method === "fleet.send") return { msg_id: "m-1" } as T;
    if (method === "fleet.tasks.create") {
      const p = params as Record<string, unknown>;
      this.createdTasks.push(p);
      return { task: { task_id: `t-${this.createdTasks.length}` }, created: true } as T;
    }
    if (method === "ledger.append") {
      const events = (params as { events: Array<{ kind: string; payload: Record<string, unknown> }> }).events;
      return (await this.ledgerAppend(events)) as T;
    }
    throw new Error(`unexpected ${method}`);
  }
  subscribe() {
    return () => {};
  }
  async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
    return events.map((e) => {
      const seq = ++this.seq;
      const ev = { seq, event_id: `ev-${seq}`, kind: e.kind, ts: new Date().toISOString(), payload: (e.payload ?? {}) as Record<string, unknown> };
      this.ledger.push(ev);
      return { event_id: ev.event_id, seq, hash: "h" };
    });
  }
  async ledgerRead(fromSeq: number) {
    return { events: this.ledger.filter((e) => e.seq > fromSeq), next_seq: this.seq };
  }
}

test("R112c: createMission posts one plan approval message; Change re-plans; Approve starts with plan_approved; Cancel archives", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r112c-ov-"));
  const core = new FakeCore();
  const chatApprovals = createChatApprovals({ runApprovals: null, decide: async () => {} });
  const prompts: string[] = [];
  let rev = 0;
  const runTurn = async (req: { prompt: string }) => {
    prompts.push(req.prompt);
    rev++;
    return {
      text: JSON.stringify({
        steps: [
          {
            instruction: rev === 1 ? "Go to Changi" : "Go to Changi and watch 5 min",
            assignee: "minion:ryzen",
            app_origin: "https://map.example.test",
            goal: "See Changi",
            done_when: "Place readout shows Changi",
            kind: "watch",
            every_s: 30,
            for_min: rev === 1 ? 10 : 5,
          },
        ],
      }),
    };
  };

  const errors: unknown[] = [];
  const h = (await startMissions({
    core: null,
    missionsCore: core,
    stateDir: dir,
    configDir: dir,
    pollMs: 60_000,
    abilitiesTimeoutMs: 20, // the fake minion never answers the skills question; planning must not wait the full default for it
    runTurn: runTurn as never,
    chatApprovals,
    onError: (e) => errors.push(e),
  })) as MissionsHandle;

  try {
    const created = (await h.web.createMission({ text: "track aircraft at Changi", fields: { systems: ["https://map.example.test"] } }, "human:cheng")) as { mission: { mission_id: string } };
    assert.ok(created.mission?.mission_id, "mission created");
    const id = created.mission.mission_id;

    // Wait for async planMission -> postPlan
    for (let i = 0; i < 30; i++) {
      if (chatApprovals.messages().some((m) => m.approval.kind === "plan" && m.approval.mission_id === id)) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    const msgs1 = chatApprovals.messages().filter((m) => m.approval.mission_id === id);
    assert.ok(msgs1.length === 1, `expected 1 plan message, got ${msgs1.length}; prompts=${prompts.length} errors=${errors.map(String).join(";")} plan=${JSON.stringify(h.web.getPlan(id))}`);
    assert.equal(msgs1[0]!.approval.state, "pending");
    // R161 (changed on purpose): the card is one short line per step; a watch says how long, the "every 30 s" detail is not in the card
    assert.match(msgs1[0]!.text, /^Step 1: Go to Changi for 10 min$/m);
    assert.doesNotMatch(msgs1[0]!.text, /every 30 s|Done when|Machine:/);

    // Change with owner's words -> re-plans and posts r2
    await chatApprovals.decide(msgs1[0]!.approval.request_id, "change", "cheng", "Watch for 5 minutes instead");
    const msgs2 = chatApprovals.messages().filter((m) => m.approval.mission_id === id);
    assert.equal(msgs2.length, 2);
    assert.equal(msgs2[0]!.approval.state, "changed");
    assert.equal(msgs2[1]!.approval.state, "pending");
    assert.match(msgs2[1]!.text, /for 5 min/);
    assert.match(prompts[1]!, /Watch for 5 minutes instead/);

    // Approve -> starts mission with plan_approved: true
    await chatApprovals.decide(msgs2[1]!.approval.request_id, "approve", "cheng");
    const got = h.web.getPlan(id) as { mission: { state: string } };
    assert.equal(got.mission.state, "running");
    const taskEvents = core.ledger.filter((e) => e.kind === "task_assigned" && e.payload.mission_id === id);
    assert.equal(taskEvents.length, 1);
    const body = JSON.parse(String(taskEvents[0]!.payload.body));
    assert.equal(body.plan_approved, true);

    // Second mission -> Cancel archives it
    const created2 = (await h.web.createMission({ text: "second mission", fields: { systems: ["https://map.example.test"] } }, "human:cheng")) as { mission: { mission_id: string } };
    assert.ok(created2.mission?.mission_id, "second mission created");
    const id2 = created2.mission.mission_id;
    for (let i = 0; i < 30; i++) {
      if (chatApprovals.messages().some((m) => m.approval.kind === "plan" && m.approval.mission_id === id2)) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    const m2 = chatApprovals.messages().find((m) => m.approval.mission_id === id2)!;
    await chatApprovals.decide(m2.approval.request_id, "cancel", "cheng");
    const got2 = h.web.getPlan(id2) as { mission: { archived?: boolean } };
    assert.equal(got2.mission.archived, true);
  } finally {
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
