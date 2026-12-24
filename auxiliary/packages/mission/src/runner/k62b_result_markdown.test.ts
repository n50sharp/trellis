// v1.3.2 k62b (Cheng 17 Dec: "the respond style of overlord on both systems"): the mission chat shows the agent's step answer with
// its Markdown (line breaks, a table), not flattened to one line. The runner's "result:" post keeps the answer's lines, drops the
// "Step done: yes" line, and cuts an answer over 1,500 characters at a line end. Action, progress and status lines stay one line.
// Real mission runner on the real TaskRunner, its task.progress lines fed to the real MissionChat projection (as r148); fakes only
// for the host, the agent and the page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { Alerts, memoryNotifications } from "../chat/alerts.ts";
import { MissionChat } from "../chat/api.ts";
import { createMissionRunner } from "./run.ts";
import type { MissionAgentPort } from "./types.ts";

const origin = "http://127.0.0.1:42003";
type Sent = { kind: string; payload: Record<string, unknown> };

const STEP = { instruction: "Compare walking and the bus and post the result and the count in the chat.", done_when: "the comparison is posted in the chat", kind: "once", way_hint: "agent" };

async function runStep(answer: string) {
  const sent: Sent[] = [];
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }) };
  const agent: MissionAgentPort = { runTurn: async () => ({ stop_reason: "end", text: answer }) };
  const mr = createMissionRunner({
    stepPauseMs: 0,
    host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender,
    steps: { look: async () => ['page "Maps"'] },
    pauseWaitMs: 30,
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  await runner.assign({ task_id: "t1", run_id: "run-t1", mission_id: "mis-1", app_id: "app-1", app: { app_id: "app-1", source: "web", origin, name: "Maps" }, body: JSON.stringify({ mission_id: "mis-1", app_origin: origin, instruction: "do the step", steps: [STEP.instruction], steps_meta: [STEP] }) } as never);
  await runner.idle();
  let n = 0;
  const chat = new MissionChat({
    append: async (evs) => evs.map(() => ({ event_id: `L${++n}`, seq: 1000 + n, hash: "h" })),
    fleet: { send: async () => undefined },
    tasks: { get: () => ({ task_id: "t1", mission_id: "mis-1", assignee: "minion:n-eff", state: "running" }), list: () => [], create: async () => ({ task: { task_id: "x" } }) },
    approvals: { decide: async () => undefined },
    alerts: new Alerts({ notifications: memoryNotifications(), interests: () => [] }),
  });
  let seq = 0;
  for (const s of sent) if (s.kind === "task.progress") await chat.apply({ seq: ++seq, event_id: `e${seq}`, kind: "task_progress", payload: s.payload });
  return {
    posted: sent.filter((s) => s.kind === "task.progress").map((s) => String(s.payload["text"])),
    chat: chat.list("mis-1").map((m) => m.text),
  };
}

const TABLE = "I compared them.\n\n| Mode | Time |\n|---|---|\n| Walk | 60 min |\nStep done: yes";

test("k62b: a Markdown table in a step answer reaches the mission chat with its line breaks, and no 'Step done' line", async () => {
  const { posted, chat } = await runStep(TABLE);
  const line = chat.find((l) => /^Step 1 of 1 · result: /.test(l));
  assert.ok(line, `no result line in the chat:\n${chat.join("\n")}`);
  assert.ok(line.includes("\n|---|---|\n"), `the table lost its line breaks:\n${JSON.stringify(line)}`);
  assert.ok(line.includes("| Mode | Time |\n|---|---|\n| Walk | 60 min |"), JSON.stringify(line));
  assert.ok(!/step done/i.test(line), `a 'Step done' line is in the chat text: ${JSON.stringify(line)}`);
  assert.ok(!/step done/i.test(posted.join("\n")), "a 'Step done' line was posted");
});

test("k62b: an answer over 1,500 characters is cut at a line end, never mid-line", async () => {
  const rows = Array.from({ length: 40 }, (_, i) => `| Row ${String(i).padStart(2, "0")} | ${"x".repeat(80)} |`); // 40 lines of 95 chars = about 3,900
  const answer = `Here is the table.\n\n${rows.join("\n")}\nStep done: yes`;
  const { posted } = await runStep(answer);
  const line = posted.find((l) => /^Step 1 of 1 · result: /.test(l));
  assert.ok(line, posted.join("\n"));
  const body = line.replace(/^Step 1 of 1 · result: /, "");
  assert.ok(body.length <= 1500 + 40, `the answer is ${body.length} characters`);
  assert.ok(body.length > 1000, `the answer was cut far too short (${body.length})`);
  for (const l of body.split("\n")) {
    assert.ok(l === "" || l === "…" || l === "Here is the table." || /^\| Row \d\d \| x{80} \|$/.test(l), `a line was cut mid-way: ${JSON.stringify(l)}`);
  }
  assert.ok(!/step done/i.test(line));
});

test("k62b: action, progress and status lines stay one line", async () => {
  const { posted } = await runStep(TABLE);
  for (const l of posted.filter((t) => !/ · result: /.test(t))) assert.ok(!l.includes("\n"), `a status line has a line break: ${JSON.stringify(l)}`);
});
