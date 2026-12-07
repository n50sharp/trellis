// R165 (Cheng 7 Dec: "why can't i see the interaction of what the Kheira trying to do, the verbose is zero ... nothing on the chat").
// The add-on's side panel on the node's selected mission: the lines of the mission (step starts, "ran the skill ...", "ran the app
// command ...", "confirmed") that the node sends with the history are shown (before, the poll took only approval cards), a line that
// comes later shows on the next poll, the panel asks again every few seconds while the node says `live`, and New chat hides the lines
// shown so far.
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyChatPoll, CHAT_POLL_LIVE_MS, chatPollDelayMs, fetchAssistView, mergeAssistPoll, pollAssistMission, type AssistChatMessage } from "./sidepanel_api.ts";

const line = (n: number, text: string): AssistChatMessage => ({ msg_id: `agent:ev-${n}`, role: "agent", text, at: new Date(Date.parse("2026-12-07T14:08:00.000Z") + n * 1000).toISOString(), mission_line: true });
const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

test("R165: a poll's mission lines join the side panel's chat once, in time order; other non-approval lines are still not taken", () => {
  const mine: AssistChatMessage = { msg_id: "local-1", role: "owner", text: "hello", at: "2026-12-07T14:08:00.500Z" };
  const stray: AssistChatMessage = { msg_id: "am_x", role: "agent", text: "an answer the panel adds itself", at: "2026-12-07T14:08:09.000Z" };
  const a = mergeAssistPoll([mine], { messages: [line(1, "Step 1 of 2: Open the app"), stray] });
  assert.equal(a.changed, true);
  assert.deepEqual(a.messages.map((m) => m.text), ["hello", "Step 1 of 2: Open the app"]);
  const b = mergeAssistPoll(a.messages, { messages: [line(1, "Step 1 of 2: Open the app"), line(2, 'Step 1 of 2 · ran the skill "Open app" -> ok')] });
  assert.deepEqual(b.messages.map((m) => m.text), ["hello", "Step 1 of 2: Open the app", 'Step 1 of 2 · ran the skill "Open app" -> ok']);
  assert.equal(mergeAssistPoll(b.messages, { messages: [line(1, "Step 1 of 2: Open the app")] }).changed, false, "nothing new: unchanged");
});

test("R165: New chat hides the mission lines shown so far (cut), later ones show", () => {
  const old = [line(1, "old one"), line(2, "old two")];
  const r = applyChatPoll({ messages: [], seen: null, cut: old[1]!.at }, { messages: [...old, line(3, "new one")] });
  assert.deepEqual(r.messages.map((m) => m.text), ["new one"]);
  assert.equal(r.cut, old[1]!.at);
});

test("R165: the panel asks again within seconds while the node says the mission is live, and not when it is quiet", () => {
  assert.equal(chatPollDelayMs([], { waiting: false, remoteWorking: false, nowMs: 0 }), 0);
  assert.equal(chatPollDelayMs([], { waiting: false, remoteWorking: false, nowMs: 0, live: true }), CHAT_POLL_LIVE_MS);
  assert.ok(CHAT_POLL_LIVE_MS >= 1500 && CHAT_POLL_LIVE_MS <= 5000);
  assert.equal(chatPollDelayMs([], { waiting: true, remoteWorking: false, nowMs: 0, live: true }), 1500, "a waiting turn keeps the fast poll");
});

test("R165: the history read and the selected-mission poll carry the node's `live`", async () => {
  const fetchImpl = (async () => json({ messages: [line(1, "Step 1 of 2: Open the app")], live: true, mission: { id: "m-1", name: "Test Mission 3" } })) as unknown as typeof fetch;
  const v = await fetchAssistView({ nodeOrigin: "https://ryzen:4443", sessionToken: "t" }, fetchImpl);
  assert.equal(v.live, true);
  assert.equal(v.messages[0]!.mission_line, true);
  const p = await pollAssistMission({ nodeOrigin: "https://ryzen:4443", sessionToken: "t", currentMission: { id: "m-1" } }, fetchImpl);
  assert.equal(p.view.live, true);
  assert.deepEqual(p.view.messages.map((m) => m.text), ["Step 1 of 2: Open the app"]);
});
