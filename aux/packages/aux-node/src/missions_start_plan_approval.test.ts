// R113h (F2): the Start button asks for the same ONE plan approval the chat uses; once approved the run starts with plan_approved and no machine asks again.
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


async function boot(opts: { withChat: boolean }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r113h-ov-"));
  const core = new FakeCore();
  const chatApprovals = createChatApprovals({ runApprovals: null, decide: async () => {} });
  const runTurn = async () => ({
    text: JSON.stringify({
      steps: [{ instruction: "Go to Changi", assignee: "minion:ryzen", app_origin: "https://map.example.test", goal: "See Changi", done_when: "Place readout shows Changi", kind: "watch", every_s: 30, for_min: 10 }],
    }),
  });
  const h = (await startMissions({
    core: null,
    missionsCore: core,
    stateDir: dir,
    configDir: dir,
    pollMs: 60_000,
    abilitiesTimeoutMs: 20,
    runTurn: runTurn as never,
    ...(opts.withChat ? { chatApprovals } : {}),
    onError: () => {},
  })) as MissionsHandle;
  const created = (await h.web.createMission({ text: "track aircraft at Changi", fields: { systems: ["https://map.example.test"] } }, "human:cheng")) as { mission: { mission_id: string } };
  const id = created.mission.mission_id;
  for (let i = 0; i < 50; i++) {
    const m = (h.web.getPlan(id) as { mission: { state: string } } | null)?.mission;
    if (m?.state === "planned") break;
    await new Promise((r) => setTimeout(r, 10));
  }
  return { dir, core, chatApprovals, h, id };
}
const planCards = (c: ReturnType<typeof createChatApprovals>, id: string) => c.messages().filter((m) => m.approval.kind === "plan" && m.approval.mission_id === id);
const assigned = (core: FakeCore, id: string) => core.ledger.filter((e) => e.kind === "task_assigned" && e.payload.mission_id === id);

test("R113h: Start on a planned mission asks for ONE plan approval, does not run yet; Approve then runs with plan_approved so no machine asks again", async () => {
  const { dir, core, chatApprovals, h, id } = await boot({ withChat: true });
  try {
    assert.equal(planCards(chatApprovals, id).length, 1, "the plan card from planning is there");
    const r = (await h.web.startMission(id, "human:cheng")) as { state: string; task_ids: string[]; awaiting_plan_approval?: boolean };
    assert.equal(r.awaiting_plan_approval, true, "Start answers that the plan waits for the owner's OK");
    assert.equal(r.state, "planned");
    assert.deepEqual(r.task_ids, []);
    assert.equal(assigned(core, id).length, 0, "nothing runs before the plan is approved");
    // pressing Start again does not pile up a second card
    await h.web.startMission(id, "human:cheng");
    const cards = planCards(chatApprovals, id);
    assert.equal(cards.length, 1, "still ONE plan card");
    assert.equal(cards[0]!.approval.state, "pending");
    await chatApprovals.decide(cards[0]!.approval.request_id, "approve", "cheng");
    assert.equal((h.web.getPlan(id) as { mission: { state: string } }).mission.state, "running");
    const ev = assigned(core, id);
    assert.equal(ev.length, 1);
    assert.equal(JSON.parse(String(ev[0]!.payload.body)).plan_approved, true, "the task carries plan_approved");
  } finally {
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R113h: Start posts the plan card when none is waiting (e.g. the old one was decided)", async () => {
  const { dir, core, chatApprovals, h, id } = await boot({ withChat: true });
  try {
    const first = planCards(chatApprovals, id)[0]!;
    chatApprovals.cancel(first.approval.request_id);
    assert.equal(planCards(chatApprovals, id).filter((m) => m.approval.state === "pending").length, 0);
    const r = (await h.web.startMission(id, "human:cheng")) as { awaiting_plan_approval?: boolean };
    assert.equal(r.awaiting_plan_approval, true);
    const pending = planCards(chatApprovals, id).filter((m) => m.approval.state === "pending");
    assert.equal(pending.length, 1, "Start posted one new plan card");
    assert.equal(assigned(core, id).length, 0);
  } finally {
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R113h: with no chat to ask in, Start still starts the mission as before", async () => {
  const { dir, core, h, id } = await boot({ withChat: false });
  try {
    const r = (await h.web.startMission(id, "human:cheng")) as { state: string; awaiting_plan_approval?: boolean };
    assert.equal(r.awaiting_plan_approval, undefined);
    assert.equal(r.state, "running");
    assert.equal(assigned(core, id).length, 1);
  } finally {
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
