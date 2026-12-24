// R205-G Supervisor end-to-end test: two missions, 3 steps each, on one fake minion; owner help typed into m1 at step 2;
// both finish all steps with zero approval questions; no line of m1 in m2's chat (and vice versa).
// Real TaskRunner + MissionRunner + wireMinionPages + workNoteSender + machineWork; fakes only for core, pane host and model turns.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import * as minion from "../../fleet/src/minion/index.ts";
import { createMissionRunner } from "../../mission/src/runner/index.ts";
import { runApprovals } from "../../mission/src/trust/run_approvals.ts";
import { createChatApprovals } from "../../mission/src/assist/approvals.ts";
import { machineWork } from "../../mission/src/chat/task_context.ts";
import { setLocalSteer } from "../../mission/src/chat/minion_agents.ts";
import { workNoteSender, type FleetDelivery } from "./fleet.ts";
import type { MissionsCorePort } from "./missions.ts";
import { wireMinionPages } from "./wire_ui_minion.ts";

const ORIGIN = "http://app.test:4173";
const M1_STEPS = ["Open arrivals board", "Filter for Changi arrivals", "Read the arrival count"];
const M2_STEPS = ["Open stationery catalog", "Select A4 paper ream", "Confirm stock quantity"];

class FakeCore implements MissionsCorePort {
  role = "minion";
  readonly #events: Array<{ kind: string; payload?: unknown; ts?: string; actor?: string }> = [];
  async hello() {
    return { role: this.role };
  }
  async call<T>(method: string, _params?: unknown): Promise<T> {
    return (method === "fleet.status" ? { state: "connected", overlord: "ov-1" } : method === "ledger.read" ? { events: [...this.#events] } : {}) as T;
  }
  subscribe(_kinds: string[], _cb: (d: FleetDelivery) => void) {
    return () => {};
  }
  async ledgerAppend(events: Array<{ kind: string; payload?: unknown; actor?: string }>) {
    return events.map((e) => {
      const seq = this.#events.length + 1;
      this.#events.push({ ...e, ts: new Date().toISOString() });
      return { event_id: `ev-${seq}`, seq, hash: "h" };
    });
  }
  async ledgerRead() {
    return [...this.#events];
  }
  async reply() {}
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function until(f: () => boolean | Promise<boolean>, what: string, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await f())) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((r) => (open = r));
  return { wait, open };
}

test("R205-G: Supervisor e2e: two 3-step missions on one minion, owner help into m1 at step 2, both finish, no cross talk", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r205g-e2e-"));
  const configDir = path.join(dir, "config");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "aux.toml"), "[minion_pages]\nport = 0\n");

  const m1Step2Entered = gate();
  const m1Step2Release = gate();
  const turns: Array<{ session_id: string; mission_id: string; text: string }> = [];
  const steered: Array<{ agent: string; session_id: string; text: string }> = [];
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const base = { send: async (kind: string, payload: Record<string, unknown>) => void sent.push({ kind, payload }) };

  const mr = createMissionRunner({
    stepPauseMs: 0,
    host: { open: async (p) => ({ pane_id: `pane-${p.mission_id}` }), close: async () => undefined, closeMission: async () => [] },
    agent: {
      runTurn: async (req) => {
        turns.push(req);
        if (req.session_id === "mission:m1" && /Now do step 2 of 3/.test(req.text)) {
          m1Step2Entered.open();
          await m1Step2Release.wait;
        }
        return { stop_reason: "end", text: "Done. Step done: yes" };
      },
    },
    allowOrigin: () => true,
    storeBlob: async () => "sha256:w",
    sender: workNoteSender(base),
    steps: { look: async () => ['page "App"', 'text "ready"'] },
  });

  const runner = new minion.TaskRunner({
    sender: mr.sender(workNoteSender(base)),
    agents: mr.agents({
      listAgents: async () => [{ agent: "worker" }],
      runTurn: async () => ({ stop_reason: "end", text: "plain" }),
      cancelTurn: async () => undefined,
      steerTurn: async (agent: string, session_id: string, text: string) => void steered.push({ agent, session_id, text }),
    }),
    defaultAgent: "worker",
    storeResult: mr.storeResult(async () => "sha256:p"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  setLocalSteer((p) => mr.steer(p as never));

  const w = await wireMinionPages({
    port: new FakeCore(),
    runner,
    turns: async () => ({
      turn: async () => ({ stop_reason: "end", text: "page chat" }),
      listAgents: async () => ["worker"],
    }),
    control: { ownerTurns: { begin: () => () => undefined }, approvals: createChatApprovals({ decide: async () => undefined, timer: () => () => undefined }) },
    stateDir: path.join(dir, "state"),
    configDir,
    onError: () => undefined,
  } as never);
  assert.ok(w);
  const url = `http://127.0.0.1:${w.handle.port}/mission/api/assist`;

  t.after(async () => {
    m1Step2Release.open();
    mr.stopTask("t-m1");
    mr.stopTask("t-m2");
    runApprovals.cancelTask("t-m1");
    runApprovals.cancelTask("t-m2");
    await Promise.race([runner.idle(), sleep(1500)]);
    setLocalSteer(null);
    await w.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const assignMission = async (task_id: string, mission_id: string, name: string, steps: string[]) => {
    const meta = steps.map((instruction, i) => ({
      step_no: i + 1,
      instruction,
      goal: instruction,
      done_when: "the page is ready",
      kind: "once",
      way_hint: "agent",
    }));
    const payload = {
      task_id,
      run_id: `run-${task_id}`,
      mission_id,
      app_id: `app-${mission_id}`,
      app: { app_id: `app-${mission_id}`, source: "web", origin: ORIGIN, name },
      body: JSON.stringify({
        mission_id,
        mission_name: name,
        app_origin: ORIGIN,
        mode: "supervisor",
        instruction: `Run ${name}`,
        steps,
        steps_meta: meta,
      }),
    };
    machineWork.assign(payload);
    await runner.assign(payload as never);
  };

  await assignMission("t-m1", "m1", "Flight arrivals", M1_STEPS);
  await assignMission("t-m2", "m2", "Paper order", M2_STEPS);

  // Wait until m1 enters step 2, then type owner help into m1's chat
  await m1Step2Entered.wait;
  const helpText = "Use the second arrivals row for Changi";
  const helpRes = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ screen: "operate", mission_id: "m1", text: helpText }),
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(helpRes.status, 200, await helpRes.clone().text());

  await until(() => steered.some((s) => s.session_id === "mission:m1" && s.text.includes(helpText)), "steer to reach mission:m1");
  m1Step2Release.open();

  // Wait for both tasks to complete all 3 steps
  await until(
    () =>
      sent.some((s) => s.kind === "task.result" && s.payload.task_id === "t-m1") &&
      sent.some((s) => s.kind === "task.result" && s.payload.task_id === "t-m2"),
    "both m1 and m2 to complete",
  );
  await runner.idle();

  // Zero approval questions asked in Supervisor mode
  assert.deepEqual(runApprovals.pending(), [], "no approval questions asked in Supervisor mode");

  // Each mission ran its 3 steps in its own session
  assert.deepEqual(
    turns.filter((x) => x.session_id === "mission:m1").length,
    3,
    "m1 ran 3 step turns in mission:m1",
  );
  assert.deepEqual(
    turns.filter((x) => x.session_id === "mission:m2").length,
    3,
    "m2 ran 3 step turns in mission:m2",
  );
  assert.equal(steered.some((s) => s.session_id === "mission:m2"), false, "m2 was never steered by m1's help");

  // Verify m1 and m2 chats have their own lines and zero cross talk
  const chatOf = async (mission_id: string) => {
    const res = await fetch(`${url}?screen=operate&mission_id=${mission_id}`, { signal: AbortSignal.timeout(5000) });
    assert.equal(res.status, 200);
    return (await res.json()) as { messages: Array<{ text: string; approval?: unknown }> };
  };
  const m1Chat = await chatOf("m1");
  const m2Chat = await chatOf("m2");
  const m1Text = m1Chat.messages.map((m) => m.text).join("\n");
  const m2Text = m2Chat.messages.map((m) => m.text).join("\n");

  assert.equal(m1Chat.messages.some((m) => Boolean(m.approval)), false, "m1 has no approval card");
  assert.equal(m2Chat.messages.some((m) => Boolean(m.approval)), false, "m2 has no approval card");

  assert.match(m1Text, /Step 1 of 3 confirmed/);
  assert.match(m1Text, /Step 2 of 3 confirmed/);
  assert.match(m1Text, /Step 3 of 3 confirmed/);
  assert.doesNotMatch(m1Text, /stationery|A4 paper|Paper order/);

  assert.match(m2Text, /Step 1 of 3 confirmed/);
  assert.match(m2Text, /Step 2 of 3 confirmed/);
  assert.match(m2Text, /Step 3 of 3 confirmed/);
  assert.doesNotMatch(m2Text, /Changi|arrivals|Flight arrivals/);
  assert.doesNotMatch(m2Text, new RegExp(helpText));
});
