// D76 + R109 (Kheira v1.0.3): the add-on's side panel chat answers approvals of its own chat (Approve / Deny, decided through
// the node's own approval route with the add-on's session token) and shows the same "Thinking…" line as Agent Chat on the pages.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import * as sidepanelApi from "./sidepanel_api.ts";
import {
  type AssistChatMessage,
  applyApprovalDecision,
  approvalNote,
  buildChatItems,
  decideChatApproval,
  fetchAssistView,
  mergeAssistPoll,
  pollAssistMission,
  startWatchLearn,
} from "./sidepanel_api.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const pending = (over: Record<string, unknown> = {}): AssistChatMessage => ({
  msg_id: "apr-run:7",
  role: "agent",
  text: "I need your approval to do this: explore the Inbox page.",
  at: "2026-12-03T10:00:00.000Z",
  approval: { request_id: "run:7", state: "pending", summary: "explore the Inbox page", ...over },
});

test("D76: an approval message of the chat is drawn with Approve and Deny", () => {
  const items = buildChatItems([{ msg_id: "1", role: "owner", text: "explore this", at: "2026-12-03T09:59:00.000Z" }, pending()], { thinking: false, nowMs: Date.parse("2026-12-03T10:00:30.000Z") });
  assert.equal(items.length, 2);
  assert.equal(items[0]!.approval, undefined, "an ordinary message has no buttons");
  const card = items[1]!;
  assert.equal(card.role, "agent");
  assert.match(card.text, /I need your approval/);
  assert.deepEqual(card.approval?.actions.map((a) => [a.decision, a.label]), [["approve", "Approve"], ["deny", "Deny"]]);
  assert.equal(card.approval?.request_id, "run:7");
  assert.equal(card.approval?.busy, false);
});

test("D76: while an answer is being sent the buttons are off; a decided approval has no buttons and says who and when", () => {
  const busy = buildChatItems([pending()], { thinking: false, deciding: new Set(["run:7"]) });
  assert.equal(busy[0]!.approval?.busy, true);

  const at = "2026-12-03T10:05:00.000Z";
  const hhmm = `${String(new Date(at).getHours()).padStart(2, "0")}:${String(new Date(at).getMinutes()).padStart(2, "0")}`;
  const done = buildChatItems([pending({ state: "approved", decided_by: "owner", decided_at: at })], { thinking: false });
  assert.equal(done[0]!.approval, undefined, "no buttons once decided");
  assert.equal(done[0]!.note, `Approved by you at ${hhmm}`);
  const denied = buildChatItems([pending({ state: "denied", decided_by: "human:cheng", decided_at: at })], { thinking: false });
  assert.equal(denied[0]!.note, `Denied by cheng at ${hhmm}`);
  assert.equal(approvalNote({ request_id: "x", state: "pending" }, 0), "");
});

test("D76: Approve calls the node's approval route with the add-on's session token", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fakeFetch = async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return json({ request_id: "run:7", state: "approved", decided_by: "cheng", decided_at: "2026-12-03T10:05:00.000Z" });
  };
  const out = await decideChatApproval({ nodeOrigin: "https://ryzen:4443/", sessionToken: "tok_9", requestId: "run:7", decision: "approve" }, fakeFetch as typeof fetch);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "https://ryzen:4443/mission/api/assist/approval");
  assert.equal(calls[0]!.init.method, "POST");
  assert.equal((calls[0]!.init.headers as Record<string, string>).Authorization, "Bearer tok_9");
  assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), { request_id: "run:7", decision: "approve" });
  assert.equal(out.state, "approved");
  assert.equal(out.decided_by, "cheng");
});

test("D76: a refused decision (already answered on a page) says why", async () => {
  const fakeFetch = async () => json({ error: { code: "E_CONFLICT", message: "this approval is already approved" } }, 409);
  await assert.rejects(
    decideChatApproval({ nodeOrigin: "https://ryzen:4443", sessionToken: "t", requestId: "run:7", decision: "deny" }, fakeFetch as typeof fetch),
    /already approved/,
  );
});

test("D76: after the owner's click the message shows the decision at once", () => {
  const msgs = [pending()];
  applyApprovalDecision(msgs, "run:7", { state: "denied", decided_at: "2026-12-03T10:05:00.000Z" }, "2026-12-03T10:05:01.000Z");
  assert.equal(msgs[0]!.approval?.state, "denied");
  assert.equal(msgs[0]!.approval?.decided_at, "2026-12-03T10:05:00.000Z");
  assert.match(msgs[0]!.text, /^Denied: explore the Inbox page\. I did not run it\.$/);
  const ok = [pending()];
  applyApprovalDecision(ok, "run:7", { state: "approved" }, "2026-12-03T10:05:01.000Z");
  assert.equal(ok[0]!.text, "Approved: explore the Inbox page.");
  assert.equal(ok[0]!.approval?.decided_at, "2026-12-03T10:05:01.000Z", "no time from the node: the click time");
});

