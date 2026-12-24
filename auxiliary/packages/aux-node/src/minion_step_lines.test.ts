// v1.1.1 D12 (Cheng 10 Dec: "effibit01's own page also showed no step lines"): a minion's mission runner sends its step lines
// ("Step n of m: ...", the paused question) through the sender missions.ts startMinion gives it. That sender was a bare
// ledgerFirstSender, so the lines reached the overlord but never this machine's work recorder (machineWork), which is what the
// minion page's GET /mission/api/assist reads (wire_ui_minion.ts workLines). Real startMissions wiring as a minion; fakes only for the
// core, the app host and the agent turn (the same set-up as missions_d109e.test.ts).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { machineWork } from "../../mission/src/chat/task_context.ts";
import { startMissions, type MissionLedgerEvent, type MissionsHandle } from "./missions.ts";

process.env["KHEIRA_STEP_PAUSE_MS"] = "0";

test("D12: the minion's mission runner step lines reach this machine's work lines (the minion page's Agent Chat)", async () => {
  const dirs = [fs.mkdtempSync(path.join(os.tmpdir(), "d12-lines-state-")), fs.mkdtempSync(path.join(os.tmpdir(), "d12-lines-config-"))];
  const ledger: MissionLedgerEvent[] = [];
  const sentLines: string[] = [];
  const mcore = {
    async hello() { return { role: "minion", node_id: "n_eff" }; },
    async call(method: string, params?: { kind?: string; payload?: { task_id?: string; text?: unknown } }) {
      if (method === "fleet.status") return { nodes: [] };
      if (method === "fleet.send") {
        if (params?.kind === "task.progress" && params.payload?.task_id === "t-lines" && typeof params.payload.text === "string") sentLines.push(params.payload.text);
        return { msg_id: "msg-1" };
      }
      if (method === "blob.put") return { sha256: "sha256:00" };
      throw new Error(`unexpected ${method}`);
    },
    subscribe() { return () => {}; },
    async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
      return events.map((e) => {
        const seq = ledger.length + 1;
        ledger.push({ seq, event_id: `ev-${seq}`, kind: e.kind, ts: new Date().toISOString(), payload: e.payload ?? {} });
        return { event_id: `ev-${seq}`, seq, hash: "h" };
      });
    },
    async ledgerRead(from: number, limit: number) { return ledger.filter((e) => e.seq >= from).slice(0, limit); },
    async ledgerReadImported() { return []; },
    async reply() {},
  };
  let turns = 0;
  const missions = (await startMissions({
    core: null,
    missionsCore: mcore as never,
    appHost: { open: async () => ({ pane_id: "pane-1" }), close: async () => {} },
    missionAgent: { runTurn: async () => (turns++, { stop_reason: "end", text: "I could not finish it.\nStep done: no" }) },
    stateDir: dirs[0]!,
    configDir: dirs[1]!,
    pollMs: 60_000,
  })) as MissionsHandle;
  const abort = new AbortController();
  try {
    assert.equal(missions.role, "minion");
    const task = {
      task_id: "t-lines",
      run_id: "run-t-lines",
      mission_id: "mis-1",
      title: "Go to Changi Airport",
      body: JSON.stringify({
        mission_id: "mis-1",
        instruction: "do the steps",
        app: { app_id: "app-1", source: "web", origin: "http://app.test:4173", name: "Map" },
        steps_meta: [{ step_no: 1, instruction: "Go to Changi Airport", goal: "Show Changi Airport on the map", done_when: "the map's place readout shows Changi", kind: "once", way_hint: "agent" }],
      }),
    };
    const hooked = await missions.hook!(task as never, { agent: "a1", session_id: "s1", report: {} as never, signal: abort.signal });
    assert.ok(hooked && "text" in hooked, `the hook did not prepare the turn: ${JSON.stringify(hooked)}`);
    const agents = missions.runner!.agents({
      listAgents: async () => [{ agent: "a1" }],
      runTurn: async () => { throw new Error("a mission step must not run as a plain turn"); },
      cancelTurn: async () => {},
    });
    let done = false;
    const out = agents.runTurn({ agent: "a1", session_id: "s1", turn_id: "u1", text: (hooked as { text: string }).text, trigger: "fleet" }).finally(() => { done = true; });
    // the step stays unconfirmed and pauses on its question; the owner says stop
    for (let i = 0; i < 300 && !done; i++) {
      await new Promise((r) => setTimeout(r, 20));
      if (sentLines.some((l) => /Reply Retry/.test(l)) && !done) await missions.runner!.steer({ task_id: "t-lines", text: "stop", by: "owner" } as never);
    }
    assert.ok(done, `the step did not end (${turns} agent turns)`);
    await out;
    assert.ok(sentLines.length > 0, "the runner sent step lines to the overlord");
    const mine = (machineWork.lines?.() ?? []).filter((l) => l.task_id === "t-lines").map((l) => l.text);
    assert.ok(mine.length > 0, "the minion's own work lines are empty: its page shows no step lines");
    for (const line of sentLines) assert.ok(mine.includes(line.trim().slice(0, 600)), `missing on the minion page: ${line}`);
    assert.ok(machineWork.tasks().some((t) => t.task_id === "t-lines"), "the task shows in this machine's work list");
  } finally {
    abort.abort();
    await missions.close();
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  }
});
