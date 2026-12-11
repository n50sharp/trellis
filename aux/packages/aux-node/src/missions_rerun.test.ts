// R122 (Kheira v1.0.6; CHANGELOG R122): a done mission is run again from chat (the agent's tool puts a request on the ledger) or from its
// Setting-up page (a save on an ended mission). It is the SAME mission: it keeps its objective, apps and the first run's report; the rerun
// is planned again with the skills the first run saved, starts its own tasks, ends with its own report that says what improved, and both
// reports stay in Agent Chat. Fake app, fake fleet (one online machine), fake planner; nothing names a real app.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { readAssistChatsSync } from "../../mission/src/assist/assist.ts";

import { startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";
import type { FleetDelivery } from "./fleet.ts";

const APP = "https://eye.example.test";
const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "r122-"));

interface Ev {
  seq: number;
  event_id: string;
  kind: string;
  ts: string;
  payload: Record<string, unknown>;
}

class FakeCore implements MissionsCorePort {
  ledger: Ev[] = [];
  readonly role = "overlord";
  readonly nodeId = "overlord-1";
  async hello() {
    return { role: this.role, node_id: this.nodeId };
  }
  async call<T>(method: string, params?: unknown): Promise<T> {
    if (method === "fleet.send") return { msg_id: "msg-1" } as T;
    if (method === "fleet.status")
      return {
        node_id: this.nodeId,
        nodes: [{ node_id: "n1", name: "Laptop", state: "active", scopes: ["view", "work"], capabilities: ["web"], pane_apps: [APP] }],
        health: [{ node_id: "n1", state: "online", info: {} }],
      } as T;
    if (method === "ledger.append") return (await this.ledgerAppend((params as { events: Array<{ kind: string; payload: Record<string, unknown> }> }).events)) as T;
    throw new Error(`unexpected ${method}`);
  }
  subscribe(_kinds: string[], _cb: (d: FleetDelivery) => void) {
    return () => undefined;
  }
  async reply() {}
  async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
    return events.map((e) => {
      const seq = this.ledger.length + 1;
      this.ledger.push({ seq, event_id: `ev-${seq}`, kind: e.kind, ts: "2026-12-05T03:00:00Z", payload: (e.payload ?? {}) as Record<string, unknown> });
      return { event_id: `ev-${seq}`, seq };
    });
  }
  async ledgerRead(from: number, limit: number) {
    return this.ledger.filter((e) => e.seq >= from).slice(0, limit);
  }
}

const stepOf = (way: unknown) => ({
  instruction: "Show the ships layer",
  goal: "Ships show on the map",
  done_when: "The Ships switch says ON",
  kind: "once",
  way_hint: way,
  assignee: "minion:n1",
  app_origin: APP,
  criterion_refs: [1],
});

async function getBoard(h: MissionsHandle, missionId: string): Promise<{ report?: { run?: number; improved?: string }; reports?: Array<{ run?: number }> }> {
  return new Promise((resolve, reject) => {
    const req = Object.assign(new http.IncomingMessage(null as never), { method: "GET", url: `/mission/api/${missionId}/kanban`, headers: { "trellis-login": "owner" } });
    const chunks: Buffer[] = [];
    const res = {
      statusCode: 200,
      writeHead(code: number) {
        this.statusCode = code;
      },
      write(c: Buffer | string) {
        chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      },
      end(c?: Buffer | string) {
        if (c) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      },
      setHeader() {},
    };
    void h.http!(req, res as never).then((done) => done || reject(new Error("kanban route not served")));
  });
}

