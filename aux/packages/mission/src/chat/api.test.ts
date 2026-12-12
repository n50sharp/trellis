// T110 step 3 tests: chat post/steer and each action against a fake queue, fake approvals and a fake fleet.send.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import type { LedgerAppendEventInput } from "@trellis/aux-sdk";
import { Alerts, memoryNotifications } from "./alerts.ts";
import { MissionChat, handleChatHttp, type ChatTask } from "./api.ts";
import type { ChatEvent } from "./project.ts";
import { runApprovals } from "../trust/run_approvals.ts";

function fixture(opt: { main?: boolean; cap?: boolean; done?: boolean } = {}) {
  const local: Record<string, unknown>[] = [];
  const appended: LedgerAppendEventInput[] = [];
  const sent: { kind: string; to: string; payload: Record<string, unknown> }[] = [];
  const decided: unknown[] = [];
  const created: Record<string, unknown>[] = [];
  const published: string[] = [];
  const app = { app_id: "app1", source: "web", origin: "http://app.test" };
  const tasks: Record<string, ChatTask> = {
    t1: { task_id: "t1", mission_id: "m1", assignee: "minion:m-a", state: "running", app },
    t2: { task_id: "t2", mission_id: "m1", assignee: "minion:m-b", state: "ready" },
  };
  if (opt.main) tasks.t3 = { task_id: "t3", mission_id: "m1", assignee: "minion:self1", state: "running" };
  if (opt.done) {
    tasks.t6 = { task_id: "t6", mission_id: "m1", assignee: "minion:self1", state: "review" };
    tasks.t7 = { task_id: "t7", mission_id: "m1", assignee: "minion:m-a", state: "done" };
  }
  if (opt.cap) {
    tasks.t4 = { task_id: "t4", mission_id: "m1", assignee: "capability:browser", state: "ready" };
    tasks.t5 = { task_id: "t5", mission_id: "m1", assignee: "capability:browser", minion: "minion:m-c", state: "running" };
  }
  let seq = 0;
  let n = 0;
  const chat = new MissionChat({
    append: async (evs) => {
      appended.push(...evs);
      return evs.map(() => ({ event_id: `L${++seq}`, seq: 100 + seq, hash: "h" }));
    },
    fleet: { send: async (m) => void sent.push(m) },
    tasks: {
      get: (id) => tasks[id] ?? null,
      list: (mid) => Object.values(tasks).filter((t) => t.mission_id === mid),
      create: async (p) => {
        created.push(p);
        return { task: { task_id: `new${created.length}` } };
      },
    },
    approvals: { decide: async (id, p) => void decided.push([id, p]) },
    alerts: new Alerts({ notifications: memoryNotifications(), interests: () => ["delay"] }),
    publish: (e) => published.push(e.mission_id),
    selfNode: () => "self1",
    localSteer: async (p) => void local.push(p),
    newMsgId: () => `c${++n}`,
  });
  return { chat, appended, sent, decided, created, published, local };
}

async function seed(chat: MissionChat): Promise<void> {
  await chat.apply({ seq: 1, event_id: "e1", kind: "mission_finding", payload: { mission_id: "m1", task_id: "t1", finding_id: "f1", text: "delay posted" } });
  await chat.apply({ seq: 2, event_id: "e2", kind: "approval_requested", payload: { task_id: "t1", request_id: "a1", digest: "d", risk: "medium", reason: "click submit" } });
}

test("post appends mission_msg; to a running minion task also sends task.steer; steer only to a running task", async () => {
  const f = fixture();
  const msg = await f.chat.post("m1", { text: "hello" }, "human:cheng");
  assert.deepEqual([msg.msg_id, msg.type, msg.from, msg.text], ["c1", "text", "human:cheng", "hello"]);
  assert.equal(f.appended[0]!.kind, "mission_msg");
  assert.deepEqual(f.published, ["m1"]);

  await f.chat.post("m1", { text: "check gate 4", to: "minion:m-a" }, "human:cheng");
  assert.deepEqual(f.sent, [{ kind: "task.steer", to: "m-a", payload: { task_id: "t1", text: "check gate 4", by: "human:cheng" } }]);

  await assert.rejects(f.chat.post("m1", { text: "hi", to: "minion:m-b" }, "human:cheng"), (e: { code: string }) => e.code === "E_CONFLICT");
  assert.equal(f.appended.length, 2, "a refused steer appends nothing");
  assert.equal(f.sent.length, 1);
  assert.deepEqual(f.chat.list("m1").map((m) => m.msg_id), ["c1", "c2"]);
});