test("D76: a poll brings a new approval into the chat and updates it when a page answered first", () => {
  const mine: AssistChatMessage[] = [{ msg_id: "local-1", role: "owner", text: "explore this", at: "2026-12-03T09:59:00.000Z" }];
  let r = mergeAssistPoll(mine, { messages: [pending()], working: true });
  assert.equal(r.changed, true);
  assert.deepEqual(r.messages.map((m) => m.msg_id), ["local-1", "apr-run:7"], "oldest first");
  assert.equal(r.working, true);

  // the same approval, answered on a Kheira page: the add-on shows the answer and loses the buttons
  r = mergeAssistPoll(r.messages, { messages: [pending({ state: "approved", decided_by: "cheng", decided_at: "2026-12-03T10:06:00.000Z" })] });
  assert.equal(r.changed, true);
  assert.equal(r.messages[1]!.approval?.state, "approved");
  assert.equal(r.messages[1]!.approval?.decided_by, "cheng");
  assert.equal(r.working, false);

  // nothing new: not changed
  assert.equal(mergeAssistPoll(r.messages, { messages: [pending({ state: "approved", decided_by: "cheng", decided_at: "2026-12-03T10:06:00.000Z" })] }).changed, false);
});

test("D76: first answer wins: a poll that still reads the old pending row does not bring the buttons back", () => {
  const msgs = [pending()];
  applyApprovalDecision(msgs, "run:7", { state: "approved" }, "2026-12-03T10:05:01.000Z");
  const r = mergeAssistPoll(msgs, { messages: [pending()] });
  assert.equal(r.messages[0]!.approval?.state, "approved");
  assert.equal(r.changed, false);
});

test("D76: only approval messages of the poll are taken (the add-on's own lines are not doubled)", () => {
  const mine: AssistChatMessage[] = [{ msg_id: "local-1", role: "owner", text: "hi", at: "2026-12-03T09:59:00.000Z" }];
  const r = mergeAssistPoll(mine, { messages: [{ msg_id: "m-1", role: "owner", text: "hi", at: "2026-12-03T09:59:01.000Z" }, { msg_id: "m-2", role: "agent", text: "Hello", at: "2026-12-03T09:59:02.000Z" }] });
  assert.equal(r.messages.length, 1);
  assert.equal(r.changed, false);
});

test("R109: Thinking… shows between the owner's message and the agent's answer, and goes away with the answer", () => {
  const owner: AssistChatMessage = { msg_id: "local-1", role: "owner", text: "read the page", at: "2026-12-03T10:00:00.000Z" };
  const during = buildChatItems([owner], { thinking: true });
  assert.deepEqual(during.map((i) => [i.role, i.text]), [["owner", "read the page"], ["thinking", "Thinking…"]]);
  const after = buildChatItems([owner, { msg_id: "m-1", role: "agent", text: "It is an inbox.", at: "2026-12-03T10:00:05.000Z" }], { thinking: false });
  assert.equal(after.some((i) => i.role === "thinking"), false);
});

test("R109: the node saying the agent is working (an approval waits, a second window asked) shows Thinking too", async () => {
  const fakeFetch = async () => json({ messages: [pending()], working: true, mission: null });
  const v = await fetchAssistView({ nodeOrigin: "https://ryzen:4443", sessionToken: "t" }, fakeFetch as typeof fetch);
  assert.equal(v.working, true);
  assert.equal(v.messages[0]!.approval?.request_id, "run:7");
  assert.equal((await fetchAssistView({ nodeOrigin: "https://x:1" }, (async () => json({ messages: [] })) as typeof fetch)).working, false);

  // the 5 s mission poll hands the same view on, so an approval that appears while idle reaches the chat
  const polled = await pollAssistMission({ nodeOrigin: "https://ryzen:4443", sessionToken: "t", currentMission: null }, fakeFetch as typeof fetch);
  assert.equal(polled.view.working, true);
  assert.equal(polled.view.messages[0]!.approval?.state, "pending");
});

