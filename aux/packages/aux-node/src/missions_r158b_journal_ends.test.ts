// R158b (Reach's findings on the R158 planner journal) on the overlord's real wiring, for BOTH ways a step_try reaches the journal:
//  - a step of this machine's OWN minion (n-local / Ryzen: fleet.ts selfRunner -> missions.ts selfProgress), real startMissions + startFleet;
//  - a REMOTE minion's (effibit01): its task.progress envelope on the fleet bus (missions.ts subscribe).
// (1) a stopped step and an unanswered paused question (blocked) leave a journal entry; (2) the owner's Retry then a confirmed step leaves the
// way as worked 1, failed 0. Fakes only at the edge: the core, the app host, the page, the agent.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { PlanJournalStore, type PlanJournal } from "../../mission/src/learn/plan_journal.ts";
import type { WayLesson } from "../../mission/src/learn/plan_journal_words.ts";
import { APP as REMOTE_APP, APP_NAME, LIVE, LIVE_PAGE_76 } from "../../mission/src/learn/r158_changi.test-util.ts";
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
const SELF = "n-local";

interface Ev {
  seq: number;
  event_id: string;
  kind: string;
  ts: string;
  payload: Record<string, unknown>;
}

class FakeCore {
  ledger: Ev[] = [];
  subscribers: Array<{ kinds: string[]; cb: (d: FleetDelivery) => void }> = [];
  async hello() {
    return { role: "overlord", node_id: SELF };
  }
  async call<T>(method: string, params?: unknown): Promise<T> {
    if (method === "fleet.status") return { node_id: SELF, nodes: [{ node_id: SELF, name: "ryzen", state: "active", online: true, scopes: ["work"], capabilities: ["web"], pane_apps: [MAP] }] } as T;
    if (method === "fleet.send") return { msg_id: "m-1" } as T;
    if (method === "blob.put") return { sha256: "sha256:00" } as T;
    if (method === "ledger.append") return (await this.ledgerAppend((params as { events: Array<{ kind: string; payload?: unknown }> }).events)) as T;
    if (method === "core.hello") return { node_id: SELF, role: "overlord" } as T;
    throw new Error(`unexpected ${method}`);
  }
  subscribe(kinds: string[], cb: (d: FleetDelivery) => void) {
    const sub = { kinds, cb };
    this.subscribers.push(sub);
    return () => void this.subscribers.splice(this.subscribers.indexOf(sub), 1);
  }
  emit(d: FleetDelivery) {
    for (const sub of [...this.subscribers]) if (sub.kinds.includes(d.envelope.kind)) sub.cb(d);
  }
  async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
    return events.map((e) => {
      const seq = this.ledger.length + 1;
      this.ledger.push({ seq, event_id: `ev-${seq}`, kind: e.kind, ts: new Date().toISOString(), payload: (e.payload ?? {}) as Record<string, unknown> });
      return { event_id: `ev-${seq}`, seq, hash: "h" };
    });
  }
  async ledgerRead(from: number, limit: number) {
    return this.ledger.filter((e) => e.seq >= from).slice(0, limit);
  }
  async reply() {}
}

async function until(fn: () => boolean, what: string, ms = 5000): Promise<void> {
  for (let t = 0; t < ms && !fn(); t += 10) await new Promise((r) => setTimeout(r, 10));
  assert.ok(fn(), `condition not met in time: ${what}`);
}

const SAID = "I switched the Live Flights layer: the data layers panel shows Live Flights: FALLBACK with 69 aircraft. Step done: yes";
const OFF = ['page "God\'s Eye View"', 'switch "Live Flights: FALLBACK"', 'text "69 aircraft"'];
const ON = ['page "God\'s Eye View"', 'switch "Live Flights: ON"', 'text "69 aircraft"'];
const agentWay = (j: PlanJournal): WayLesson | undefined => j.lessons.find((l): l is WayLesson => l.kind === "way" && l.way.kind === "agent");

