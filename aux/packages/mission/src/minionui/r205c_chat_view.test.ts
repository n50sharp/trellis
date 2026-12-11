// R205-C (v1.1.2; research/v1.1-memory-skills/07-r205-one-agent-per-minion.md sections 2.4 and 3): a minion page's mission chat is a
// VIEW of that mission's agent session, read from the ledger and kept across restarts: the owner's lines, the agent's replies to them,
// the step lines (task.progress) and the mission's approvals. New chat only hides older lines; the session stays.
// Rig from r196_mission_chat.test.ts: real createMinionUi on a real http server and a real temp stateDir, plus a ledger in an array.
// "Page server restart" = close the server and build a NEW createMinionUi on the same stateDir and ledger with a fresh work recorder.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { minion } from "@trellis/fleet";

import { createMinionUi } from "./index.ts";
import { createRunApprovals, runApprovals } from "../trust/run_approvals.ts";
import { createWorkRecorder } from "../chat/task_context.ts";
import { createMissionRunner } from "../runner/run.ts";
import type { MissionAgentPort } from "../runner/types.ts";

const dirs: string[] = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const TALK = "The owner is talking to you in this mission's chat";
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function until(f: () => boolean | Promise<boolean>, what: string, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await f())) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

type Row = { seq: number; kind: string; ts: string; session_id?: string; turn_id?: string; payload: Record<string, unknown> };
type NewRow = { kind: string; session_id?: string; turn_id?: string; ts?: string; payload: Record<string, unknown> };

function fakeLedger() {
  const rows: Row[] = [];
  const add = (e: NewRow): Row => {
    const row: Row = { ...e, seq: rows.length + 1, ts: e.ts ?? new Date().toISOString() };
    rows.push(row);
    return row;
  };
  return {
    rows,
    add,
    port: {
      read: async (p: { from_seq: number; limit: number; filter: { kinds: string[]; session_id?: string } }) => ({
        events: rows
          .filter((r) => r.seq >= p.from_seq && p.filter.kinds.includes(r.kind) && (p.filter.session_id === undefined || r.session_id === p.filter.session_id))
          .slice(0, p.limit),
      }),
      append: async (events: NewRow[]) => events.map((e) => ({ seq: add(e).seq })),
    },
  };
}
type Ledger = ReturnType<typeof fakeLedger>;

const text = (t: string) => [{ type: "text", text: t }];
/** The talk turn's prompt as runner/run.ts #talkText builds it: the fixed first words, the plan, then the owner's words last. */
const talkPrompt = (words: string) => `${TALK}. Answer them in a few short plain sentences.\nMission m1, task t1.\nThe owner (human:sam) said: ${words}`;
const userMsg = (l: Ledger, session_id: string, turn_id: string, t: string, ts?: string) => l.add({ kind: "user_msg", session_id, turn_id, ...(ts ? { ts } : {}), payload: { content: text(t) } });
const agentMsg = (l: Ledger, session_id: string, turn_id: string, t: string, ts?: string) => l.add({ kind: "assistant_msg", session_id, turn_id, ...(ts ? { ts } : {}), payload: { content: text(t), model: "fake" } });
const progressRow = (l: Ledger, mission_id: string, t: string, ts = new Date().toISOString()) => l.add({ kind: "task_progress", ts, payload: { task_id: "t1", mission_id, text: t, at: ts } });
const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();

const assign = (task_id: string, mission_id: string) => ({ task_id, mission_id, body: JSON.stringify({ mission_id, mission_name: `Mission ${mission_id}`, instruction: "Open the map", steps: ["Open the map"] }) });

async function start(o: { stateDir?: string; ledger?: Ledger; steer?: (p: { task_id: string; text: string; by: string }) => Promise<unknown> } = {}) {
  const stateDir = o.stateDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "minionui-r205c-"));
  if (!o.stateDir) dirs.push(stateDir);
  const ledger = o.ledger ?? fakeLedger();
  const w = createWorkRecorder();
  const ra = createRunApprovals();
  const steered: Array<{ task_id: string; text: string; by: string }> = [];
  const deps = {
    stateDir,
    join: async () => ({ state: "joined" as const, overlord: "o1" }),
    login: () => "sam",
    runApprovals: ra,
    chat: { history: () => [], ask: async () => "machine answer" },
    workLines: () => w.lines!(),
    missionFeed: () => w.feed!(),
    missionWork: () => w.tasks(),
    steer: o.steer ?? (async (p: { task_id: string; text: string; by: string }) => void steered.push(p)),
    missionLedger: ledger.port,
  };
  const ui = createMinionUi(deps);
  const server = http.createServer((req, res) => void ui.handle(req, res).then((ok) => ok || res.writeHead(404).end()));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const call = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: body === undefined ? {} : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  const chat = async (mission: string) => (await call("GET", `/mission/api/assist?screen=operate&mission_id=${mission}`)).body;
  const messages = async (mission: string) => (await chat(mission)).messages as any[];
  const say = async (mission_id: string, words: string) => {
    const r = await call("POST", "/mission/api/assist", { screen: "operate", mission_id, text: words });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body as { msg_id: string; say: string };
  };
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  };
  return { stateDir, ledger, w, ra, steered, call, chat, messages, say, close, restart: async () => (await close(), start({ stateDir, ledger, ...(o.steer ? { steer: o.steer } : {}) })) };
}

