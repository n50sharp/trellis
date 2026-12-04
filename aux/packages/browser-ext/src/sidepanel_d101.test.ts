// D101 (Kheira v1.0.4): New chat in the add-on's side panel starts empty and old messages never come back, and a New chat
// pressed on the minion page empties the add-on's chat on its next poll. Against a real HTTP node that answers like the
// minion page (one log, GET names the chat session, New chat clears it and starts another, an old answered approval is dropped).
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { applyChatPoll, fetchAssistView, startNewAssistChat, type AssistChatMessage } from "./sidepanel_api.ts";

function pageNode() {
  let n = 0;
  let log: AssistChatMessage[] = [
    { msg_id: "c0", role: "owner", text: "old question", at: "2026-12-04T10:00:00.000Z" },
    { msg_id: "c1", role: "agent", text: "old answer", at: "2026-12-04T10:00:01.000Z" },
  ];
  const approvals = (): AssistChatMessage[] => [
    // asked and answered before New chat: gone after it
    ...(n === 0 ? [{ msg_id: "ap-run:1", role: "agent" as const, text: "Approved: open the price list.", at: "2026-12-04T10:00:02.000Z", approval: { request_id: "run:1", state: "approved" } } as AssistChatMessage] : []),
    // still waiting: stays
    { msg_id: "ap-run:2", role: "agent", text: "I need your approval to do this: pay.", at: "2026-12-04T10:00:03.000Z", approval: { request_id: "run:2", state: "pending" } } as AssistChatMessage,
  ];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    req.resume();
    req.on("end", () => {
      if (url.pathname === "/mission/api/assist" && req.method === "GET") return send(200, { messages: [...log, ...approvals()], session_id: n === 0 ? "minion-page" : `minion-page-${n}` });
      if (url.pathname === "/mission/api/assist/new" && req.method === "POST") {
        n += 1;
        log = [];
        return send(200, { session_id: `minion-page-${n}` });
      }
      send(404, { error: { code: "E_NOT_FOUND", message: "no" } });
    });
  });
  return {
    pageNewChat: () => {
      n += 1;
      log = [];
    },
    async start(): Promise<string> {
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

test("D101: add-on New chat, then 3 polls: empty except the approval still waiting; an answered old one does not come back", async () => {
  const node = pageNode();
  const origin = await node.start();
  try {
    let chat: AssistChatMessage[] = [];
    let seen: string | null = null;
    const poll = async () => {
      const r = applyChatPoll({ messages: chat, seen }, await fetchAssistView({ nodeOrigin: origin, sessionId: "assist-browser-old" }), false);
      chat = r.messages;
      seen = r.seen;
    };
    await poll();
    chat.push({ msg_id: "local-1", role: "owner", text: "old question", at: "2026-12-04T10:00:00.000Z" }, { msg_id: "c1", role: "agent", text: "old answer", at: "2026-12-04T10:00:01.000Z" });
    assert.equal(chat.length, 4, "the panel's own old lines, the old answered approval, the waiting approval");

    const nc = await startNewAssistChat({ nodeOrigin: origin });
    assert.ok(nc.supported);
    if (nc.supported) seen = nc.session_id; // what the side panel does
    chat = []; // and the panel empties its own list
    for (let i = 0; i < 3; i++) {
      await poll();
      assert.deepEqual(chat.map((m) => m.msg_id), ["ap-run:2"], `poll ${i + 1}`);
    }
  } finally {
    await node.close();
  }
});

test("D101: a New chat pressed on the minion page empties the add-on's chat on its next poll (once), and it stays empty", async () => {
  const node = pageNode();
  const origin = await node.start();
  try {
    let chat: AssistChatMessage[] = [];
    let seen: string | null = null;
    const poll = async () => {
      const r = applyChatPoll({ messages: chat, seen }, await fetchAssistView({ nodeOrigin: origin }), false);
      chat = r.messages;
      seen = r.seen;
      return r;
    };
    await poll();
    chat.push({ msg_id: "local-1", role: "owner", text: "old question", at: "2026-12-04T10:00:00.000Z" }, { msg_id: "c1", role: "agent", text: "old answer", at: "2026-12-04T10:00:01.000Z" });
    node.pageNewChat();
    const r = await poll();
    assert.equal(r.changed, true);
    assert.deepEqual(chat.map((m) => m.msg_id), ["ap-run:2"]);
    for (let i = 0; i < 3; i++) await poll();
    assert.deepEqual(chat.map((m) => m.msg_id), ["ap-run:2"]);
  } finally {
    await node.close();
  }
});

test("D101: a node that names no chat session (the overlord) never empties the add-on's chat", () => {
  const mine: AssistChatMessage[] = [{ msg_id: "local-1", role: "owner", text: "kept", at: "2026-12-04T10:00:00.000Z" }];
  const r = applyChatPoll({ messages: mine, seen: "minion-page" }, { messages: [], working: false, mission: null }, false);
  assert.deepEqual(r.messages.map((m) => m.msg_id), ["local-1"]);
  assert.equal(r.seen, "minion-page");
});
