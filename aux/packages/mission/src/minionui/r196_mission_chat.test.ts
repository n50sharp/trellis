// v1.1.1 D20 (R196, Cheng 10 Dec: "At the minions chat there should be a mission chat as well for me to see what are commands and
// mission coming down from overlord."): two missions send work to one minion -> its page has two mission chats, each with only its
// own lines (the overlord's orders, the runner's steps, what came of them) and its own approvals; a new step line shows on the next
// poll; words typed in a mission chat steer that mission's running task. R194: none of it shows in the other chat.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { createMinionUi } from "./index.ts";
import { createRunApprovals } from "../trust/run_approvals.ts";
import { createWorkRecorder, missionsOf } from "../chat/task_context.ts";

const dirs: string[] = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const assign = (task_id: string, mission_id: string, mission_name: string, title: string, steps: string[]) => ({
  task_id,
  mission_id,
  body: JSON.stringify({ mission_id, mission_name, instruction: title, steps }),
});

/** R205-C: the mission chat is read from the ledger: here an array. */
function fakeLedger() {
  const rows: Array<{ seq: number; kind: string; ts: string; session_id?: string; payload: Record<string, unknown> }> = [];
  return {
    read: async (p: { from_seq: number; limit: number; filter: { kinds: string[]; session_id?: string } }) => ({
      events: rows.filter((r) => r.seq >= p.from_seq && p.filter.kinds.includes(r.kind) && (p.filter.session_id === undefined || r.session_id === p.filter.session_id)).slice(0, p.limit),
    }),
    append: async (events: Array<{ kind: string; session_id?: string; payload: Record<string, unknown> }>) => {
      for (const e of events) rows.push({ ...e, seq: rows.length + 1, ts: new Date().toISOString() });
    },
  };
}

async function start(stubSteer?: (p: { task_id: string; text: string; by: string }) => Promise<unknown>) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "minionui-r196-"));
  dirs.push(stateDir);
  const w = createWorkRecorder(); // real time: a fresh line makes the chat "live"
  const ra = createRunApprovals();
  const steered: Array<{ task_id: string; text: string; by: string }> = [];
  const ui = createMinionUi({
    missionLedger: fakeLedger(),
    stateDir,
    join: async () => ({ state: "joined", overlord: "o1" }),
    login: () => "sam",
    runApprovals: ra,
    chat: { history: () => [], ask: async () => "machine answer" },
    workLines: () => w.lines!(),
    missionFeed: () => w.feed!(),
    missionWork: () => w.tasks(),
    steer: stubSteer ?? (async (p) => void steered.push(p)),
  });
  const server = http.createServer((req, res) => void ui.handle(req, res).then((ok) => ok || res.writeHead(404).end()));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const call = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: body === undefined ? {} : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  const chat = async (mission = "") => (await call("GET", `/mission/api/assist?screen=operate${mission ? `&mission_id=${mission}` : ""}`)).body;
  return { w, ra, steered, call, chat, close: () => new Promise<void>((r) => server.close(() => r())) };
}

test("recorder: lines and the feed carry the mission id and name; the feed adds the overlord's order and the outcome", () => {
  const w = createWorkRecorder();
  w.assign(assign("t1", "m-a", "Find flights", "Open the map", ["Open the map", "Go to Changi"]));
  w.event("task.claim", { task_id: "t1" });
  w.event("task.progress", { task_id: "t1", text: "Step 1 of 2: Open the map" });
  w.event("task.result", { task_id: "t1", outcome: "done", text: "Changi is shown" });
  assert.deepEqual(w.lines!().map((l) => [l.text, l.mission_id, l.mission_name]), [["Step 1 of 2: Open the map", "m-a", "Find flights"]]);
  const feed = w.feed!();
  assert.equal(feed.length, 3);
  assert.match(feed[0]!.text, /^The overlord sent a task: Open the map/);
  assert.match(feed[0]!.text, /1\. Open the map/);
  assert.equal(feed[0]!.from, "overlord");
  assert.equal(feed[1]!.from, "machine");
  assert.match(feed[2]!.text, /Finished: Changi is shown/);
  assert.ok(feed.every((l) => l.mission_id === "m-a" && l.mission_name === "Find flights"));
  assert.equal(w.tasks()[0]!.mission_name, "Find flights");
  // the same task sent again while it still runs is not a second order
  w.assign(assign("t2", "m-a", "Find flights", "Next", []));
  w.assign(assign("t2", "m-a", "Find flights", "Next", []));
  assert.equal(w.feed!().filter((l) => l.task_id === "t2").length, 1);
});

