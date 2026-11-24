// T110 step 3 tests: chat post/steer and each action against a fake queue, fake approvals and a fake fleet.send.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import type { LedgerAppendEventInput } from "@trellis/aux-sdk";
import { Alerts, memoryNotifications } from "./alerts.ts";
import { MissionChat, handleChatHttp, type ChatTask } from "./api.ts";

function fixture() {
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
    newMsgId: () => `c${++n}`,
  });
  return { chat, appended, sent, decided, created, published };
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
