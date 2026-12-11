// v1012 follow-ups: (a) a bare Stop with no `to` ends the main machine's running task; (b) plan cards name machines (create and re-plan).
// R145 (Ryzen v1.0.11, missions m-01M9656T7BKD2ENJMNCE6MF6H0 and m-01M966Y9DYFVBVE8RGV06FW520): a mission run on the main machine
// (assignee minion:<the overlord's own node>, fleet.ts selfRunner) stayed `claimed` for its whole run, posted no "Step n of m:" line,
// and the chat's Stop to it was refused (E_CONFLICT "... is claimed"). Cause: missions.ts built the overlord's mission runner with a
// no-op progress sender. Here the real overlord wiring runs one: startMissions + startFleet on the same state dir and ledger, the
// fleet's dispatch sends the step to its own TaskRunner; fakes only for the core, the app host, the page and the agent.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createChatApprovals } from "../../mission/src/assist/approvals.ts";
import { TaskStore } from "../../fleet/src/queue/index.ts";
import { startFleet, type FleetDelivery, type FleetHandle } from "./fleet.ts";
import { startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";
import { runApprovals } from "../../mission/src/trust/run_approvals.ts";

// R197 (Cheng 10 Dec): Operator, the default mode, asks ONCE on the working machine (here the main machine's own minion) at the
// start of each run. These tests are not about modes: the owner approves that start ask here (start asks only, never a step ask).
const startAsks: Array<{ mission_id: string; task_id: string }> = [];
const approveStarts = (): void => {
  for (const r of runApprovals.pending()) {
    if (r.kind !== "start") continue;
    startAsks.push({ mission_id: r.mission_id, task_id: r.task_id });
    runApprovals.decide(r.id, "approve", "cheng");
  }
};
runApprovals.onChange(approveStarts);

// R183: the runner's 3 s pause between plan steps would slow these runs
process.env["KHEIRA_STEP_PAUSE_MS"] = "0";

const MAP = "http://127.0.0.1:42003";
const SELF = "ryz";

interface Ev {
  seq: number;
  event_id: string;
  kind: string;
  ts: string;
  payload: Record<string, unknown>;
}

/** The overlord's core: one ledger, fleet.status naming this node, fleet.send recorded. Serves the missions and the fleet service. */
class FakeCore {
  ledger: Ev[] = [];
  sent: Array<{ kind: string; to: string; payload: Record<string, unknown> }> = [];
  async hello() {
    return { role: "overlord", node_id: SELF };
  }
  async call<T>(method: string, params?: unknown): Promise<T> {
    if (method === "fleet.status") {
      return { node_id: SELF, nodes: [{ node_id: SELF, name: "ryzen", state: "active", online: true, scopes: ["work"], capabilities: ["web"], pane_apps: [MAP] }] } as T;
    }
    if (method === "fleet.send") {
      this.sent.push(params as never);
      return { msg_id: `m-${this.sent.length}` } as T;
    }
    if (method === "blob.put") return { sha256: "sha256:00" } as T;
    if (method === "ledger.append") return (await this.ledgerAppend((params as { events: Array<{ kind: string; payload?: unknown }> }).events)) as T;
    if (method === "core.hello") return { node_id: SELF, role: "overlord" } as T;
    throw new Error(`unexpected ${method}`);
  }
  subscribe(_kinds: string[], _cb: (d: FleetDelivery) => void) {
    return () => {};
  }
  async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
    return events.map((e) => {
      const seq = this.ledger.length + 1;
      const ev: Ev = { seq, event_id: `ev-${seq}`, kind: e.kind, ts: new Date().toISOString(), payload: (e.payload ?? {}) as Record<string, unknown> };
      this.ledger.push(ev);
      return { event_id: ev.event_id, seq, hash: "h" };
    });
  }
  async ledgerRead(from: number, limit: number) {
    return this.ledger.filter((e) => e.seq >= from).slice(0, limit);
  }
  async reply() {}
}

const STEPS = [
  { instruction: "Open God's Eye View at the attached app address", done_when: 'the page "God\'s Eye View" is open' },
  { instruction: "Move the map view to Singapore Changi Airport (WSSS)", done_when: "the map shows Singapore Changi Airport" },
  { instruction: "In the DATA LIBRARY panel, switch the Live Flights layer ON", done_when: "the Live Flights layer is ON" },
];

async function until(fn: () => boolean, what: string, ms = 3000): Promise<void> {
  for (let t = 0; t < ms && !fn(); t += 10) await new Promise((r) => setTimeout(r, 10));
  assert.ok(fn(), `condition not met in time: ${what}`);
}