test("missionsOf groups the tasks by mission: open first by newest, done ones marked done", () => {
  const list = missionsOf([
    { task_id: "a1", state: "done", mission_id: "m-a", mission_name: "A", assigned_at: "2026-12-10T09:00:00Z", ended_at: "2026-12-10T09:05:00Z" },
    { task_id: "b1", state: "running", mission_id: "m-b", mission_name: "B", assigned_at: "2026-12-10T09:01:00Z" },
    { task_id: "a2", state: "blocked", mission_id: "m-a", assigned_at: "2026-12-10T09:06:00Z" },
    { task_id: "x", state: "running" },
  ]);
  assert.deepEqual(list.map((m) => [m.mission_id, m.name, m.state, m.tasks]), [["m-a", "A", "blocked", 2], ["m-b", "B", "running", 1]]);
});

test("two missions on one minion: two mission chats, each with only its own lines and approvals; a new line on the next poll; a reply steers the right task", async () => {
  const s = await start();
  try {
    s.w.assign(assign("ta", "m-a", "Find flights", "Open the map", ["Open the map"]));
    s.w.assign(assign("tb", "m-b", "Order paper", "Open the order list", ["Open the order list"]));
    s.w.event("task.claim", { task_id: "ta" });
    s.w.event("task.claim", { task_id: "tb" });
    s.w.event("task.progress", { task_id: "ta", text: "Step 1 of 1: Open the map" });
    s.w.event("task.progress", { task_id: "tb", text: "Step 1 of 1: Open the order list" });
    const runA = s.ra.request({ mission_id: "m-a", task_id: "ta", minion: "effibit01", what: "click Search" });
    const runB = s.ra.request({ mission_id: "m-b", task_id: "tb", minion: "effibit01", what: "type the amount" });

    // the list of missions this machine got work for, and Talk to in D18's shape (this machine's own chat + one per mission)
    const missions = (await s.call("GET", "/mission/api/minion/missions")).body.missions as any[];
    assert.deepEqual(missions.map((m) => [m.mission_id, m.name, m.state, m.waiting]).sort(), [["m-a", "Find flights", "running", true], ["m-b", "Order paper", "running", true]]);
    const talk = (await s.call("GET", "/mission/api/assist/talk")).body.talk as any[];
    assert.equal(talk[0].kind, "overlord");
    assert.equal(talk[0].mission_id, undefined);
    assert.deepEqual(talk.slice(1).map((e) => [e.kind, e.name, e.mission_id]).sort(), [["mission", "Find flights", "m-a"], ["mission", "Order paper", "m-b"]]);
    assert.ok(talk.every((e) => !/m-a|m-b/.test(e.name)), "no id in a name");

    const a = await s.chat("m-a");
    const textA = a.messages.map((m: any) => m.text).join("\n");
    assert.match(textA, /The overlord sent a task: Open the map/);
    assert.match(textA, /Step 1 of 1: Open the map/);
    assert.doesNotMatch(textA, /order list/);
    assert.deepEqual(a.messages.filter((m: any) => m.approval).map((m: any) => m.approval.request_id), [runA.approval.id]);
    assert.ok(a.messages.filter((m: any) => !m.approval).every((m: any) => m.mission_line === true));
    assert.equal(a.live, true);

    const b = await s.chat("m-b");
    const textB = b.messages.map((m: any) => m.text).join("\n");
    assert.match(textB, /Open the order list/);
    assert.doesNotMatch(textB, /map/);
    assert.deepEqual(b.messages.filter((m: any) => m.approval).map((m: any) => m.approval.request_id), [runB.approval.id]);

    // R194: this machine's own chat shows neither mission's lines nor approvals
    const own = await s.chat();
    assert.deepEqual(own.messages.filter((m: any) => m.approval || m.mission_line), []);

    // a new step line shows on the next poll, in its own mission's chat only
    s.w.event("task.progress", { task_id: "ta", text: "Step 1 of 1 confirmed: the map is open" });
    assert.match((await s.chat("m-a")).messages.at(-1).text, /the map is open/);
    assert.doesNotMatch((await s.chat("m-b")).messages.map((m: any) => m.text).join("\n"), /the map is open/);

    // a reply in mission B's chat steers B's running task, and shows there (not in A's)
    const sent = await s.call("POST", "/mission/api/assist", { screen: "operate", mission_id: "m-b", text: "use 20 sheets" });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.deepEqual(s.steered, [{ task_id: "tb", text: "use 20 sheets", by: "human:sam" }]);
    assert.match(sent.body.say, /Order paper|Open the order list/);
    const b2 = (await s.chat("m-b")).messages;
    assert.ok(b2.some((m: any) => m.role === "owner" && m.text === "use 20 sheets"));
    assert.ok(b2.some((m: any) => m.msg_id === sent.body.msg_id), "the poll matches the reply by its id");
    assert.ok(!(await s.chat("m-a")).messages.some((m: any) => m.text === "use 20 sheets"));

    // R205-B: a mission with no running task here: the words still go to that mission's agent (its newest task), and show in its chat
    s.w.event("task.result", { task_id: "ta", outcome: "done", text: "done" });
    const after = await s.call("POST", "/mission/api/assist", { mission_id: "m-a", text: "go on" });
    assert.equal(after.status, 200, JSON.stringify(after.body));
    assert.match(after.body.say, /this mission's agent/);
    assert.equal(s.steered.length, 2);
    assert.deepEqual(s.steered[1], { task_id: "ta", text: "go on", by: "human:sam" });
    assert.ok((await s.chat("m-a")).messages.some((m: any) => m.role === "owner" && m.text === "go on"));
    assert.ok(!(await s.chat("m-b")).messages.some((m: any) => m.text === "go on"));

    // a mission this machine never had work for: nothing is sent
    const unknown = await s.call("POST", "/mission/api/assist", { mission_id: "m-nope", text: "go on" });
    assert.equal(unknown.status, 404, JSON.stringify(unknown.body));
    assert.equal(unknown.body.error.code, "E_NOT_FOUND");
    assert.equal(s.steered.length, 2);
  } finally {
    await s.close();
  }
});

test("R205-B: words for a mission whose only task is still queued: the page says they are kept", async () => {
  const got: string[] = [];
  const s = await start(async (p) => (got.push(p.task_id), "kept"));
  try {
    s.w.assign(assign("tq", "m-q", "Find flights", "Open the map", ["Open the map"])); // assigned, never claimed
    const sent = await s.call("POST", "/mission/api/assist", { mission_id: "m-q", text: "use the top menu" });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.match(sent.body.say, /kept/i);
    assert.deepEqual(got, ["tq"]);
  } finally {
    await s.close();
  }
});

test("a finished mission leaves the list and its lines come back to this machine's own chat", async () => {
  const s = await start();
  try {
    s.w.assign(assign("ta", "m-a", "Find flights", "Open the map", []));
    s.w.event("task.progress", { task_id: "ta", text: "Step 1 of 1: Open the map" });
    assert.deepEqual((await s.chat()).messages.filter((m: any) => m.mission_line), []);
    s.w.event("task.result", { task_id: "ta", outcome: "done", text: "ok" });
    assert.deepEqual((await s.call("GET", "/mission/api/minion/missions")).body.missions, []);
    assert.ok((await s.chat()).messages.some((m: any) => m.text === "Step 1 of 1: Open the map"));
  } finally {
    await s.close();
  }
});