test("approve forwards to approval decide; approve on a non-approval message is refused", async () => {
  const f = fixture();
  await seed(f.chat);
  await assert.rejects(f.chat.act("m1", "ev:e1", "approve", {}, "human:cheng"), (e: { code: string }) => e.code === "E_BAD_REQUEST");
  await f.chat.act("m1", "ev:e2", "deny", { note: "no" }, "human:cheng");
  assert.deepEqual(f.decided, [["a1", { decision: "deny", note: "no", by: "human:cheng" }]]);
  assert.match((f.appended.at(-1)!.payload as { text: string }).text, /^deny a1/);
});

test("redirect cancels and re-issues; ask creates a follow-up; dismiss closes the alert; each is audited", async () => {
  const f = fixture();
  await seed(f.chat);
  const r = await f.chat.act("m1", "ev:e1", "redirect", { note: "watch gate 5 instead" }, "human:cheng");
  assert.deepEqual(f.sent, [{ kind: "task.cancel", to: "m-a", payload: { task_id: "t1", reason: "redirected by human:cheng" } }]);
  assert.equal(f.created[0]!.assignee, "minion:m-a");
  assert.equal(f.created[0]!.mission_id, "m1");
  assert.match(String(f.created[0]!.body), /watch gate 5 instead/);
  assert.ok(r.msg.actions.every((a) => a.done === "Redirected by human:cheng"));
  await assert.rejects(f.chat.act("m1", "ev:e1", "dismiss", {}, "human:cheng"), (e: { code: string }) => e.code === "E_CONFLICT");

  const g = fixture();
  await seed(g.chat);
  await g.chat.act("m1", "ev:e1", "ask", { note: "which flight?" }, "human:cheng");
  assert.match(String(g.created[0]!.body), /explain finding f1: which flight\?/);
  assert.equal(g.created[0]!.assignee, "minion:m-a");

  const h = fixture();
  await seed(h.chat);
  await h.chat.act("m1", "ev:e1", "dismiss", {}, "human:cheng");
  assert.equal(h.created.length + h.sent.length, 0);
  assert.equal(h.appended.length, 1);
  assert.deepEqual(h.appended.map((e) => (e.payload as { from: string }).from), ["human:cheng"]);
});

test("http: GET chat and POST an action with the core-set login header", async () => {
  const f = fixture();
  await seed(f.chat);
  const srv = http.createServer((req, res) => void handleChatHttp(f.chat, req, res));
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/mission/api/m1/chat`;
  try {
    const list = (await (await fetch(base)).json()) as { msg_id: string }[];
    assert.deepEqual(list.map((m) => m.msg_id), ["ev:e1", "ev:e2"]);
    const anon = await fetch(`${base}/ev:e2/approve`, { method: "POST", body: "{}" });
    assert.equal(anon.status, 401);
    const ok = await fetch(`${base}/ev:e2/approve`, { method: "POST", headers: { "Trellis-Login": "cheng" }, body: "" });
    assert.equal(ok.status, 200);
    assert.deepEqual(f.decided, [["a1", { decision: "approve", by: "human:cheng" }]]);
  } finally {
    srv.close();
  }
});

test("R45: agents lists the mission's task agents (main machine and minions) and nothing invented", () => {
  const f = fixture({ main: true });
  const a = f.chat.agents("m1");
  assert.deepEqual(a.map((x) => [x.to, x.name, x.machine, x.state, x.running]), [
    ["task:t1", "m-a", "minion", "running", true],
    ["task:t3", "main machine", "main", "running", true],
    ["task:t2", "m-b", "minion", "ready", false],
  ]);
  assert.deepEqual(f.chat.agents("none"), []);
});

test("R45: a message to a main-machine task reaches the local runner; to a minion task the fleet", async () => {
  const f = fixture({ main: true });
  await f.chat.post("m1", { text: "look at gate 2", to: "task:t3" }, "human:cheng");
  assert.deepEqual(f.local, [{ task_id: "t3", text: "look at gate 2", by: "human:cheng" }]);
  assert.equal(f.sent.length, 0);
  await f.chat.post("m1", { text: "and gate 3", to: "main" }, "human:cheng");
  assert.equal(f.local.length, 2);
  await f.chat.post("m1", { text: "go", to: "task:t1" }, "human:cheng");
  assert.deepEqual(f.sent, [{ kind: "task.steer", to: "m-a", payload: { task_id: "t1", text: "go", by: "human:cheng" } }]);
});

test("R45: a task that is not running says so plainly; resume starts it again as a new task", async () => {
  const f = fixture({ main: true });
  await assert.rejects(f.chat.post("m1", { text: "hi", to: "task:t2" }, "human:cheng"), (e: Error) => /m-b has no running task.*is ready.*Start it again/.test(e.message));
  assert.equal(f.appended.length, 0);
  await f.chat.post("m1", { text: "hi", to: "task:t2", resume: true }, "human:cheng");
  assert.equal(f.created.length, 1);
  assert.equal(f.created[0]!.assignee, "minion:m-b");
  assert.equal(f.sent.length, 0);
});

test("R45: GET chat/agents over HTTP", async () => {
  const f = fixture({ main: true });
  const server = http.createServer((req, res) => void handleChatHttp(f.chat, req, res).then((ok) => ok || res.end()));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const port = (server.address() as AddressInfo).port;
    const r = await fetch(`http://127.0.0.1:${port}/mission/api/m1/chat/agents`);
    const j = (await r.json()) as { agents: { to: string }[] };
    assert.deepEqual(j.agents.map((x) => x.to), ["task:t1", "task:t3", "task:t2"]);
  } finally {
    server.close();
  }
});

