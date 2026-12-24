// Tests of
//  - assist/api.ts approvalsForChat / cancelForChat: a mission's approvals only in that mission's chat, none in the Overlord chat;
//  - assist/assist.ts: mission words in a mission's chat go to missionAct (never a model), named by the mission; the Overlord chat
//    points words about a live mission at that mission's chat; the helper reads only the mission machine's tab;
//  - chat/api.ts MissionChat.answerWaiting and post(): "try again" steers only the task of THIS mission that waits;
//  - assist/mission_words.ts unit cases.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";

import { createRunApprovals } from "../trust/run_approvals.ts";
import { pausedQuestion } from "../runner/steps.ts";
import { Alerts, memoryNotifications } from "../chat/alerts.ts";
import { MissionChat, type ChatTask } from "../chat/api.ts";
import { createAssist as createAssistReal, type AssistTurnOptions, type PaneOp } from "./assist.ts";
import { Registry } from "../../../tools/src/index.ts";
import { agentPaneTools, CorePaneHost, type PaneCore } from "../../../agent-runtime/src/pane-host.ts";
import * as wire from "../../../aux-node/src/wire_ui_overlord.ts";
import { approvalsForChat, handleAssist, type AssistApiDeps } from "./api.ts";
import { APPROVAL_LIMIT_MS, createChatApprovals, type ApprovalNoticeIn } from "./approvals.ts";
import { belongsToMissionLine, cannotSeeTabLine, missionAbout, missionWordOf, missionWordReply } from "./mission_words.ts";

const dirs: string[] = [];
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "r194-"));
  dirs.push(d);
  return d;
};
test.after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

const createAssist = (d: Parameters<typeof createAssistReal>[0]) => createAssistReal({ agentName: () => "Overlord", stateDir: tmp(), ...d });

