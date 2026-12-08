// R181 (Kheira v1.0.20) review fix (t_92c8d907 #1, #3): the add-on side panel's chat lets the owner send while an answer runs, like the
// Kheira pages' panel (assist-panel.mjs). Owner, 8 Dec: "the agent can go into a loop and stuck when i asked a few questions in a row".
// Each question is sent at once and drawn "waiting" while an earlier one is answered (the node queues it); each answer goes under its
// own question; a full waiting list (409 E_CONFLICT) marks the line "not sent: too many waiting". sidepanel.ts (browser-only glue)
// drives the same calls.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildChatItems, createOpenQuestions, mergeAssistPoll, type AssistChatMessage } from "./sidepanel_api.ts";

const lines = (messages: AssistChatMessage[], thinking = false) =>
  buildChatItems(messages, { thinking }).map((i) => (i.role === "thinking" ? i.text : `${i.role}: ${i.text}${i.tag ? ` [${i.tag}]` : ""}`));

test("R181 side panel: three questions typed fast are all sent; each answer lands under its own question", () => {
  const chat: AssistChatMessage[] = [];
  const q = createOpenQuestions();
  const q1 = q.ask(chat, "Q1 first", "2026-12-08T10:00:00.000Z");
  const q2 = q.ask(chat, "Q2 second", "2026-12-08T10:00:00.100Z");
  const q3 = q.ask(chat, "Q3 third", "2026-12-08T10:00:00.200Z");
  assert.equal(q.busy(), true);
  assert.deepEqual(lines(chat, q.busy()), ["owner: Q1 first", "owner: Q2 second [waiting]", "owner: Q3 third [waiting]", "Thinking…"]);

  q.answer(chat, q1, { msg_id: "a1", role: "agent", text: "A1", at: "2026-12-08T10:00:05.000Z" });
  assert.deepEqual(lines(chat, q.busy()), ["owner: Q1 first", "agent: A1", "owner: Q2 second", "owner: Q3 third [waiting]", "Thinking…"]);
  assert.ok(String(q2.at) > "2026-12-08T10:00:05.000Z", "the next question's turn starts after the answer before it");

  q.answer(chat, q2, { msg_id: "a2", role: "agent", text: "A2", at: "2026-12-08T10:00:09.000Z" });
  q.answer(chat, q3, { msg_id: "a3", role: "agent", text: "A3", at: "2026-12-08T10:00:12.000Z" });
  assert.equal(q.busy(), false);
  assert.deepEqual(lines(chat, q.busy()), ["owner: Q1 first", "agent: A1", "owner: Q2 second", "agent: A2", "owner: Q3 third", "agent: A3"]);
});

test("R181 side panel: a poll that sorts the chat keeps a waiting question below the answers", () => {
  const chat: AssistChatMessage[] = [];
  const q = createOpenQuestions();
  const q1 = q.ask(chat, "Q1", "2026-12-08T10:00:00.000Z");
  q.ask(chat, "Q2", "2026-12-08T10:00:00.100Z");
  q.answer(chat, q1, { msg_id: "a1", role: "agent", text: "A1", at: "2026-12-08T10:00:05.000Z" });
  q.ask(chat, "Q3", "2026-12-08T10:00:01.000Z");
  const r = mergeAssistPoll(chat, { messages: [{ msg_id: "ml1", role: "agent", text: "mission step", at: "2026-12-08T10:00:06.000Z", mission_line: true }] });
  assert.ok(r.changed);
  assert.deepEqual(lines(r.messages), ["owner: Q1", "agent: A1", "owner: Q2", "agent: mission step", "owner: Q3 [waiting]"]);
});

test("R181 side panel: a full waiting list (409) marks the line 'not sent: too many waiting', never an unanswered question", () => {
  const chat: AssistChatMessage[] = [];
  const q = createOpenQuestions();
  const q1 = q.ask(chat, "Q9 one too many");
  const marked = q.fail(q1, "E_CONFLICT", "8 messages are already waiting for an answer in this chat. Wait for those answers, then send this again.");
  assert.equal(marked, true, "the panel shows no extra error line");
  assert.equal(q.busy(), false);
  assert.deepEqual(lines(chat), ["owner: Q9 one too many [not sent: too many waiting]"]);
  // any other error is the error line, as before
  const q2 = q.ask(chat, "Q10");
  assert.equal(q.fail(q2, "E_INTERNAL", "boom"), false);
  q.reset();
  assert.equal(q.busy(), false);
});