const owners = (msgs: any[]): string[] => msgs.filter((m) => m.role === "owner").map((m) => m.text);
const having = (msgs: any[], part: string): any[] => msgs.filter((m) => !m.approval && String(m.text).includes(part));
const dump = (msgs: any[]): string => JSON.stringify(msgs.map((m) => [m.role, m.text]));

test("R205-C: the owner's line and the agent's reply survive a page server restart, each exactly once; another mission shows none of them", async (t) => {
  let s = await start();
  t.after(() => s.close());
  s.w.assign(assign("t1", "m1"));
  s.w.event("task.claim", { task_id: "t1" });
  const sent = await s.say("m1", "use the top menu");
  const records = s.ledger.rows.filter((r) => r.kind === "follow_up");
  assert.equal(records.length, 1, "the page appends one record of the words");
  assert.equal(records[0]!.session_id, "mission:m1");
  assert.equal(records[0]!.payload["mission_chat"], true);
  assert.equal(records[0]!.payload["text"], "use the top menu");
  assert.equal(records[0]!.payload["say"], sent.say);
  assert.equal(records[0]!.payload["by"], "human:sam");
  assert.equal(sent.msg_id, `ma-${records[0]!.payload["id"]}`);
  userMsg(s.ledger, "mission:m1", "t1-owner-1", talkPrompt("use the top menu"));
  agentMsg(s.ledger, "mission:m1", "t1-owner-1", "I will use the top menu.");
  // words sent from the overlord reach the session only, with no page record
  userMsg(s.ledger, "mission:m1", "t1-owner-2", `${TALK}.\nThe owner said: and then zoom in`);

  const check = async (when: string) => {
    const msgs = await s.messages("m1");
    assert.deepEqual(owners(msgs), ["use the top menu", "and then zoom in"], `${when}: ${dump(msgs)}`);
    assert.equal(msgs.find((m) => m.text === "use the top menu").msg_id, `mo-${records[0]!.payload["id"]}`, when);
    assert.equal(having(msgs, "I will use the top menu.").length, 1, `${when}: ${dump(msgs)}`);
    const reply = having(msgs, "I will use the top menu.")[0];
    assert.equal(reply.role, "agent", when);
    assert.equal(reply.mission_line, true, when);
    assert.equal(msgs.filter((m) => m.msg_id === sent.msg_id).length, 1, `${when}: the acknowledgement line`);
    assert.equal(having(msgs, TALK).length, 0, `${when}: the prompt is not shown`);
    const other = await s.messages("m2");
    assert.deepEqual(other.filter((m) => !m.approval), [], `${when}: m2 shows nothing of m1`);
  };
  await check("before the restart");
  s = await s.restart();
  await check("after the restart");
});

test("R205-C: New chat hides older lines, also after a restart; the agent session goes on and nothing is appended to the ledger", async (t) => {
  let s = await start();
  t.after(() => s.close());
  s.w.assign(assign("t1", "m1"));
  s.w.event("task.claim", { task_id: "t1" });
  userMsg(s.ledger, "mission:m1", "t1-owner-1", talkPrompt("old words"), ago(60));
  agentMsg(s.ledger, "mission:m1", "t1-owner-1", "old answer", ago(59));
  progressRow(s.ledger, "m1", "old step line", ago(58));
  await s.say("m1", "older page words");
  const pending = s.ra.request({ mission_id: "m1", task_id: "t1", minion: "here", what: "click Search" });
  const before = await s.chat("m1");
  for (const part of ["old words", "old answer", "old step line", "older page words"]) assert.equal(having(before.messages, part).length, 1, `${part}: ${dump(before.messages)}`);

  await sleep(10);
  const rows = s.ledger.rows.length;
  const fresh = await s.call("POST", "/mission/api/assist/new", { mission_id: "m1" });
  assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
  assert.ok(fresh.body.session_id);
  assert.notEqual(fresh.body.session_id, before.session_id);
  assert.equal(s.ledger.rows.length, rows, "New chat appends nothing");
  const emptied = await s.messages("m1");
  assert.deepEqual(emptied.filter((m) => !m.approval), [], dump(emptied));
  assert.deepEqual(emptied.filter((m) => m.approval).map((m) => m.approval.request_id), [pending.approval.id], "a pending approval stays");

  await sleep(10);
  await s.say("m1", "newer words");
  assert.deepEqual(s.steered.at(-1), { task_id: "t1", text: "newer words", by: "human:sam" });
  assert.deepEqual(owners(await s.messages("m1")), ["newer words"]);
  assert.equal(s.ledger.rows.at(-1)!.session_id, "mission:m1", "the same agent session");

  s = await s.restart();
  const later = await s.messages("m1");
  assert.deepEqual(owners(later), ["newer words"], dump(later));
  for (const part of ["old words", "old answer", "old step line", "older page words"]) assert.equal(having(later, part).length, 0, `${part}: ${dump(later)}`);
});