test("R45: a capability task shows the minion that claimed it, or 'not started yet' - never the main machine", async () => {
  const f = fixture({ main: true, cap: true });
  const by = Object.fromEntries(f.chat.agents("m1").map((a) => [a.task_id, [a.name, a.machine]]));
  assert.deepEqual(by.t3, ["main machine", "main"]);
  assert.deepEqual(by.t4, ["not started yet", "minion"]);
  assert.deepEqual(by.t5, ["m-c", "minion"]);
  await f.chat.post("m1", { text: "go", to: "task:t5" }, "human:cheng");
  assert.equal(f.sent.at(-1)!.to, "m-c");
  assert.equal(f.local.length, 0);
  await assert.rejects(f.chat.post("m1", { text: "go", to: "task:t4" }, "human:cheng"), /E_CONFLICT|no running task/);
});

test("D21: agents lists main-machine and minion tasks in review and done state too, marked not running, running first", () => {
  const f = fixture({ main: true, done: true });
  const a = f.chat.agents("m1");
  assert.deepEqual(a.map((x) => [x.task_id, x.machine, x.state, x.running]), [
    ["t1", "minion", "running", true],
    ["t3", "main", "running", true],
    ["t2", "minion", "ready", false],
    ["t6", "main", "review", false],
    ["t7", "minion", "done", false],
  ]);
});

// R73: a task of Apprentice mode waiting for the owner on THIS machine shows in the mission chat with Approve / Deny, and never as a bare "timed out" line.
test("R73 Agent Chat shows a waiting Apprentice run with Approve / Deny, and Approve lets it go", async () => {
  const f = fixture({ main: true });
  const { approval, decision } = runApprovals.request({ mission_id: "m1", task_id: "t3", minion: "overlord", what: "open the cloud layer" });
  const msg = f.chat.list("m1").find((m) => m.msg_id === approval.id)!;
  assert.equal(msg.type, "approval");
  assert.deepEqual(msg.actions.map((a) => [a.action, a.done]), [["approve", undefined], ["deny", undefined]]);
  assert.match(msg.text, /Waiting for your approval \(Apprentice\): open the cloud layer/);
  assert.deepEqual(f.chat.list("m1", { minion: "m-a" }).filter((m) => m.msg_id === approval.id), [], "a minion's own view does not list the overlord machine's run");
  const out = await f.chat.act("m1", approval.id, "approve", {}, "human:cheng");
  assert.equal(await decision, "approve");
  assert.deepEqual(out.msg.actions.map((a) => a.done), ["Approved", "Approved"]);
  await assert.rejects(f.chat.act("m1", approval.id, "deny", {}, "human:cheng"), (e: { code: string }) => e.code === "E_CONFLICT");
  assert.deepEqual(f.decided, [], "never sent to the core approvals.decide");
});

test("R73 Agent Chat: Deny ends the waiting run, and it never expires on its own", async () => {
  const f = fixture({ main: true });
  const { approval, decision } = runApprovals.request({ mission_id: "m1", task_id: "t3", minion: "overlord", what: "submit the form" });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(runApprovals.get(approval.id)?.state, "pending", "no timeout");
  await f.chat.act("m1", approval.id, "deny", {}, "human:cheng");
  assert.equal(await decision, "deny");
  assert.equal(f.chat.list("m1").find((m) => m.msg_id === approval.id)!.actions[1]!.done, "Denied");
});