test("D76 + R109: sidepanel.ts wires the pieces (buttons call the node route; Thinking while sending; polls while busy)", () => {
  const src = fs.readFileSync(path.join(here, "sidepanel.ts"), "utf8");
  assert.match(src, /buildChatItems\(/);
  assert.match(src, /decideChatApproval\(/);
  assert.match(src, /applyChatPoll\(/);
  assert.match(src, /waiting = true/);
  assert.match(src, /waiting = false/);
  const css = fs.readFileSync(path.join(here, "../static/sidepanel.css"), "utf8");
  for (const cls of [".assist-thinking", ".assist-approve", ".assist-deny", ".assist-approval-note"]) assert.ok(css.includes(cls), `sidepanel.css styles ${cls}`);
});

test("R113d: Watch/Learn approval shows once via chat buttons and approving it starts Watch/Learn", async () => {
  const src = fs.readFileSync(path.join(here, "sidepanel.ts"), "utf8");
  assert.doesNotMatch(src, /learnApprovals/, "sidepanel.ts no longer renders #learn-approvals cards");
  assert.doesNotMatch(src, /decideLearnApproval/, "sidepanel.ts no longer calls decideLearnApproval");
  assert.equal("decideLearnApproval" in sidepanelApi, false, "decideLearnApproval removed from sidepanel_api");
  assert.equal("startLearnApi" in sidepanelApi, false, "startLearnApi removed from sidepanel_api");
  assert.equal("startLearnRec" in sidepanelApi, false, "startLearnRec removed from sidepanel_api");

  let pending: { id: string; what: string; resolve: (d: "approve" | "deny") => void } | null = null;
  let watchStarts = 0;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = chunks.length > 0 ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>) : {};
      const send = (status: number, data: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(data));
      };
      if (req.method === "GET" && url.pathname === "/mission/api/assist") {
        const messages: AssistChatMessage[] = pending
          ? [
              {
                msg_id: `apr-${pending.id}`,
                role: "agent",
                text: `I need your approval to do this: ${pending.what}`,
                at: "2026-12-05T10:00:00.000Z",
                approval: { request_id: pending.id, state: "pending", summary: pending.what },
              },
            ]
          : [];
        send(200, { messages, working: pending !== null, mission: null });
        return;
      }
      if (req.method === "POST" && url.pathname === "/mission/api/assist/approval") {
        if (!pending || body.request_id !== pending.id) {
          send(404, { error: { code: "E_NOT_FOUND", message: "not pending" } });
          return;
        }
        const cur = pending;
        pending = null;
        const decision = body.decision === "approve" ? "approve" : "deny";
        cur.resolve(decision);
        send(200, { request_id: cur.id, state: decision === "approve" ? "approved" : "denied", decided_by: "owner", decided_at: "2026-12-05T10:00:01.000Z" });
        return;
      }
      if (req.method === "POST" && url.pathname === "/mission/api/browser/learn/watch/start") {
        watchStarts += 1;
        void new Promise<"approve" | "deny">((resolve) => {
          pending = { id: "run:wl-1", what: "Watch your steps and record data calls", resolve };
        }).then((d) => {
          if (d === "approve") {
            send(200, { rec: { session: { id: "lr-1", name: body.name, state: "recording", steps: 0, secrets: 0 } }, api: { session: { id: "la-1", pane_id: "x-11", state: "learning" } } });
          } else {
            send(403, { error: { code: "E_DENIED", message: "denied" } });
          }
        });
        return;
      }
      send(404, { error: { code: "E_NOT_FOUND", message: "not found" } });
    });
  });

  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const nodeOrigin = `http://127.0.0.1:${addr.port}`;
  try {
    const watchP = startWatchLearn({ nodeOrigin, sessionToken: "tok", tabId: 11, name: "Check inbox", appName: "Inbox" });
    for (let i = 0; i < 40 && !pending; i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(pending, "Watch/Learn created one pending approval");

    const view = await fetchAssistView({ nodeOrigin, sessionToken: "tok" });
    const merged = mergeAssistPoll([], view);
    const items = buildChatItems(merged.messages, { thinking: merged.working });
    const approvalItems = items.filter((it) => it.approval);
    assert.equal(approvalItems.length, 1, "one approval card in chat");
    assert.deepEqual(
      approvalItems[0]!.approval?.actions.map((a) => [a.decision, a.label]),
      [["approve", "Approve"], ["deny", "Deny"]],
    );

    const out = await decideChatApproval({ nodeOrigin, sessionToken: "tok", requestId: approvalItems[0]!.approval!.request_id, decision: "approve" });
    assert.equal(out.state, "approved");

    const res = await watchP;
    assert.equal(watchStarts, 1);
    assert.equal(res.recOk, true);
    assert.equal(res.apiOk, true);
    assert.equal(res.error, "");
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