test("R205-C: the lines of later segments (mission:m1:2, :3) are in the same chat, in time order", async (t) => {
  const s = await start();
  t.after(() => s.close());
  userMsg(s.ledger, "mission:m1:2", "b", talkPrompt("second words"), ago(40));
  agentMsg(s.ledger, "mission:m1:2", "b", "second answer", ago(39));
  userMsg(s.ledger, "mission:m1", "a", talkPrompt("first words"), ago(60));
  agentMsg(s.ledger, "mission:m1", "a", "first answer", ago(59));
  progressRow(s.ledger, "m1", "a step line between", ago(50));
  userMsg(s.ledger, "mission:m1:3", "c", talkPrompt("third words"), ago(20));
  agentMsg(s.ledger, "mission:m1:3", "c", "third answer", ago(19));
  userMsg(s.ledger, "mission:m10", "z", talkPrompt("words of another mission"), ago(10));
  const msgs = await s.messages("m1");
  assert.deepEqual(msgs.map((m) => m.text), ["first words", "first answer", "a step line between", "second words", "second answer", "third words", "third answer"], dump(msgs));
});

test("R205-C: words steered into a running step show with that turn's final reply; other step turns, tool calls and progress messages do not", async (t) => {
  const s = await start();
  t.after(() => s.close());
  const sid = "mission:m1";
  userMsg(s.ledger, sid, "step-2", "Do ONLY this step now: show the departures board", ago(60));
  s.ledger.add({ kind: "steer", session_id: sid, turn_id: "step-2", ts: ago(55), payload: { text: "use the search box at the top", by: "human:sam" } });
  s.ledger.add({ kind: "steer", session_id: sid, turn_id: "step-2", ts: ago(54), payload: { text: "The owner did: clicked Search", by: "human:sam" } });
  s.ledger.add({ kind: "assistant_msg", session_id: sid, turn_id: "step-2", ts: ago(53), payload: { content: [...text("calling the tool now"), { type: "toolCall", id: "c1", name: "click", arguments: {} }], model: "fake" } });
  s.ledger.add({ kind: "assistant_msg", session_id: sid, turn_id: "step-2", ts: ago(52), payload: { content: text("still looking at the page"), model: "fake", progress: true } });
  agentMsg(s.ledger, sid, "step-2", "I used the search box.\nStep done: yes", ago(50));
  userMsg(s.ledger, sid, "step-3", "Do ONLY this step now: show the cargo list", ago(40));
  agentMsg(s.ledger, sid, "step-3", "The cargo list is shown. Step done: yes", ago(39));
  userMsg(s.ledger, sid, "owner-1", talkPrompt("did it work?"), ago(30));
  agentMsg(s.ledger, sid, "owner-1", "Not yet.\nStep done: no", ago(29));
  const msgs = await s.messages("m1");
  assert.deepEqual(msgs.map((m) => [m.role, m.text]), [
    ["owner", "use the search box at the top"],
    ["agent", "I used the search box."],
    ["owner", "did it work?"],
    ["agent", "Not yet."],
  ], dump(msgs));
});

