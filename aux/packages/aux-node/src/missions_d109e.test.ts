// card D109e: on a live node a mission step that is not confirmed gets its one extra agent turn with the recommendation lines posted
// for the mission since the step began. Real startMissions wiring with ctx.missionSteps NOT set, so missions.ts builds its own step
// port; fakes only for the core, the app host and the agent turn. No learning service runs, so the page look is empty and the step
// stays unconfirmed. Both runners: a minion's and the main machine's own (overlord with an app host).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import { startMissions, type MissionLedgerEvent, type MissionsHandle } from "./missions.ts";

// R183: the runner's 3 s pause between plan steps would slow these runs
process.env["KHEIRA_STEP_PAUSE_MS"] = "0";

const APP_ORIGIN = "http://app.test:4173";
const OWN_LINE = "Adviser: type Changi Airport into the Search box";
const OTHER_LINE = "Adviser: then press Enter in that box";
const OLD_LINE = "Adviser: an old line from before this step";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const recommendation = (rec_id: string, text: string): Record<string, unknown> => ({ rec_id, mission_id: "mis-1", minion: "m1", text, source: "pane" });

/** Runs one planned once step through the node's own mission wiring; returns the text of every agent turn. */
async function runStuckStep(role: "minion" | "overlord"): Promise<string[]> {
  const ledger: MissionLedgerEvent[] = [];
  const imported: MissionLedgerEvent[] = [];
  const add = (kind: string, payload: unknown, ts = new Date().toISOString()): { event_id: string; seq: number; hash: string } => {
    const seq = ledger.length + 1;
    ledger.push({ seq, event_id: `ev-${seq}`, kind, ts, payload });
    return { event_id: `ev-${seq}`, seq, hash: "h" };
  };
  const addImported = (kind: string, payload: unknown): void => {
    const n = imported.length + 1;
    imported.push({ seq: n, import_seq: n, imported: 1, node_id: "n-2", event_id: `n-2-${n}`, kind, ts: new Date().toISOString(), payload });
  };
  const mcore = {
    async hello() { return { role, node_id: "n-1" }; },
    async call(method: string) {
      if (method === "fleet.status") return { nodes: [] };
      if (method === "fleet.send") return { msg_id: "msg-1" };
      if (method === "blob.put") return { sha256: "sha256:00" };
      throw new Error(`unexpected ${method}`);
    },
    subscribe() { return () => {}; },
    async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
      return events.map((e) => add(e.kind, e.payload ?? {}));
    },
    async ledgerRead(from: number, limit: number) { return ledger.filter((e) => e.seq >= from).slice(0, limit); },
    async ledgerReadImported(from: number, limit: number) { return imported.filter((e) => e.import_seq! >= from).slice(0, limit); },
    async reply() {},
  };

  const turns: string[] = [];
  const missions = (await startMissions({
    core: null,
    missionsCore: mcore as never,
    appHost: { open: async () => ({ pane_id: "pane-1" }), close: async () => {} },
    missionAgent: {
      runTurn: async (req) => {
        turns.push(req.text);
        if (turns.length === 1) {
          await new Promise((r) => setTimeout(r, 10));
          // posted while the step runs; on the main machine one of them came from a minion's replicated ledger
          add("mission_recommendation", recommendation("rec-1", OWN_LINE));
          await new Promise((r) => setTimeout(r, 5));
          if (role === "overlord") addImported("mission_recommendation", recommendation("rec-2", OTHER_LINE));
          else add("mission_recommendation", recommendation("rec-2", OTHER_LINE));
        }
        return { stop_reason: "end", text: "I could not finish it.\nStep done: no" };
      },
    },
    stateDir: tempDir("d109e-state-"),
    configDir: tempDir("d109e-config-"),
    pollMs: 60_000,
  })) as MissionsHandle;
  cleanups.push(() => missions.close());
  assert.equal(missions.role, role);

  add("mission_recommendation", recommendation("rec-0", OLD_LINE), new Date(Date.now() - 60_000).toISOString());

  const task = {
    task_id: "t1",
    run_id: "run-t1",
    mission_id: "mis-1",
    title: "Go to Changi Airport",
    body: JSON.stringify({
      mission_id: "mis-1",
      instruction: "do the steps",
      app: { app_id: "app-1", source: "web", origin: APP_ORIGIN, name: "Map" },
      steps_meta: [{ step_no: 1, instruction: "Go to Changi Airport", goal: "Show Changi Airport on the map", done_when: "the map's place readout shows Changi", kind: "once", way_hint: "agent" }],
    }),
  };
  const abort = new AbortController();
  cleanups.push(() => abort.abort());
  const hooked = await missions.hook!(task as never, { agent: "a1", session_id: "s1", report: {} as never, signal: abort.signal });
  assert.ok(hooked && "text" in hooked, `the hook did not prepare the turn: ${JSON.stringify(hooked)}`);
  const agents = missions.runner!.agents({
    listAgents: async () => [{ agent: "a1" }],
    runTurn: async () => {
      throw new Error("a mission step must not run as a plain turn");
    },
    cancelTurn: async () => {},
  });
  let done = false;
  const out = agents.runTurn({ agent: "a1", session_id: "s1", turn_id: "u1", text: (hooked as { text: string }).text, trigger: "fleet" }).finally(() => {
    done = true;
  });
  // still unconfirmed after the extra try, so the step pauses on its question: the owner says stop
  for (let i = 0; i < 300 && !done; i++) {
    await new Promise((r) => setTimeout(r, 20));
    if (turns.length >= 2 && !done) await missions.runner!.steer({ task_id: "t1", text: "stop", by: "owner" } as never);
  }
  assert.ok(done, `the step did not end after ${turns.length} agent turns`);
  await out;
  return turns;
}

describe("on a live node the retry of a stuck step receives the mission's recommendation lines (D109e)", () => {
  for (const [name, role] of [["a minion's runner", "minion"], ["the main machine's own runner", "overlord"]] as const) {
    it(`on ${name}`, async () => {
      const turns = await runStuckStep(role);
      assert.equal(turns.length, 2, "one try and exactly one more");
      assert.match(turns[1]!, /DIFFERENT way/, "the second turn is the extra try");
      assert.ok(!turns[0]!.includes(OWN_LINE));
      assert.ok(turns[1]!.includes(OWN_LINE), `the extra turn lacks the recommendation "${OWN_LINE}"`);
      assert.ok(turns[1]!.includes(OTHER_LINE), `the extra turn lacks the recommendation "${OTHER_LINE}"`);
      assert.ok(!turns[1]!.includes(OLD_LINE), "a line from before the step began was given");
    });
  }
});