/** This machine's own minion runs one Live Flights step; `then` drives the owner's answer to the paused question. */
async function nLocal(then: (p: { core: FakeCore; missions: MissionsHandle; id: string; task: string; setPage: (p: string[]) => void; dir: string }) => Promise<void>): Promise<PlanJournal> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r158b-nlocal-"));
  const core = new FakeCore();
  const errors: unknown[] = [];
  const onError = (e: unknown) => void errors.push(e);
  let page = [...OFF];
  const steps = [{ instruction: LIVE.instruction, goal: LIVE.goal, done_when: LIVE.done_when, assignee: `minion:${SELF}`, app_origin: MAP, kind: "once", way_hint: "agent" }];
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
      runTurn: (async () => ({ text: JSON.stringify({ steps }) })) as never,
      appHost: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] } as never,
      missionAgent: { runTurn: async () => ({ stop_reason: "end", text: SAID }) } as never,
      missionSteps: { look: async () => [...page], confirm: async (_s: unknown, p: string[]) => p.some((l) => /Live Flights: ON/.test(l)) } as never,
      onError,
    })) as MissionsHandle;
    const created = (await missions.web!.createMission({ text: "Live flights", fields: { systems: [MAP] } as never }, "human:cheng")) as { mission: { mission_id: string } };
    const id = created.mission.mission_id;
    await until(() => (missions!.web!.getPlan(id) as { mission: { state: string } } | null)?.mission.state === "planned", "planned");
    await missions.web!.startMission(id, "human:cheng");
    const task = String(core.ledger.find((e) => e.kind === "task_assigned" && e.payload.mission_id === id)!.payload.task_id);
    fleet = (await startFleet({
      core: null,
      fleetCore: core as never,
      stateDir: dir,
      configDir: dir,
      tickMs: 3_600_000,
      agents: { listAgents: async () => [{ agent: "overlord" }], runTurn: async () => ({ stop_reason: "end", text: "not a mission turn" }), cancelTurn: async () => undefined } as never,
      paneController: {} as never,
      missionRunner: missions.runner!,
      onError,
    })) as FleetHandle;
    await fleet.tick();
    // the step is refused and the task waits on the owner's question
    await until(() => core.ledger.some((e) => e.kind === "task_progress" && e.payload.task_id === task && /^I stopped at step 1 of 1/.test(String(e.payload.text))), "the paused question");
    await then({ core, missions, id, task, setPage: (p) => void (page = p), dir });
    await fleet.runner?.idle?.();
    assert.ok(!errors.some((e) => /plan_journal|step_try/.test(String((e as Error)?.stack ?? e))), errors.map((e) => String((e as Error)?.stack ?? e)).join("\n"));
    return new PlanJournalStore(path.join(dir, "planner")).read(MAP);
  } finally {
    await fleet?.close();
    await missions?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("R158b n-local: the owner's Retry, then the step confirms: the planner's way lesson is worked 1, failed 0", async () => {
  const j = await nLocal(async ({ core, missions, id, task, setPage }) => {
    setPage([...ON]);
    await missions.chat!.post(id, { text: "Retry", to: `minion:${SELF}` }, "human:cheng");
    await until(() => core.ledger.some((e) => e.kind === "task_progress" && e.payload.task_id === task && /^Step 1 of 1 confirmed/.test(String(e.payload.text))), "the step confirms after Retry");
  });
  assert.deepEqual(j.entries.map((e) => e.outcome), ["refused", "confirmed"]);
  assert.deepEqual([agentWay(j)?.worked, agentWay(j)?.failed, agentWay(j)?.fails_in_row], [1, 0, 0], JSON.stringify(j.lessons));
});

test("R158b n-local: the owner's Stop to the paused question leaves a stopped entry after the refused one, and no extra count", async () => {
  const j = await nLocal(async ({ core, missions, id, task }) => {
    await missions.chat!.post(id, { text: "Stop", to: `minion:${SELF}` }, "human:cheng");
    await until(() => core.ledger.some((e) => e.kind === "task_blocked" && e.payload.task_id === task), "the task ends");
    await until(() => core.ledger.some((e) => e.kind === "task_progress" && e.payload.task_id === task && /^Step 1 of 1 stopped by you/.test(String(e.payload.text))), "the stopped line");
  });
  assert.deepEqual(j.entries.map((e) => e.outcome), ["refused", "stopped"]);
  assert.deepEqual([agentWay(j)?.worked ?? 0, agentWay(j)?.failed], [0, 1]);
});

// ---- a remote minion (effibit01): its task.progress envelopes on the fleet bus -------------------------------------------------------

const remote = (seq: number, outcome: string, extra: Record<string, unknown> = {}): FleetDelivery =>
  ({
    from: "n_eff",
    envelope: {
      kind: "task.progress",
      sender: "n_eff",
      payload: {
        task_id: "t-eff",
        run_id: "run-eff",
        mission_id: "m-eff",
        text: `line ${seq}`,
        step_try: { step: 3, seq, app: REMOTE_APP, app_name: APP_NAME, instruction: LIVE.instruction, goal: LIVE.goal, done_when: LIVE.done_when, way: { kind: "agent" }, used: outcome === "stopped" || outcome === "blocked" ? "none" : "agent", tried: outcome === "stopped" ? [] : ["agent"], outcome, evidence: `e${seq}`, page: LIVE_PAGE_76, ...extra },
      },
    },
  }) as unknown as FleetDelivery;

async function remoteJournal(send: (core: FakeCore) => void): Promise<PlanJournal> {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "r158b-remote-"));
  const core = new FakeCore();
  const errors: unknown[] = [];
  const h = (await startMissions({ core: null, missionsCore: core as never, stateDir, configDir: stateDir, pollMs: 60_000, appHost: { open: async () => ({ pane_id: "p1" }), close: async () => {} } as never, onError: (e: unknown) => void errors.push(e) })) as MissionsHandle;
  try {
    send(core);
    assert.deepEqual(errors, []);
    return new PlanJournalStore(path.join(stateDir, "planner")).read(REMOTE_APP);
  } finally {
    await h.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
}

test("R158b remote (effibit01): refused, Retry, confirmed on the fleet bus: worked 1, failed 0", async () => {
  const j = await remoteJournal((core) => {
    core.emit(remote(1, "refused"));
    core.emit(remote(2, "confirmed", { page: ['switch "Live Flights: ON"'] }));
    core.emit(remote(2, "confirmed", { page: ['switch "Live Flights: ON"'] })); // a redelivery
  });
  assert.deepEqual(j.entries.map((e) => e.outcome), ["refused", "confirmed"]);
  assert.deepEqual([agentWay(j)?.worked, agentWay(j)?.failed], [1, 0], JSON.stringify(j.lessons));
});

test("R158b remote (effibit01): stopped and blocked reach the journal; stopped counts nothing, blocked after its refused question counts nothing more", async () => {
  const j = await remoteJournal((core) => {
    core.emit(remote(1, "refused"));
    core.emit(remote(2, "blocked"));
    core.emit(remote(3, "stopped"));
  });
  assert.deepEqual(j.entries.map((e) => e.outcome), ["refused", "blocked", "stopped"]);
  assert.deepEqual([agentWay(j)?.worked ?? 0, agentWay(j)?.failed], [0, 1]);
});