test("R205-C: the same thing said twice shows once: page record and session, talk answer and its step line, memory feed and ledger", async (t) => {
  const s = await start();
  t.after(() => s.close());
  s.w.assign(assign("t1", "m1"));
  s.w.event("task.claim", { task_id: "t1" });
  const sid = "mission:m1";

  // the page's record + the runtime's talk user_msg; the page's record + a steer into a running turn
  await s.say("m1", "what comes next?");
  userMsg(s.ledger, sid, "owner-1", talkPrompt("what comes next?"));
  await s.say("m1", "use the search box");
  s.ledger.add({ kind: "steer", session_id: sid, turn_id: "step-2", payload: { text: "use the search box", by: "human:sam" } });

  // the talk answer and the line the runner said it as: exact, with "Answer: ", with what still waits
  const waits = "\n\nStep 2 of 3 still waits for your approval: Approve, Change, Skip or Stop.";
  const echoes: Array<[string, string]> = [
    ["The departures board comes next.", "The departures board comes next."],
    ["Step 3 shows the cargo list.", "Answer: Step 3 shows the cargo list."],
    ["I will wait for you.", `I will wait for you.${waits}`],
  ];
  echoes.forEach(([said, line], i) => {
    if (i > 0) userMsg(s.ledger, sid, `owner-${i + 1}`, talkPrompt(`question ${i + 1}`));
    agentMsg(s.ledger, sid, `owner-${i + 1}`, said);
    progressRow(s.ledger, "m1", line);
  });

  // a step line in the memory feed and in the ledger; one only in the ledger; one of another mission
  s.w.event("task.progress", { task_id: "t1", text: "Step 1 of 1: Open the map" });
  progressRow(s.ledger, "m1", "Step 1 of 1: Open the map");
  progressRow(s.ledger, "m1", "A line only the ledger has");
  progressRow(s.ledger, "m2", "A line of the other mission");

  const msgs = await s.messages("m1");
  assert.equal(owners(msgs).filter((x) => x === "what comes next?").length, 1, dump(msgs));
  assert.equal(owners(msgs).filter((x) => x === "use the search box").length, 1, dump(msgs));
  for (const [said, line] of echoes) {
    const shown = having(msgs, said);
    assert.equal(shown.length, 1, `${said}: ${dump(msgs)}`);
    assert.equal(shown[0].text, line, "the step line is the one kept");
  }
  assert.equal(having(msgs, "Step 1 of 1: Open the map").filter((m) => m.text === "Step 1 of 1: Open the map").length, 1, dump(msgs));
  assert.equal(having(msgs, "A line only the ledger has").length, 1, dump(msgs));
  assert.equal(having(msgs, "A line of the other mission").length, 0, dump(msgs));
});

test("R205-C: with the real mission runner, words typed on the page and the agent's answer are still there after a restart", async (t) => {
  const ledger = fakeLedger();
  let steer: (p: { task_id: string; text: string; by: string }) => Promise<unknown> = async () => assert.fail("no runner yet");
  let s = await start({ ledger, steer: (p) => steer(p) });
  t.after(() => s.close());
  const sender: minion.FleetSender = {
    send: async (kind, payload) => {
      const p = payload as Record<string, unknown>;
      s.w.event(kind, p);
      if (kind === "task.progress") progressRow(ledger, "m-real", String(p["text"] ?? ""));
    },
  };
  // the fake agent writes the session the way the real runtime does
  const agent: MissionAgentPort = {
    runTurn: async (req) => {
      userMsg(ledger, req.session_id, req.turn_id, req.text);
      const reply = req.text.includes(TALK) ? "I showed the arrivals board." : "Done. Step done: yes";
      agentMsg(ledger, req.session_id, req.turn_id, reply);
      return { stop_reason: "end", text: reply };
    },
  };
  const mr = createMissionRunner({
    stepPauseMs: 0,
    host: { open: async (p) => ({ pane_id: `pane-${p.mission_id}` }), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender,
    steps: { look: async () => ['page "App"', 'text "ready"'] },
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "a1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "a1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  steer = (p) => mr.steer(p);
  t.after(() => {
    mr.stopTask("t-real");
    runApprovals.cancelTask("t-real");
  });
  const origin = "http://127.0.0.1:42005";
  const step = "Show the arrivals board";
  const task = {
    task_id: "t-real",
    run_id: "run-t-real",
    mission_id: "m-real",
    app_id: "app-1",
    app: { app_id: "app-1", source: "web", origin, name: "Flight map" },
    body: JSON.stringify({ mission_id: "m-real", mission_name: "Real", objective: "Look at the airport", app_origin: origin, instruction: "do the steps", steps: [step], steps_meta: [{ step_no: 1, instruction: step, goal: step, done_when: "the page is ready", kind: "once", way_hint: "agent" }], mode: "supervisor" }),
  };
  s.w.assign(task);
  await runner.assign(task as never);
  await runner.idle();

  await s.say("m-real", "what did you do?");
  await until(() => ledger.rows.some((r) => r.kind === "task_progress" && String(r.payload["text"]).includes("I showed the arrivals board.")), "the agent's answer");
  s = await s.restart();
  const msgs = await s.messages("m-real");
  assert.deepEqual(owners(msgs), ["what did you do?"], dump(msgs));
  assert.equal(having(msgs, "I showed the arrivals board.").length, 1, dump(msgs));
  assert.equal(having(msgs, "Step done:").length, 0, dump(msgs));
});