const until = async (f: () => boolean, what: string): Promise<void> => {
  for (let i = 0; i < 300; i++) {
    if (f()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`timed out waiting for ${what}`);
};

async function rig() {
  const core = new FakeCore();
  const stateDir = tmp();
  const prompts: string[] = [];
  const saved: Array<{ name: string; inputs: string[]; goal: string; status: "working" | "not_working" | "untested" }> = [];
  let planReply = JSON.stringify({ steps: [stepOf("agent")] });
  const h = (await startMissions({
    core: null,
    missionsCore: core,
    stateDir,
    configDir: tmp(),
    pollMs: 60_000,
    abilitiesTimeoutMs: 500,
    minionSkills: (async () => ({ skills: [...saved] })) as never,
    runTurn: (async (req: { prompt: string }) => {
      if (/overlord planner/.test(req.prompt)) {
        prompts.push(req.prompt);
        return { text: planReply };
      }
      return { text: "{}" };
    }) as never,
    appHost: { open: async () => ({ pane_id: "p1" }), close: async () => {} } as never,
  })) as MissionsHandle;
  const said = (id: string): string[] => {
    try {
      const hist = readAssistChatsSync(stateDir); // R200 F9: one file per chat under assist-chats/
      return (hist[`assist-mission-${id}`] ?? []).map((m) => m.text);
    } catch {
      return [];
    }
  };
  return { core, h, prompts, saved, said, setPlan: (r: string) => (planReply = r) };
}

/** run one whole run of a planned mission: start it, the task ends with these step results, the mission is done */
async function runToDone(r: Awaited<ReturnType<typeof rig>>, id: string, stepResults: unknown[]): Promise<string> {
  const started = await r.h.web!.startMission(id, "human:owner");
  const task_id = started.task_ids[0]!;
  await r.core.ledgerAppend([
    { kind: "task_result", payload: { task_id, run_id: `run-${task_id}`, mission_id: id, outcome: "done", text: "All steps done.", step_results: stepResults } },
    { kind: "mission_state_change", payload: { mission_id: id, from: "running", to: "judging", by: "overlord" } },
    { kind: "mission_goal_confirmed", payload: { mission_id: id, judgement_id: `j-${task_id}`, note: "all goals met", outcome: "done", by: "overlord" } },
    { kind: "mission_state_change", payload: { mission_id: id, from: "judging", to: "done", by: "overlord" } },
  ]);
  await r.h.poll();
  await r.h.poll();
  return task_id;
}

test("a done mission rerun from chat plans with the skills its first run saved; the second report names what improved; both reports stay", async () => {
  const r = await rig();
  try {
    const created = (await r.h.web!.createMission({ text: "Show ships on the eye map", fields: { objective: "Show ships on the eye map", apps: [APP] } } as never, "human:owner")) as { mission: { mission_id: string } };
    const id = created.mission.mission_id;
    await until(() => r.h.web!.getPlan(id)?.mission.state === "planned", "the first plan");
    assert.doesNotMatch(r.prompts[0]!, /"Show ships" \[learned skill\]/);

    // run 1: the agent worked the step out live and it became a skill
    const t1 = await runToDone(r, id, [{ step: 1, instruction: "Show the ships layer", way: "agent", tried: ["agent"], confirmed: true, evidence: "Ships: ON", secs: 90, learned: "Show ships" }]);
    assert.equal(r.h.web!.getPlan(id)!.mission.state, "done");
    const first = r.h.chat!.list(id).filter((m) => m.msg_id === `report:${id}`);
    assert.equal(first.length, 1);
    assert.match(first[0]!.text, /Saved as a skill: Show ships/);
    assert.doesNotMatch(first[0]!.text, /Since the last run/);

    // the learning service now holds the skill (a working one: proven in the run)
    r.saved.push({ name: "Show ships", inputs: [], goal: "The Ships switch says ON", status: "working" });

    // the owner says "run mission X again": the agent's tool puts one request on the ledger; the overlord sets the same mission up again
    r.setPlan(JSON.stringify({ steps: [stepOf({ skill: "Show ships", inputs: {} })] }));
    await r.core.ledgerAppend([{ kind: "mission_rerun_requested", payload: { request_id: "rr-1", mission: "Show ships on the eye map", by: "overlord" } }]);
    await r.h.poll();
    await until(() => r.prompts.length === 2 && r.h.web!.getPlan(id)?.mission.state === "planned", "the rerun's plan");
    assert.equal(r.h.web!.listMissions().length, 1, "no duplicate mission");
    assert.equal(r.h.web!.getPlan(id)!.mission.objective, "Show ships on the eye map", "it keeps its objective");
    assert.match(r.prompts[1]!, /"Show ships" \[learned skill\]/, "the second plan uses the skill the first run saved");
    assert.match(r.prompts[1]!, /ran before and is being run again/);
    assert.deepEqual((r.h.web!.getPlan(id)!.plan!.steps[0] as { way_hint?: unknown }).way_hint, { skill: "Show ships", inputs: {} });

    // asking again for the same request (a restart replays the ledger) does not set it up a second time
    await r.h.poll();
    assert.equal(r.prompts.length, 2);

    // run 2 starts its OWN task, the step is done by the skill, the report says what improved
    const t2 = await runToDone(r, id, [{ step: 1, instruction: "Show the ships layer", way: "skill", tried: ["skill"], confirmed: true, evidence: "Ships: ON", secs: 8, skill: "Show ships" }]);
    assert.notEqual(t2, t1, "a new task, not the first run's");
    const reports = r.h.chat!.list(id).filter((m) => m.msg_id.startsWith("report:"));
    assert.deepEqual(reports.map((m) => m.msg_id), [`report:${id}`, `report:${id}:2`], "both run reports stay");
    const second = reports[1]!.text;
    assert.match(second, /Mission report \(done, run 2\)/);
    assert.match(second, /Since the last run: 1 of 1 steps ran by a skill \(before: 0 of 1\)\. It took 0:08, which is 1:22 faster than the 1:30 before\./);

    const board = await getBoard(r.h, id);
    assert.equal(board.report?.run, 2, "the card shows the latest run");
    assert.deepEqual(board.reports?.map((x) => x.run ?? 1), [1, 2]);
  } finally {
    await r.h.close();
  }
});

test("Setting-up an ended mission and saving sets it up again (the same mission, planned again); a running mission is refused", async () => {
  const r = await rig();
  try {
    const created = (await r.h.web!.createMission({ text: "Show ships", fields: { objective: "Show ships", apps: [APP] } } as never, "human:owner")) as { mission: { mission_id: string } };
    const id = created.mission.mission_id;
    await until(() => r.h.web!.getPlan(id)?.mission.state === "planned", "the first plan");
    await assert.rejects(() => r.h.web!.rerunMission!(id, "human:owner"), /only a finished or stopped mission/);
    await runToDone(r, id, [{ step: 1, instruction: "Show the ships layer", way: "agent", tried: ["agent"], confirmed: true, evidence: "ok", secs: 30 }]);
    const edited = await r.h.web!.updateMission!(id, { fields: { objective: "Show ships at night" } } as never, "human:owner");
    assert.equal(edited.mission.mission_id, id);
    await until(() => r.prompts.length === 2 && r.h.web!.getPlan(id)?.mission.state === "planned", "the plan made again");
    assert.match(r.prompts[1]!, /Show ships at night/);
    assert.equal(r.h.web!.listMissions().length, 1);
  } finally {
    await r.h.close();
  }
});

test("a rerun request for a mission that is not ended, or that no mission is called, is told in that mission's chat or ignored; nothing is set up", async () => {
  const r = await rig();
  try {
    const created = (await r.h.web!.createMission({ text: "Show ships", name: "Ship view", fields: { objective: "Show ships", apps: [APP] } } as never, "human:owner")) as { mission: { mission_id: string } };
    const id = created.mission.mission_id;
    await until(() => r.h.web!.getPlan(id)?.mission.state === "planned", "the first plan");
    await r.core.ledgerAppend([
      { kind: "mission_rerun_requested", payload: { request_id: "rr-a", mission: "Ship view", by: "overlord" } },
      { kind: "mission_rerun_requested", payload: { request_id: "rr-b", mission: "No such mission", by: "overlord" } },
    ]);
    await r.h.poll();
    assert.equal(r.prompts.length, 1, "nothing was planned again");
    assert.equal(r.h.web!.getPlan(id)!.mission.state, "planned");
    await until(() => r.said(id).some((t) => /"Ship view" again: it is not finished/.test(t)), "the plain refusal in the mission's chat");
  } finally {
    await r.h.close();
  }
});