async function withServer(handler: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean>, fn: (base: string) => Promise<void>): Promise<void> {
  const srv = http.createServer((req, res) => {
    handler(req, res).then(
      (ok) => {
        if (!ok && !res.headersSent) res.writeHead(404).end();
      },
      (err) => {
        if (!res.headersSent) res.writeHead(500).end(String(err));
      },
    );
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  try {
    await fn(`http://127.0.0.1:${(srv.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((r) => srv.close(() => r()));
  }
}

// ---- 1. approvals go to their own mission's chat only -----------------------------------------------------------------------------------

const T0 = Date.parse("2026-12-10T08:00:00.000Z");
function approvalsFixture() {
  let t = T0;
  const now = () => new Date((t += 1000));
  const runs = createRunApprovals(now);
  const chat = createChatApprovals({ runApprovals: runs, decide: async () => undefined, now, timer: () => () => {} });
  const notice = (over: Partial<ApprovalNoticeIn>): ApprovalNoticeIn => ({ request_id: "pane-1", state: "pending", pane_id: "p1", step: 1, kind: "click", label: "Click Pay", summary: "Click the Pay button", wait_ms: APPROVAL_LIMIT_MS, deadline: t + APPROVAL_LIMIT_MS, ...over });
  chat.postPlan({ mission_id: "m-A", revision: 1, title: "Changi", steps: [{ step_no: 1, instruction: "Open the map", assignee: "minion:n-eff" }] });
  chat.postPlan({ mission_id: "m-B", revision: 1, title: "Bravo", steps: [{ step_no: 1, instruction: "Open the list", assignee: "minion:n-linux" }] });
  const runA = runs.request({ mission_id: "m-A", task_id: "t-A", minion: "effibit01", what: "Open the price list" });
  const runB = runs.request({ mission_id: "m-B", task_id: "t-B", minion: "trellis-demo-mn", what: "Open the order list" });
  chat.notice(notice({ request_id: "pane-free" })); // no mission: the helper's own pane action
  chat.notice(notice({ request_id: "pane-eff", pane_id: "p-eff", node: "n-eff" })); // a pane on the machine m-A works on
  return { chat, runs, runA, runB };
}

const ids = (list: Array<{ approval?: { request_id: string } }>): string[] => list.flatMap((m) => (m.approval ? [m.approval.request_id] : [])).sort();

test("R194: GET assist lists a mission's approvals only in that mission's chat; the Overlord chat none of any mission's; no-mission ones everywhere", async () => {
  const f = approvalsFixture();
  const assist = { history: async () => [], ask: async () => ({ msg_id: "x", say: "ok", patch: null }) } as never;
  await withServer(
    (req, res) => handleAssist(req, res, { assist, owner: () => "human:cheng", approvals: f.chat }),
    async (base) => {
      const get = async (q: string) => ids(((await (await fetch(`${base}/mission/api/assist?${q}`)).json()) as { messages: Array<{ approval?: { request_id: string } }> }).messages);
      const runA = "run:1";
      const runB = "run:2";
      // no missionOfApproval: the pane on n-eff names no mission, it shows everywhere (as before)
      assert.deepEqual(await get("screen=operate&mission_id=m-A"), ["pane-eff", "pane-free", "plan:m-A:r1", runA].sort());
      assert.deepEqual(await get("screen=operate&mission_id=m-B"), ["pane-eff", "pane-free", "plan:m-B:r1", runB].sort());
      assert.deepEqual(await get("screen=operate"), ["pane-eff", "pane-free"], "the Overlord chat shows none of m-A's or m-B's");
    },
  );
});

test("R194: missionOfApproval maps a pane approval on n-eff to m-A: it then shows only in m-A's chat", async () => {
  const f = approvalsFixture();
  const assist = { history: async () => [], ask: async () => ({ msg_id: "x", say: "ok", patch: null }) } as never;
  const missionOfApproval = (a: { node?: string }) => (a.node === "n-eff" ? "m-A" : undefined);
  await withServer(
    (req, res) => handleAssist(req, res, { assist, owner: () => "human:cheng", approvals: f.chat, missionOfApproval }),
    async (base) => {
      const get = async (q: string) => ids(((await (await fetch(`${base}/mission/api/assist?${q}`)).json()) as { messages: Array<{ approval?: { request_id: string } }> }).messages);
      assert.deepEqual(await get("screen=operate&mission_id=m-A"), ["pane-eff", "pane-free", "plan:m-A:r1", "run:1"].sort());
      assert.deepEqual(await get("screen=operate&mission_id=m-B"), ["pane-free", "plan:m-B:r1", "run:2"].sort());
      assert.deepEqual(await get("screen=operate"), ["pane-free"]);
    },
  );
  // the exported helper says the same
  const deps = { approvals: f.chat, missionOfApproval } as unknown as AssistApiDeps;
  assert.deepEqual(ids(approvalsForChat(deps, undefined)), ["pane-free"]);
  assert.deepEqual(ids(approvalsForChat(deps, "m-B")), ["pane-free", "plan:m-B:r1", "run:2"].sort());
});

test("R194: 'stop' in m-A's chat closes m-A's (and no-mission) approvals only; 'stop' in the Overlord chat closes none of a mission's", async () => {
  const f = approvalsFixture();
  const asked: string[] = [];
  const assist = { history: async () => [], ask: async (i: { text: string }) => (asked.push(i.text), { msg_id: "x", say: "ok", patch: null }) } as never;
  const missionOfApproval = (a: { node?: string }) => (a.node === "n-eff" ? "m-A" : undefined);
  await withServer(
    (req, res) => handleAssist(req, res, { assist, owner: () => "human:cheng", approvals: f.chat, missionOfApproval }),
    async (base) => {
      const say = (body: Record<string, unknown>) => fetch(`${base}/mission/api/assist`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const r = await say({ screen: "operate", mission_id: "m-A", text: "stop" });
      assert.equal(r.status, 200);
      const open = (f.chat.open?.() ?? []).map((o) => o.request_id).sort();
      assert.deepEqual(open, ["plan:m-B:r1", "run:2"].sort(), "m-B's approvals stay open");
      assert.equal(f.runs.get("run:2")!.state, "pending");
      assert.equal(await f.runA.decision, "deny", "m-A's waiting run heard no");
      await say({ screen: "operate", text: "stop" });
      assert.deepEqual((f.chat.open?.() ?? []).map((o) => o.request_id).sort(), ["plan:m-B:r1", "run:2"], "the Overlord chat's stop spares a mission's approvals (D14b)");
      assert.equal(f.runs.get("run:2")!.state, "pending");
      await say({ screen: "operate", mission_id: "m-B", text: "stop" });
      assert.deepEqual(f.chat.open?.(), []);
      assert.equal(await f.runB.decision, "deny");
      assert.deepEqual(asked, ["stop", "stop", "stop"]);
    },
  );
});

// ---- 2. mission words in a mission's chat ---------------------------------------------------------------------------------------------

function scripted(replies: string[]) {
  const prompts: string[] = [];
  return { prompts, runTurn: async (p: string) => (prompts.push(p), replies.shift() ?? JSON.stringify({ say: "ok", patch: null })) };
}

test("R194: 'try again' in mission A's chat goes to missionAct (no model) and is answered under the mission's name", async () => {
  const s = scripted([]);
  const acts: Array<[string, string, string]> = [];
  const a = createAssist({
    runTurn: s.runTurn,
    missionAct: async (mid: string, words: string, by: string) => (acts.push([mid, words, by]), "Retrying step 2 on effibit01."),
    missionName: (mid: string) => (mid === "m-A" ? "Changi" : undefined),
  } as never);
  const r = await a.ask({ screen: "operate", mission_id: "m-A", text: "try again", by: "human:cheng" });
  assert.deepEqual(acts, [["m-A", "try again", "human:cheng"]]);
  assert.equal(r.say, "Changi: Retrying step 2 on effibit01.");
  assert.ok(r.say.startsWith("Changi:"));
  assert.doesNotMatch(r.say, /Overlord/);
  assert.equal(s.prompts.length, 0, "runTurn is never called");
  const hist = await a.history("operate", "m-A");
  assert.ok(hist.some((m) => m.role === "owner" && m.text === "try again"), JSON.stringify(hist));
  assert.ok(hist.some((m) => m.role === "agent" && m.text === "Changi: Retrying step 2 on effibit01."), JSON.stringify(hist));
});

test("R194: mission words with no step waiting (missionAct null) go on to the helper as an ordinary message", async () => {
  const s = scripted([JSON.stringify({ say: "Nothing waits.", patch: null })]);
  let acted = 0;
  const a = createAssist({ runTurn: s.runTurn, missionAct: async () => (acted++, null), missionName: () => "Changi" } as never);
  const r = await a.ask({ screen: "operate", mission_id: "m-A", text: "skip", by: "human:cheng" });
  assert.equal(acted, 1);
  assert.equal(s.prompts.length, 1);
  assert.match(r.say, /^Changi: Nothing waits\./);
});

// ---- 3. the Overlord chat never talks for a live mission ----------------------------------------------------------------------------

test("R194: 'try again' in the Overlord chat while Changi waits: no missionAct, no model, 'That belongs to Changi's chat'", async () => {
  const s = scripted([JSON.stringify({ say: "Hello, I am the Overlord helper.", patch: null })]);
  const acts: string[] = [];
  const a = createAssist({
    runTurn: s.runTurn,
    missionAct: async (mid: string) => (acts.push(mid), "Retrying step 2 on effibit01."),
    missionName: () => "Changi",
    liveMissions: () => [{ mission_id: "m-A", name: "Changi", waiting: true }],
  } as never);
  const r = await a.ask({ screen: "operate", text: "try again", by: "human:cheng" });
  assert.equal(r.say, "That belongs to Changi's chat (Talk to -> Changi).");
  const named = await a.ask({ screen: "operate", text: "how is the Changi mission going", by: "human:cheng" });
  assert.equal(named.say, "That belongs to Changi's chat (Talk to -> Changi).");
  assert.deepEqual(acts, []);
  assert.equal(s.prompts.length, 0, "runTurn not called for words about a live mission");
  const plain = await a.ask({ screen: "operate", text: "what machines are online", by: "human:cheng" });
  assert.equal(s.prompts.length, 1, "ordinary Overlord words still reach the model");
  assert.match(plain.say, /Hello, I am the Overlord helper\./);
});

// ---- 4. the helper of a mission's chat reads only the mission machine's tab ---------------------------------------------------------

function tabFixture(replies: string[], canvas: Array<{ node: string; pane_id: string }>, effOk = false) {
  const s = scripted(replies);
  const ops: PaneOp[] = [];
  const a = createAssist({
    runTurn: s.runTurn,
    missionName: () => "Changi",
    missionMachine: () => ({ node: "n-eff", name: "effibit01" }),
    mainNode: () => "n-local",
    paneAct: async (op: PaneOp) => {
      ops.push(op);
      if (op.node === "n-eff" && !effOk) throw new Error("no read route answers");
      return '<untrusted source="pane">[e1] heading "Live Flights ON"</untrusted>';
    },
  } as never);
  const ask = () =>
    a.ask({
      screen: "operate",
      mission_id: "m-A",
      text: "what step is it on?",
      by: "human:cheng",
      context: { main_canvas: { node_id: "n-local", pane_id: "p-god", url: "https://god.example.test" }, second_canvas: null },
      canvas,
    });
  return { s, ops, ask };
}

test("R194: the main canvas on the Overlord's own machine is never read for mission A; with no read the reply says 'I cannot see effibit01's tab'", async () => {
  const f = tabFixture([JSON.stringify({ say: "It is on step 3.", patch: null })], [{ node: "n-local", pane_id: "p-god" }]);
  const r = await f.ask();
  assert.deepEqual(f.ops.filter((o) => o.node === "n-local"), [], "the God's Eye View tab on n-local is never read");
  assert.ok(r.say.includes(cannotSeeTabLine("effibit01")), r.say);
  assert.ok(r.say.includes("I cannot see effibit01's tab right now."));
  assert.ok(r.say.startsWith("Changi:"), r.say);
  assert.equal(f.s.prompts.length, 1);
  assert.doesNotMatch(f.s.prompts[0]!, /p-god/, "the prompt does not name the other machine's pane");
});

type ChatMachine = { node: string; name: string; here: boolean; cannot_see?: string };

/** Asks mission A's chat once; the turn's agent clicks p-god with the real pane tool, guarded by the real node handler. */
async function clickTurn(canvas: Array<{ node: string; pane_id: string }>, effOk: boolean) {
  const methods: string[] = [];
  const recordingCore: PaneCore = {
    async call<R>(method: string): Promise<R> {
      methods.push(method);
      if (method === "pane.act") return { ok: true, step: 1, kind: "click", summary: "clicked e3" } as R;
      if (method === "pane.list") return { panes: [{ pane_id: "p-god", agent_id: "overlord-assist", app: "https://god.example.test", url: "https://god.example.test/", lease: { state: "agent", holder: "overlord-assist" } }] } as R;
      return {} as R;
    },
  };
  let toolText = "";
  const runTurn = async (_prompt: string, opts: AssistTurnOptions) => {
    (wire as { noteChatMachine?: (sid: string, m: ChatMachine | undefined) => void }).noteChatMachine?.(opts.session_id, (opts as { machine?: ChatMachine }).machine);
    const reg = new Registry();
    for (const t of agentPaneTools(new CorePaneHost(recordingCore))) reg.register(t);
    const home = tmp();
    const tool_call_id = "tc-click";
    const args = { pane_id: "p-god", kind: "click", ref: "e3" };
    opts.onEvent?.({ type: "tool_execution_start", data: { tool_call_id, tool: "pane_act", args } });
    const res = await reg.runTool("pane_act", args, { agentId: "overlord-assist", sessionId: opts.session_id, workspace: home, home, toolCallId: tool_call_id, core: { busRequest: (m, p) => wire.fleetWorkBusHandlers()[m]!("overlord-assist", p) } });
    toolText = res.content.map((c) => (c.type === "text" ? c.text : "")).join("");
    opts.onEvent?.({ type: "tool_execution_end", data: { tool_call_id, ok: !res.details.isError, summary: toolText } });
    return { text: "Clicking Layers.", stop_reason: "end" };
  };
  const a = createAssist({
    runTurn,
    missionName: () => "Changi",
    missionMachine: () => ({ node: "n-eff", name: "effibit01" }),
    mainNode: () => "n-local",
    paneAct: async (op: { node?: string }) => {
      if (op.node === "n-eff" && !effOk) throw new Error("no read route answers");
      return '<untrusted source="pane">[e1] heading "Live Flights ON"</untrusted>';
    },
  } as never);
  const r = await a.ask({
    screen: "operate",
    mission_id: "m-A",
    text: "what step is it on?",
    by: "human:cheng",
    context: { main_canvas: { node_id: "n-local", pane_id: "p-god", url: "https://god.example.test" }, second_canvas: null },
    canvas,
  });
  return { say: r.say, toolText, methods };
}

test("a mission chat may not click a pane on another machine (refused by the pane tool)", async () => {
  const r = await clickTurn([{ node: "n-local", pane_id: "p-god" }], false);
  assert.ok(r.toolText.includes("E_FORBIDDEN refused: I cannot see effibit01's tab right now."), r.toolText);
  assert.ok(!r.methods.includes("pane.act"), r.methods.join(","));
  assert.match(r.say, /Could not do it: click on n-local/);
  assert.ok(r.say.includes("Could not do it: click on n-local. refused: I cannot see effibit01's tab right now."), r.say);
  assert.ok(r.say.includes("I cannot see effibit01's tab right now."), r.say);
});

test("a mission chat that can read its machine's tab still may not click a pane on this machine", async () => {
  const r = await clickTurn([{ node: "n-eff", pane_id: "p-eff" }], true);
  assert.ok(r.say.includes("Could not do it: click on n-local. refused: that pane is on n-local, not on effibit01, the machine of this mission."), r.say);
  assert.ok(!r.methods.includes("pane.act"), r.methods.join(","));
});

test("R194: a canvas pane on the mission's machine whose snapshot works IS read, and no 'cannot see' line", async () => {
  const f = tabFixture([JSON.stringify({ say: "It is on step 3.", patch: null })], [{ node: "n-local", pane_id: "p-god" }, { node: "n-eff", pane_id: "p-eff" }], true);
  const r = await f.ask();
  assert.deepEqual(f.ops.filter((o) => o.node === "n-local"), []);
  assert.ok(f.ops.some((o) => o.node === "n-eff" && o.pane_id === "p-eff" && o.kind === "snapshot"), JSON.stringify(f.ops));
  assert.doesNotMatch(r.say, /cannot see/);
  assert.match(f.s.prompts[0]!, /Live Flights ON/, "the page read is in the prompt");
  assert.doesNotMatch(f.s.prompts[0]!, /p-god/);
});

// ---- 5. MissionChat: the words steer only this mission's waiting task ----------------------------------------------------------------

const QUESTION = pausedQuestion({ step: 2, steps: 5, instruction: "Turn the live flights layer on", done_when: "Live Flights reads ON", tried: ["skill", "agent"], evidence: 'page "God\'s Eye View"' });

function chatFixture(opts: { waitingTask?: (mid: string) => { task_id: string; step?: number } | undefined } = {}) {
  const tasks: Record<string, ChatTask> = {
    "t-A": { task_id: "t-A", mission_id: "m-A", assignee: "minion:n-eff", state: "running", instruction: "Track aircraft leaving Changi" },
    "t-B": { task_id: "t-B", mission_id: "m-B", assignee: "minion:n-linux", state: "running", instruction: "Check the order list" },
  };
  const sent: Array<{ kind: string; to: string; payload: Record<string, unknown> }> = [];
  let n = 0;
  let seq = 0;
  const chat = new MissionChat({
    append: async (evs) => evs.map(() => ({ event_id: `L${++seq}`, seq: 1000 + seq, hash: "h" })),
    fleet: { send: async (m) => void sent.push(m) },
    tasks: { get: (id) => tasks[id] ?? null, list: (mid) => Object.values(tasks).filter((t) => t.mission_id === mid), create: async () => ({ task: { task_id: "new" } }) },
    approvals: { decide: async () => undefined },
    alerts: new Alerts({ notifications: memoryNotifications(), interests: () => [] }),
    selfNode: () => "n-local",
    machineName: (node) => (node === "n-eff" ? "effibit01" : node === "n-linux" ? "trellis-demo-mn" : undefined),
    newMsgId: () => `c${++n}`,
    ...(opts.waitingTask ? { waitingTask: opts.waitingTask } : {}),
  });
  return { chat, sent, tasks };
}

async function progress(chat: MissionChat, seq: number, task_id: string, text: string): Promise<void> {
  await chat.apply({ seq, event_id: `p${seq}`, kind: "task_progress", ts: "2026-12-10T08:00:00Z", payload: { task_id, run_id: "r1", text } });
}

test("R194: MissionChat post 'try again' (no `to`) steers the waiting task of m-A only and says 'Retrying step 2 on effibit01.'", async () => {
  const f = chatFixture();
  await progress(f.chat, 1, "t-A", "Step 1 of 5: Open the map");
  await progress(f.chat, 2, "t-B", "Step 1 of 2: Open the order list");
  await progress(f.chat, 3, "t-A", QUESTION);
  await f.chat.post("m-A", { text: "try again" }, "human:cheng");
  const steers = f.sent.filter((m) => m.kind === "task.steer");
  assert.equal(steers.length, 1, JSON.stringify(f.sent));
  assert.equal(steers[0]!.to, "n-eff");
  assert.equal(steers[0]!.payload["task_id"], "t-A");
  assert.equal(steers[0]!.payload["text"], "try again");
  assert.ok(f.chat.list("m-A").some((m) => m.text === "Retrying step 2 on effibit01."), JSON.stringify(f.chat.list("m-A").map((m) => m.text)));
  // m-B has no step waiting: no steer to t-B (nor to t-A)
  await f.chat.post("m-B", { text: "try again" }, "human:cheng");
  assert.equal(f.sent.filter((m) => m.kind === "task.steer").length, 1, JSON.stringify(f.sent));
  assert.ok(!f.sent.some((m) => m.payload["task_id"] === "t-B"));
  assert.ok(!f.chat.list("m-B").some((m) => /Retrying/.test(m.text)));
  // a question is no answer
  assert.equal(await f.chat.answerWaiting("m-A", "why did it stop?", "human:cheng"), null);
  assert.equal(f.sent.filter((m) => m.kind === "task.steer").length, 1);
  // Skip answers too, by the same way
  const skip = await f.chat.answerWaiting("m-A", "Skip", "human:cheng");
  assert.deepEqual(skip, { said: "Skipping step 2 on effibit01; going on to the next step.", word: "skip", task_id: "t-A" });
});

test("R194: MissionChat with waitingTask uses it, and never steers a task of another mission it names", async () => {
  const f = chatFixture({ waitingTask: (mid) => (mid === "m-A" ? { task_id: "t-A", step: 4 } : mid === "m-B" ? { task_id: "t-A", step: 1 } : undefined) });
  const r = await f.chat.answerWaiting("m-A", "try again", "human:cheng");
  assert.deepEqual(r, { said: "Retrying step 4 on effibit01.", word: "retry", task_id: "t-A" });
  assert.equal(await f.chat.answerWaiting("m-B", "try again", "human:cheng"), null, "t-A is not m-B's task");
  assert.equal(f.sent.filter((m) => m.kind === "task.steer").length, 1);
  f.tasks["t-A"]!.state = "done";
  assert.equal(await f.chat.answerWaiting("m-A", "try again", "human:cheng"), null, "a task that ended waits for nothing");
});

// ---- 6. mission_words -----------------------------------------------------------------------------------------------------------

test("R194: missionWordOf takes the runner's short answers and nothing else", () => {
  assert.equal(missionWordOf("try again"), "retry");
  assert.equal(missionWordOf("Skip"), "skip");
  assert.equal(missionWordOf("again"), "retry");
  assert.equal(missionWordOf("Retry."), "retry");
  assert.equal(missionWordOf("why did it stop?"), undefined);
  assert.equal(missionWordOf("don't stop"), undefined);
  assert.equal(missionWordOf("please try again with the other layer and then tell me what it shows"), undefined);
  assert.equal(missionWordOf("hello"), undefined);
  assert.equal(missionWordOf(42), undefined);
  assert.equal(missionWordReply("retry", { step: 2, machine: "effibit01" }), "Retrying step 2 on effibit01.");
  assert.equal(missionWordReply("retry", {}), "Retrying the step.");
  assert.equal(belongsToMissionLine("Changi"), "That belongs to Changi's chat (Talk to -> Changi).");
  assert.equal(cannotSeeTabLine("effibit01"), "I cannot see effibit01's tab right now.");
  const live = [{ mission_id: "m-A", name: "Changi", waiting: false }, { mission_id: "m-B", name: "Bravo", waiting: true }];
  assert.equal(missionAbout("try again", live)?.mission_id, "m-B", "the waiting one");
  assert.equal(missionAbout("how is changi doing", live)?.mission_id, "m-A", "named one");
  assert.equal(missionAbout("Changiairport", live), undefined, "a name inside a word is not the name");
  assert.equal(missionAbout("what machines are online", live), undefined);
});

// ---- 7. mission card asks (card t_9ae0d5fa): a card ask is a chat approval of its own mission's chat only ------------------------------
// assist/approvals.ts: notice kind "card" / "card_info" with mission_id, task_id, choices; setCardAnswer; cardAskReporter.

import * as approvalsModule from "./approvals.ts";
import type { ChatApprovals } from "./approvals.ts";

type CardAnswer = { task_id: string; mission_id: string; node?: string; text: string; by: string };
type CardChat = ChatApprovals & { setCardAnswer?: (fn: (p: CardAnswer) => Promise<unknown>) => void };
type Reporter = (kind: string, payload: Record<string, unknown>) => void;

const CARD_CHOICES = ["approve", "change", "skip", "deny"] as const;
const CARD_TITLE = "Route Marina Bay Sands to Sentosa in OSIRIS";
const cardNotice = (over: Record<string, unknown> = {}): ApprovalNoticeIn =>
  ({ request_id: "run:card:1", state: "pending", pane_id: "", step: 1, kind: "card", label: "Card 1", summary: CARD_TITLE, wait_ms: 30 * 60_000, deadline: T0 + 30 * 60_000, mission_id: "m-A", task_id: "t-A", choices: [...CARD_CHOICES], node: "n-eff", ...over }) as ApprovalNoticeIn;

function cardChat() {
  let t = T0;
  const chat = createChatApprovals({ runApprovals: null, decide: async () => undefined, now: () => new Date(t), timer: () => () => {} }) as CardChat;
  const calls: CardAnswer[] = [];
  const answer = (fn: (p: CardAnswer) => Promise<unknown>): void => {
    assert.equal(typeof chat.setCardAnswer, "function", "ChatApprovals.setCardAnswer exists");
    chat.setCardAnswer!(fn);
  };
  const of = (id = "run:card:1") => chat.messages().find((m) => m.approval.request_id === id)?.approval;
  return { chat, calls, answer, of, ok: (p: CardAnswer) => (calls.push(p), Promise.resolve()), advance: (ms: number) => void (t += ms) };
}

function reporterOf(): { got: ApprovalNoticeIn[]; report: Reporter } {
  const mod = approvalsModule as unknown as { cardAskReporter?: (a: Pick<ChatApprovals, "notice">) => Reporter };
  assert.equal(typeof mod.cardAskReporter, "function", "approvals.ts exports cardAskReporter");
  const got: ApprovalNoticeIn[] = [];
  return { got, report: mod.cardAskReporter!({ notice: (n) => void got.push(n) }) };
}

const CARD_ASK_TEXT = `Waiting for the owner's approval on effibit01 (Apprentice mode) before card 1 of 2: ${CARD_TITLE}. Find the driving route. Say Approve to run it, or "change to <your words>" to change it. Reply Retry (run this card), Skip (leave this card out) or Stop (end the mission).`;
const INFO_ASK_TEXT = `I stopped at card 1 of 2: "${CARD_TITLE}". Which Sentosa? (Sentosa Island / Sentosa Cove) Nothing else is running. Answer in your own words. Reply Retry (go on without an answer), Skip (leave this card out) or Stop (end the mission).`;
const askOf = (task_id: string, kind: "card" | "needs_info" | "gate", extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  task_id,
  run_id: `r-${task_id}`,
  mission_id: "m-A",
  text: kind === "card" ? CARD_ASK_TEXT : INFO_ASK_TEXT,
  ask: kind === "card" ? { kind, choices: ["Approve", "Change", "Skip", "Stop"], card_id: "m-A/c1" } : kind === "needs_info" ? { kind, question: "Which Sentosa?", choices: ["Sentosa Island", "Sentosa Cove"], card_id: "m-A/c1" } : { kind, choices: ["Retry", "Accept", "Stop"], card_id: "m-A/c1" },
  ...extra,
});

test("R194 card ask: a card notice of m-A shows once in m-A's chat with 4 choices, never in General nor m-B's; 'stop' in m-B's chat leaves it open", async () => {
  const f = approvalsFixture();
  f.chat.notice(cardNotice());
  const deps = { approvals: f.chat } as unknown as AssistApiDeps;
  const inA = approvalsForChat(deps, "m-A").filter((m) => m.approval.request_id === "run:card:1");
  assert.equal(inA.length, 1, "once in m-A's chat");
  assert.equal(inA[0]!.approval.mission_id, "m-A");
  assert.deepEqual(inA[0]!.approval.choices, [...CARD_CHOICES]);
  assert.ok(!ids(approvalsForChat(deps, undefined)).includes("run:card:1"), "never in the General chat");
  assert.ok(!ids(approvalsForChat(deps, "m-B")).includes("run:card:1"), "never in m-B's chat");
  const assist = { history: async () => [], ask: async () => ({ msg_id: "x", say: "ok", patch: null }) } as never;
  await withServer(
    (req, res) => handleAssist(req, res, { assist, owner: () => "human:cheng", approvals: f.chat }),
    async (base) => {
      await fetch(`${base}/mission/api/assist`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ screen: "operate", mission_id: "m-B", text: "stop" }) });
    },
  );
  assert.equal(f.chat.messages().find((m) => m.approval.request_id === "run:card:1")?.approval.state, "pending", "m-B's stop does not close m-A's card ask");
});

test("R194 card ask: decide sends the runner's words (card and card_info) and sets the state; change keeps the note; subscribers hear the decision", async () => {
  const table: Array<[string, "approve" | "change" | "skip" | "deny", string | undefined, string, string]> = [
    ["card", "approve", undefined, "Approve", "approved"],
    ["card", "change", "skip tolls", "change this card to skip tolls", "changed"],
    ["card", "skip", undefined, "Skip", "skipped"],
    ["card", "deny", undefined, "Stop", "denied"],
    ["card_info", "approve", undefined, "Retry", "approved"],
    ["card_info", "change", "bus stop", "My answer is: bus stop", "changed"],
    ["card_info", "skip", undefined, "Skip", "skipped"],
    ["card_info", "deny", undefined, "Stop", "denied"],
  ];
  for (const [kind, decision, note, text, state] of table) {
    const c = cardChat();
    c.answer(c.ok);
    c.chat.notice(cardNotice({ kind }));
    const heard: ApprovalNoticeIn[] = [];
    c.chat.subscribe((n) => void heard.push(n));
    const r = await c.chat.decide("run:card:1", decision, "human:cheng", note);
    const what = `${kind} ${decision}`;
    assert.equal(r.state, state, what);
    assert.deepEqual(c.calls, [{ task_id: "t-A", mission_id: "m-A", node: "n-eff", text, by: "human:cheng" }], what);
    assert.equal(c.of()?.state, state, what);
    if (note) assert.equal(c.of()?.edited_text, note, what);
    assert.equal(heard.at(-1)?.request_id, "run:card:1", what);
    assert.equal(heard.at(-1)?.state, state, `${what}: the minion's subscribers (forward to the overlord) hear the decision`);
  }
});

test("R194 card ask: change without words, a failed answer and no answer way all leave it pending; it can be decided later", async () => {
  const c = cardChat();
  c.chat.notice(cardNotice());
  await assert.rejects(c.chat.decide("run:card:1", "approve", "human:cheng"), "no answer way set");
  assert.equal(c.of()?.state, "pending");
  c.answer(c.ok);
  await assert.rejects(c.chat.decide("run:card:1", "change", "human:cheng", "  "), (e: { code?: string }) => e.code === "E_BAD_REQUEST");
  assert.deepEqual(c.calls, [], "change without a note sends nothing");
  c.answer(async () => {
    throw new Error("link down");
  });
  await assert.rejects(c.chat.decide("run:card:1", "approve", "human:cheng"));
  assert.equal(c.of()?.state, "pending", "a failed answer stays pending");
  c.answer(c.ok);
  assert.equal((await c.chat.decide("run:card:1", "approve", "human:cheng")).state, "approved");
  assert.equal(c.calls.length, 1);
});

test("R194 card ask: waits 30 minutes (not 15); a closed one is never changed by a later notice; a closed notice for an unknown id is ignored", () => {
  const c = cardChat();
  c.chat.notice(cardNotice());
  c.advance(20 * 60_000);
  assert.equal(c.of()?.state, "pending", "still pending at +20 min");
  c.advance(11 * 60_000);
  assert.equal(c.of()?.state, "expired", "ran out at +31 min");
  c.chat.notice(cardNotice());
  assert.equal(c.of()?.state, "expired", "a later notice does not reopen it");
  const d = cardChat();
  d.chat.notice(cardNotice());
  assert.equal(d.chat.cancel("run:card:1"), true);
  d.chat.notice(cardNotice());
  d.chat.notice(cardNotice({ state: "approved" }));
  assert.equal(d.of()?.state, "cancelled", "closed stays closed");
  d.chat.notice(cardNotice({ request_id: "run:card:zz", state: "cancelled" }));
  assert.equal(d.of("run:card:zz"), undefined, "a closed notice for an unknown id is ignored");
});

test("R194 cardAskReporter: card and needs_info asks become pending notices (unique run:card: ids, 4 choices, no typed-reply words); gate asks none", () => {
  const { got, report } = reporterOf();
  report("task.progress", askOf("t-A", "card"));
  assert.equal(got.length, 1);
  const a = got[0]! as ApprovalNoticeIn & { mission_id?: string; task_id?: string; choices?: string[] };
  assert.equal(a.state, "pending");
  assert.equal(a.kind, "card");
  assert.ok(a.request_id.startsWith("run:card:"), a.request_id);
  assert.equal(a.mission_id, "m-A");
  assert.equal(a.task_id, "t-A");
  assert.deepEqual(a.choices, [...CARD_CHOICES]);
  assert.ok(a.summary.includes(CARD_TITLE), a.summary);
  assert.doesNotMatch(a.summary, /Reply Retry/);
  report("task.progress", askOf("t-B", "needs_info"));
  const q = got.at(-1)! as ApprovalNoticeIn & { choices?: string[] };
  assert.equal(q.kind, "card_info");
  assert.equal(q.state, "pending");
  assert.notEqual(q.request_id, a.request_id, "unique per ask");
  assert.deepEqual(q.choices, [...CARD_CHOICES]);
  assert.match(q.summary, /Which Sentosa\?/);
  assert.doesNotMatch(q.summary, /Reply Retry/);
  const n = got.length;
  report("task.progress", askOf("t-C", "gate"));
  report("task.progress", askOf("t-D", "card", { mission_id: undefined }));
  report("task.progress", askOf("", "card"));
  assert.equal(got.length, n, "a gate ask, or an ask without mission_id / task_id, makes no approval");
});

test("R194 cardAskReporter: a task's open ask closes (cancelled) when the card moves on, ends, or asks again; talk and other tasks do not close it", () => {
  const closers: Array<[string, Record<string, unknown>]> = [
    ["task.result", { task_id: "t-A", run_id: "r-t-A", outcome: "review" }],
    ["task.blocked", { task_id: "t-A", run_id: "r-t-A", block_reason: "owner_stopped" }],
    ["task.progress", { task_id: "t-A", run_id: "r-t-A", mission_id: "m-A", text: "Card 1 · clicked Search" }],
    ["task.progress", { task_id: "t-A", run_id: "r-t-A", mission_id: "m-A", text: "Card 1 done. The drive takes 18 minutes." }],
    ["task.progress", { task_id: "t-A", run_id: "r-t-A", mission_id: "m-A", text: "Card 1 skipped by the owner." }],
  ];
  for (const [kind, payload] of closers) {
    const { got, report } = reporterOf();
    report("task.progress", askOf("t-A", "card"));
    const id = got[0]!.request_id;
    // none of these close it
    report("task.progress", { task_id: "t-A", run_id: "r-t-A", mission_id: "m-A", text: "The map shows Singapore." });
    report("task.progress", { task_id: "t-A", run_id: "r-t-A", mission_id: "m-A", text: "Card 1 of 2 on effibit01: Route" });
    report("task.result", { task_id: "t-B", run_id: "r-t-B", outcome: "review" });
    report("task.progress", { task_id: "t-B", run_id: "r-t-B", mission_id: "m-A", text: "Card 1 · clicked Search" });
    assert.equal(got.length, 1, `${kind} ${String(payload["text"] ?? "")}: nothing closed it yet`);
    report(kind, payload);
    assert.deepEqual([got.at(-1)?.request_id, got.at(-1)?.state], [id, "cancelled"], `${kind} ${String(payload["text"] ?? "")}`);
  }
  const { got, report } = reporterOf();
  report("task.progress", askOf("t-A", "card"));
  const first = got[0]!.request_id;
  report("task.progress", askOf("t-A", "needs_info"));
  assert.ok(got.some((n) => n.request_id === first && n.state === "cancelled"), "a newer ask closes the older one");
  const newer = got.find((n) => n.request_id !== first && n.state === "pending");
  assert.ok(newer, "the newer ask is pending");
});
