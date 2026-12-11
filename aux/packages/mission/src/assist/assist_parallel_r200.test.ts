// R200 F2 (docs/ux/v112/r200-chat-speed.md section 3, card F2): the lookups before the model call run side by side, each with a
// 500 ms limit (a slow one is left out of the prompt like a failed one), and machines / browserStatus are cached for 10 s.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAssist } from "./assist.ts";

const sleep = <T,>(ms: number, v: T): Promise<T> => new Promise((r) => setTimeout(() => r(v), ms));

function timingLine(logs: string[]): Record<string, unknown> {
  for (const raw of logs) {
    try {
      const p = JSON.parse(raw) as Record<string, unknown>;
      if (p.msg === "assist timing") return p;
    } catch {
      // not a JSON line
    }
  }
  return {};
}

/** Every lookup answers after `ms` (one may be slower: `slow`); counts the calls of each. */
function slowDeps(dir: string, ms: number, onTurn: (prompt: string) => void, slow: Partial<Record<"brief", number>> = {}) {
  const calls: Record<string, number> = {};
  const count = (k: string) => (calls[k] = (calls[k] ?? 0) + 1);
  const logs: string[] = [];
  const deps = {
    stateDir: dir,
    agentName: () => "",
    log: (line: string) => logs.push(line),
    runTurn: async (p: string) => {
      onTurn(p);
      return '{"say":"OK","patch":null}';
    },
    context: async () => (count("context"), sleep(ms, { mission: "m1", steps: [], machines_online: [] })),
    missionMachine: async () => (count("missionMachine"), sleep(ms, null)),
    mainNode: async () => (count("mainNode"), sleep(ms, "n-local")),
    browserTabs: async () => (count("browserTabs"), sleep(ms, [])),
    missionBrief: async () => (count("missionBrief"), sleep(slow.brief ?? ms, "Mission: BRIEF_MARKER_R200")),
    machines: async () => (count("machines"), sleep(ms, [{ node: "n-local", name: "Ryzen", online: true }])),
    machineTasks: async () => (count("machineTasks"), sleep(ms, [])),
    browserStatus: () => (count("browserStatus"), sleep(ms, null)),
    work: {
      open: async () => true,
      take: async () => ({ task_id: "t1", moved_to_running: false }),
      stop: async () => 0,
      status: () => "",
    },
  };
  return { deps, calls, logs };
}

function tmp(t: { after: (fn: () => void) => void }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "assist-parallel-r200-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("R200 F2: with 400 ms stub lookups the stage before the model call is under 600 ms, not their sum", async (t) => {
  let t0 = 0;
  let pre = -1;
  const { deps, logs } = slowDeps(tmp(t), 400, () => {
    if (pre < 0) pre = performance.now() - t0;
  });
  const assist = createAssist(deps as never);
  t0 = performance.now();
  const res = await assist.ask({ screen: "operate", mission_id: "m1", text: "what is going on" });
  assert.equal(res.say, "OK");
  t.diagnostic(`pre-model stage: ${Math.round(pre)} ms (8 lookups of 400 ms each, sum 3200 ms)`);
  assert.ok(pre >= 0, "the model call ran");
  assert.ok(pre < 600, `the stage before the model call took ${Math.round(pre)} ms (expected under 600 ms)`);
  const line = timingLine(logs);
  assert.equal(typeof line.pre_model_ms, "number", "the assist timing line carries pre_model_ms");
  assert.ok((line.pre_model_ms as number) < 600, `pre_model_ms ${String(line.pre_model_ms)}`);
});

test("R200 F2: a 2 s lookup is left out of the prompt and the turn goes on", async (t) => {
  let t0 = 0;
  let pre = -1;
  let prompt = "";
  const { deps } = slowDeps(tmp(t), 10, (p) => {
    if (pre < 0) pre = performance.now() - t0;
    prompt = p;
  }, { brief: 2000 });
  const assist = createAssist(deps as never);
  t0 = performance.now();
  const res = await assist.ask({ screen: "operate", mission_id: "m1", text: "what is going on" });
  assert.equal(res.say, "OK");
  t.diagnostic(`pre-model stage with one 2 s lookup: ${Math.round(pre)} ms`);
  assert.ok(pre < 1000, `the turn waited ${Math.round(pre)} ms for a slow lookup (limit 500 ms)`);
  assert.ok(!prompt.includes("BRIEF_MARKER_R200"), "the slow mission brief is not in the prompt");
});

test("R200 F2: a fast lookup still reaches the prompt", async (t) => {
  let prompt = "";
  const { deps } = slowDeps(tmp(t), 10, (p) => {
    prompt = p;
  });
  const assist = createAssist(deps as never);
  await assist.ask({ screen: "operate", mission_id: "m1", text: "what is going on" });
  assert.ok(prompt.includes("BRIEF_MARKER_R200"), "the mission brief is in the prompt");
});

test("R200 F2: no mission selected: the mission lookups are skipped", async (t) => {
  const { deps, calls } = slowDeps(tmp(t), 10, () => undefined);
  const assist = createAssist(deps as never);
  await assist.ask({ screen: "operate", text: "hello there" });
  for (const k of ["context", "missionMachine", "mainNode", "missionBrief", "machineTasks"]) assert.equal(calls[k] ?? 0, 0, `${k} is not asked without a mission`);
});

test("R200 F2: machines and browser status are read once for two turns within 10 s", async (t) => {
  const { deps, calls } = slowDeps(tmp(t), 10, () => undefined);
  const assist = createAssist(deps as never);
  await assist.ask({ screen: "operate", mission_id: "m1", text: "first" });
  await assist.ask({ screen: "operate", mission_id: "m1", text: "second" });
  assert.equal(calls.machines, 1, "machines read once");
  assert.equal(calls.browserStatus, 1, "browser status read once");
  assert.equal(calls.missionBrief, 2, "the mission brief is read fresh every turn");
});