// v1.2.0 M10 (R206): the chat keeps only open missions and ended ones touched in the last 24 h in memory; older ones are read from the ledger when a page asks.
const DAY = 24 * 3600 * 1000;
function memFixture(open: Set<string>, ledger: ChatEvent[], nowMs: number) {
  let loads = 0;
  const chat = new MissionChat({
    append: async (evs) => evs.map(() => ({ event_id: "x", seq: 1, hash: "h" })),
    fleet: { send: async () => {} },
    tasks: { get: () => null, list: () => [], create: async () => ({ task: { task_id: "n" } }) },
    approvals: { decide: async () => {} },
    alerts: new Alerts({ notifications: memoryNotifications(), interests: () => [] }),
    now: () => new Date(nowMs),
    isOpen: (m) => open.has(m),
    load: async (m) => {
      loads++;
      return ledger.filter((e) => (e.payload as { mission_id?: string }).mission_id === m);
    },
  });
  return { chat, loads: () => loads };
}
const lineAt = (mission: string, n: number, atMs: number): ChatEvent => ({
  seq: n,
  event_id: `${mission}-e${n}`,
  kind: "mission_msg",
  ts: new Date(atMs).toISOString(),
  payload: { mission_id: mission, msg_id: `${mission}-m${n}`, from: "human:owner", text: `line ${n} of ${mission}`, at: new Date(atMs).toISOString() },
});

test("M10: 500 ended missions replayed -> memory holds only the open and last-24h ones; an old chat reads the same lines from the ledger", async () => {
  const now = Date.parse("2026-12-12T12:00:00Z");
  const open = new Set(["open-1", "open-2"]);
  const ledger: ChatEvent[] = [];
  let n = 0;
  for (let i = 0; i < 500; i++) for (let j = 0; j < 3; j++) ledger.push(lineAt(`old-${i}`, ++n, now - 3 * DAY + n));
  for (const m of ["open-1", "open-2"]) for (let j = 0; j < 3; j++) ledger.push(lineAt(m, ++n, now - 5 * DAY + n)); // open stays even when quiet for days
  for (let j = 0; j < 3; j++) ledger.push(lineAt("ended-today", ++n, now - 2 * 3600_000 + n)); // ended, touched 2 h ago
  const f = memFixture(open, ledger, now);
  for (const ev of ledger) await f.chat.apply(ev);
  assert.equal(f.chat.held().length, 503, "before trim: everything is in memory");
  const before = f.chat.list("old-17");
  assert.equal(before.length, 3);

  f.chat.trim();
  assert.deepEqual(f.chat.held().sort(), ["ended-today", "open-1", "open-2"]);
  assert.equal(f.chat.list("open-1").length, 3);

  await f.chat.ensure("old-17");
  assert.equal(f.loads(), 1);
  assert.deepEqual(f.chat.list("old-17"), before, "same lines as before it left memory");
  await f.chat.ensure("old-17");
  assert.equal(f.loads(), 1, "a page that asks again does not read the ledger again");
});

test("M10: an ended mission still held keeps its last 200 lines; asking for it gives every line again; an open mission keeps all", async () => {
  const now = Date.parse("2026-12-12T12:00:00Z");
  const ledger: ChatEvent[] = [];
  for (let j = 1; j <= 250; j++) ledger.push(lineAt("ended-today", j, now - 3600_000 + j));
  for (let j = 1; j <= 250; j++) ledger.push({ ...lineAt("open-1", 1000 + j, now - 3600_000 + j), event_id: `o${j}` });
  const f = memFixture(new Set(["open-1"]), ledger, now);
  for (const ev of ledger) await f.chat.apply(ev);
  const all = f.chat.list("ended-today").map((m) => m.msg_id);
  f.chat.trim();
  assert.equal(f.chat.lines("ended-today"), 200);
  assert.equal(f.chat.lines("open-1"), 250, "an open mission is never cut");
  await f.chat.ensure("ended-today");
  assert.deepEqual(f.chat.list("ended-today").map((m) => m.msg_id), all);
});

test("M10: a new line in a mission that left memory shows after the old ones, once", async () => {
  const now = Date.parse("2026-12-12T12:00:00Z");
  const ledger = [1, 2, 3].map((j) => lineAt("old-1", j, now - 3 * DAY + j));
  const f = memFixture(new Set(), ledger, now);
  for (const ev of ledger) await f.chat.apply(ev);
  f.chat.trim();
  assert.deepEqual(f.chat.held(), []);
  const late = lineAt("old-1", 4, now);
  ledger.push(late); // the ledger has it (say appends first, then applies)
  await f.chat.apply(late);
  await f.chat.ensure("old-1");
  assert.deepEqual(f.chat.list("old-1").map((m) => m.msg_id), ["old-1-m1", "old-1-m2", "old-1-m3", "old-1-m4"]);
});
