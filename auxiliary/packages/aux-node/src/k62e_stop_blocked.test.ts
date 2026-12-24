// v1.3.2 k62e (k62a-g3): Stop on a blocked mission answers 200 and ends it stopped; a Stop that races a step block never gives
// E_INTERNAL ("appended ... but apply failed: cannot move from running: mission is blocked") and GET never says running afterwards.
// Through the REAL overlord mission service (startMissions) and its real stopMission.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { FleetTasks, TaskStore } from "../../fleet/src/queue/index.ts";
import { pausedQuestion } from "../../mission/src/runner/steps.ts";
import { isStoppedReason } from "../../mission/src/store/states.ts";
import { startMissions, type MissionsHandle } from "./missions.ts";
import { FakeMissionsCore } from "./testutil.ts";

const dirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "k62e-stop-"));
  dirs.push(d);
  return d;
}
process.on("exit", () => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

// A step block that is not an approval: the step asks the owner Retry / Skip / Stop
const QUESTION = (step: number) => pausedQuestion({ step, steps: 8, instruction: "Turn the live flights layer on", done_when: "Live Flights reads ON", tried: ["skill", "agent"], evidence: "page" });
const STEPS8 = ["open the map", "search Changi", "open flights", "turn the layer on", "read the count", "zoom out", "report", "clean up"];

async function runningMission() {
  const core = new FakeMissionsCore("overlord");
  const stateDir = tmp();
  const h = (await startMissions({ core: null, missionsCore: core, stateDir, configDir: tmp(), pollMs: 60_000 } as never)) as MissionsHandle;
  const web = h.web as any;
  const q = new FleetTasks({ store: new TaskStore(path.join(stateDir, "fleet.db")), append: (evs) => core.ledgerAppend(evs) });
  const id = (await web.createMission({ text: "Changi flights" }, "human:owner")).mission.mission_id as string;
  const r = await web.takeWork({ mission_id: id, node: "n_eff", machine_name: "effibit01", request: { instruction: "the steps", steps: STEPS8 }, by: "human:owner" });
  await h.poll();
  await q.record("task_claimed", { task_id: r.task_id, run_id: "r-1", claimed_by: "n_eff" });
  await q.record("task_progress", { task_id: r.task_id, run_id: "r-1", text: "Step 1 of 8: open the map" });
  await h.poll();
  assert.equal(web.getPlan(id).mission.state, "running");
  return { core, h, web, q, id, taskId: r.task_id as string };
}

/** The reason of the last mission_state_change to failed on the ledger. */
const lastFailedReason = (core: FakeMissionsCore): string => {
  const ev = [...core.ledger].reverse().find((e) => e.kind === "mission_state_change" && (e.payload as { to?: string }).to === "failed");
  return String((ev?.payload as { reason?: string } | undefined)?.reason ?? "");
};

test("k62e (a): a mission blocked on a step (not an approval) is stopped: 200 shape, ends failed with a stop reason", async () => {
  const { core, h, web, q, id, taskId } = await runningMission();
  try {
    await q.record("task_progress", { task_id: taskId, run_id: "r-1", text: QUESTION(4) });
    await h.poll();
    assert.equal(web.getPlan(id).mission.state, "blocked");

    const res = await web.stopMission(id, "human:owner");
    assert.equal(res.mission_id, id);
    assert.equal(res.state, "failed");
    assert.equal(isStoppedReason(res.reason), true, `the answer carries a stop reason: ${res.reason}`);

    await h.poll();
    assert.equal(web.getPlan(id).mission.state, "failed");
    assert.equal(isStoppedReason(lastFailedReason(core)), true, "the ledger holds the stop reason");
  } finally {
    await h.close();
  }
});

test("k62e (b, c): a Stop on a running mission that the findings consumer moves to blocked during the append ends stopped, never E_INTERNAL, and GET never says running", async () => {
  const { core, h, web, id } = await runningMission();
  try {
    // The stop first cancels every step (cancelAll); the cancelled step is a blocked, not yet final row, so when the poll reads it the findings
    // consumer moves the mission running > blocked (store.setState, outside the api's queue) while the stop's mission_state_change is being
    // appended. The poll is not awaited: the consumer's ledger line waits in the api's queue behind this append.
    const append = core.ledgerAppend.bind(core);
    let raced = false;
    let stateInFlight = "";
    core.ledgerAppend = async (events) => {
      if (!raced && events.some((e) => e.kind === "mission_state_change" && (e.payload as { to?: string }).to === "failed")) {
        raced = true;
        void h.poll();
        await new Promise((r) => setTimeout(r, 100));
        stateInFlight = web.getPlan(id).mission.state;
      }
      return append(events);
    };

    const res = await web.stopMission(id, "human:owner");
    assert.equal(raced, true, "the stop appended its move");
    assert.equal(stateInFlight, "blocked", "the consumer moved the mission to blocked while the stop was in flight");
    assert.equal(res.state, "failed");
    assert.equal(isStoppedReason(res.reason), true, `a stop reason: ${res.reason}`);
    assert.notEqual(web.getPlan(id).mission.state, "running", "GET never says running after the call");
    assert.equal(web.getPlan(id).mission.state, "failed");

    core.ledgerAppend = append;
    await h.poll();
    assert.equal(web.getPlan(id).mission.state, "failed", "still stopped once the ledger is read again");
    assert.equal(isStoppedReason(lastFailedReason(core)), true);
  } finally {
    await h.close();
  }
});