class FakeCore2 implements MissionsCorePort {
  ledger: Array<{ seq: number; event_id: string; kind: string; ts: string; payload: Record<string, unknown> }> = [];
  createdTasks: Array<Record<string, unknown>> = [];
  private seq = 0;

  async hello() {
    return { role: "overlord", node_id: "ov-1" };
  }
  async call<T>(method: string, params?: unknown): Promise<T> {
    if (method === "fleet.status") {
      return { node_id: "ov-1", nodes: [{ node_id: "ryzen", name: "NGOM-RYZEN5800X", status: "online", capabilities: ["web"] }] } as T;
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

test("v1012: a bare Stop with no `to` posted in the mission chat ends the main machine's running task at step 3: no later step", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r145-"));
  const core = new FakeCore();
  const errors: unknown[] = [];
  const onError = (e: unknown) => void errors.push(e);
  // the planner puts every step on the main machine (as the Ryzen runs did)
  const runTurn = async () => ({ text: JSON.stringify({ steps: STEPS.map((s) => ({ ...s, assignee: `minion:${SELF}`, app_origin: MAP, kind: "once", way_hint: "agent" })) }) });
  // the page: the app is open; after step 1 the map is on Changi; the Live Flights layer stays OFF
  const page = ['page "God\'s Eye View"', 'switch "Live Flights: OFF"'];
  let turns = 0;
  let hung: ((out: { stop_reason: string }) => void) | undefined;
  const cancels: string[] = [];
  let missions: MissionsHandle | undefined;
  let fleet: FleetHandle | undefined;
  try {
    missions = (await startMissions({
      core: null,
      missionsCore: core as never,
      stateDir: dir,
      configDir: dir,
      pollMs: 60_000,
      abilitiesTimeoutMs: 20,
      runTurn: runTurn as never,
      appHost: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] } as never,
      missionAgent: {
        runTurn: async (req: { text?: string }, io: { step(s: Record<string, unknown>): Promise<unknown> }) => {
          turns++;
          // step 3's turn is busy when the owner says Stop; R148: its first action already shows in the chat
          // R205-A: the step being done (the run's first agent step turn carries the brief, which lists every step)
          if (/Do ONLY this step now: [^\n]*Live Flights/.test(req.text ?? "")) {
            await io.step({ tools: ["pane_act"], summary: 'step 9 click: click "DATA LIBRARY" (result ok)', action: 'clicked "DATA LIBRARY"', outcome: "ok: the DATA LIBRARY panel opened", ok: true });
            return new Promise((res) => (hung = res as never));
          }
          if (/Changi/.test(req.text ?? "")) {
            page.push('text "Singapore Changi Airport (WSSS)"');
            return { stop_reason: "end", text: "The map is on Changi at lat 1.3500, lon 103.9900. Step done: yes" };
          }
          return { stop_reason: "end", text: "Done on the page. Step done: yes" };
        },
      } as never,
      missionSteps: { look: async () => [...page] } as never,
      onError,
    })) as MissionsHandle;
    const created = (await missions.web!.createMission({ text: "Changi", fields: { systems: [MAP] } as never }, "human:cheng")) as { mission: { mission_id: string } };
    const id = created.mission.mission_id;
    await until(() => (missions!.web!.getPlan(id) as { mission: { state: string } } | null)?.mission.state === "planned", "planned");
    await missions.web!.startMission(id, "human:cheng");
    const task = String(core.ledger.find((e) => e.kind === "task_assigned" && e.payload.mission_id === id)!.payload.task_id);

    // the overlord's fleet service: its own TaskRunner takes the step (selfRunner), wrapped by the mission runner (as wire_services.ts)
    fleet = (await startFleet({
      core: null,
      fleetCore: core as never,
      stateDir: dir,
      configDir: dir,
      tickMs: 3_600_000,
      agents: {
        listAgents: async () => [{ agent: "overlord" }],
        runTurn: async () => ({ stop_reason: "end", text: "not a mission turn" }),
        cancelTurn: async (_a: string, s: string) => {
          cancels.push(s);
          hung?.({ stop_reason: "cancelled" });
        },
      } as never,
      paneController: {} as never,
      missionRunner: missions.runner!,
      onError,
    })) as FleetHandle;
    await fleet.tick();
    await until(() => hung !== undefined, "step 3's turn runs");
    await missions.poll();

    // (a) the step lines reach the queue and the chat, and the task is running (no longer claimed)
    const progress = core.ledger.filter((e) => e.kind === "task_progress" && e.payload.task_id === task).map((e) => String(e.payload.text));
    assert.ok(progress.some((l) => /^Step 1 of 3: /.test(l)), progress.join("\n"));
    assert.ok(progress.some((l) => /^Step 2 of 3 confirmed/.test(l)), progress.join("\n"));
    const store = new TaskStore(path.join(dir, "fleet.db"));
    try {
      assert.equal(store.get(task)?.state, "running", "the main machine's task is running, like a minion's");
    } finally {
      store.close();
    }
    const states = (missions.web as unknown as { missionStatus(id: string): { task_states: Array<{ task_id: string; state: string }> } }).missionStatus(id);
    assert.equal(states.task_states.find((t) => t.task_id === task)?.state, "running", "mission_task_states says running");
    const chatLines = missions.chat!.list(id).map((m) => m.text);
    assert.ok(chatLines.some((l) => /^Step 1 of 3: /.test(l)), `the chat shows the step lines:\n${chatLines.join("\n")}`);
    // R148a on the main machine too: the step's result data, and each action with its outcome
    assert.ok(chatLines.includes("Step 2 of 3 · result: The map is on Changi at lat 1.3500, lon 103.9900."), chatLines.join("\n"));
    assert.ok(chatLines.includes('Step 3 of 3 · clicked "DATA LIBRARY" -> ok: the DATA LIBRARY panel opened'), chatLines.join("\n"));

    // (b) the owner's Stop to minion:<this machine> is taken (no E_CONFLICT) and ends the run at step 3: no later step runs
    await missions.chat!.post(id, { text: "Stop" }, "human:cheng");
    await fleet.runner?.idle?.();
    await until(() => core.ledger.some((e) => e.kind === "task_blocked" && e.payload.task_id === task), "the task ends");
    const blocked = core.ledger.find((e) => e.kind === "task_blocked" && e.payload.task_id === task)!;
    assert.equal(blocked.payload.block_reason, "owner_stopped");
    assert.ok(cancels.length >= 1, "the running agent turn was cancelled");
    const before = turns;
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(turns, before, "no later turn");
    assert.ok(!missions.chat!.list(id).some((m) => /^Step 4 of 3/.test(m.text)), "no later step line");
  } finally {
    await fleet?.close();
    await missions?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// R161 (changed on purpose): the plan card is one short line per step and names no machine by default (R144's names are in the full form,
// formatPlanDetail { full: true }, covered by plan/r144_machines.test.ts and r147_plan_detail.test.ts); what must still hold is that no node id
// or machine word leaks into the card the owner reads.
test("v1012: the plan card and the re-plan card show plain step lines, no node id or machine block", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v1012-names-"));
  const core = new FakeCore2();
  const chatApprovals = createChatApprovals({ runApprovals: null, decide: async () => {} });
  let rev = 0;
  const runTurn = async () => {
    rev++;
    return { text: JSON.stringify({ steps: [{ instruction: rev === 1 ? "Go to Changi" : "Go to Changi and watch 5 min", assignee: "minion:ryzen", app_origin: "https://map.example.test", goal: "See Changi", done_when: "Place readout shows Changi", kind: "once" }] }) };
  };
  const h = (await startMissions({ core: null, missionsCore: core, stateDir: dir, configDir: dir, pollMs: 60_000, abilitiesTimeoutMs: 20, runTurn: runTurn as never, chatApprovals, onError: () => {} })) as MissionsHandle;
  try {
    const created = (await h.web.createMission({ text: "track aircraft at Changi", fields: { systems: ["https://map.example.test"] } }, "human:cheng")) as { mission: { mission_id: string } };
    const id = created.mission.mission_id;
    for (let i = 0; i < 100 && !chatApprovals.messages().some((m) => m.approval.mission_id === id); i++) await new Promise((r) => setTimeout(r, 10));
    const m1 = chatApprovals.messages().filter((m) => m.approval.mission_id === id);
    assert.equal(m1.length, 1);
    assert.match(m1[0]!.text, /^Step 1: Go to Changi$/m, m1[0]!.text);
    assert.doesNotMatch(m1[0]!.text, /Machine:|minion:|\bryzen\b/i, m1[0]!.text);
    await chatApprovals.decide(m1[0]!.approval.request_id, "change", "cheng", "Watch for 5 minutes instead");
    const m2 = chatApprovals.messages().filter((m) => m.approval.mission_id === id);
    assert.equal(m2.length, 2);
    assert.match(m2[1]!.text, /^Step 1: Go to Changi and watch 5 min$/m, m2[1]!.text);
    assert.doesNotMatch(m2[1]!.text, /Machine:|minion:|\bryzen\b/i, m2[1]!.text);
  } finally {
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
