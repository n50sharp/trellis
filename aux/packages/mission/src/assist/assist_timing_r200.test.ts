// R200 F1: assist timing instrumentation tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAssist, recordTurnTiming } from "./assist.ts";

const EXPECTED_STAGE_FIELDS = [
  "in_code_machine_ms",
  "current_session_id_ms",
  "coded_answer_ms",
  "work_open_ms",
  "load_save_ms",
  "context_ms",
  "mission_machine_ms",
  "main_node_ms",
  "browser_tabs_ms",
  "load_usage_ms",
  "mission_brief_ms",
  "machines_ms",
  "machines_block_ms",
  "browser_status_ms",
  "run_turn_ms",
  "total_ms",
] as const;

function makeStubDeps(dir: string, logs: string[], runTurn: (p: string, opts: { session_id: string; profile: string }) => Promise<string>) {
  return {
    stateDir: dir,
    agentName: () => "",
    runTurn,
    context: async () => ({ mission: "m1", steps: [], machines_online: [] }),
    missionMachine: async () => null,
    mainNode: async () => "n-local",
    browserTabs: async () => [],
    missionBrief: async () => "",
    machines: async () => [],
    machineTasks: async () => [],
    browserStatus: async () => null,
    work: {
      open: async () => true,
      take: async () => ({ task_id: "t1", moved_to_running: false }),
      stop: async () => 0,
      status: () => "",
    },
    log: (line: string) => logs.push(line),
  };
}

test("R200 F1: assist logs one structured 'assist timing' line with all stage fields and no owner text", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "assist-timing-r200-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const logs: string[] = [];
  const assist = createAssist(makeStubDeps(dir, logs, async () => '{"say":"OK","patch":null}'));

  const res = await assist.ask({
    screen: "operate",
    mission_id: "m1",
    text: "Please check SECRET_OWNER_PHRASE_XYZ right now",
  });
  assert.equal(res.say, "OK");

  const timingEntries: Array<{ raw: string; parsed: Record<string, unknown> }> = [];
  for (const raw of logs) {
    assert.equal(raw.includes("SECRET_OWNER_PHRASE_XYZ"), false, "log line must not leak owner text");
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (parsed.level === "info" && parsed.msg === "assist timing") {
        timingEntries.push({ raw, parsed });
      }
    } catch {
      // ignore non-JSON log lines
    }
  }

  assert.equal(timingEntries.length, 1, `expected 1 'assist timing' log line, got ${timingEntries.length}`);
  const entry = timingEntries[0]!.parsed;
  for (const field of EXPECTED_STAGE_FIELDS) {
    const val = entry[field];
    assert.equal(typeof val, "number", `expected ${field} to be a number, got ${typeof val}`);
    assert.ok((val as number) >= 0, `expected ${field} >= 0, got ${val}`);
  }
});

test("R200 F1: recordTurnTiming attaches runtime breakdown fields to the 'assist timing' log line", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "assist-timing-r200-2-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const logs: string[] = [];
  const assist = createAssist(
    makeStubDeps(dir, logs, async (_prompt, opts) => {
      recordTurnTiming(opts.session_id, {
        agent_list_ms: 11,
        first_event_ms: 22,
        pre_ms: 33,
        recall_ms: 4,
        model_ms: [55],
        tools_ms: 0,
        ledger_ms: 6,
        agent_total_ms: 94,
      });
      return '{"say":"OK","patch":null}';
    }),
  );

  await assist.ask({
    screen: "operate",
    mission_id: "m1",
    text: "hello",
  });

  const timingEntries = logs
    .map((raw) => {
      try {
        return JSON.parse(raw) as Record<string, unknown>;
      } catch {
        return null;
      }
    })
    .filter((p): p is Record<string, unknown> => p !== null && p.level === "info" && p.msg === "assist timing");

  assert.equal(timingEntries.length, 1);
  const entry = timingEntries[0]!;
  assert.equal(entry.agent_list_ms, 11);
  assert.equal(entry.first_event_ms, 22);
  assert.equal(entry.pre_ms, 33);
  assert.equal(entry.recall_ms, 4);
  assert.deepEqual(entry.model_ms, [55]);
  assert.equal(entry.tools_ms, 0);
  assert.equal(entry.ledger_ms, 6);
  assert.equal(entry.agent_total_ms, 94);
});
