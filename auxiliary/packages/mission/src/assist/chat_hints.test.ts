import { test } from "node:test";
import assert from "node:assert/strict";
import { CHAT_HINTS, chatHintsReply } from "./chat_hints.ts";
import { chatActionOf, pageActionOf } from "./chat_actions.ts";

test("chatHintsReply returns 7-line plain list for help and what can I type", () => {
  for (const q of ["help", "Help!", "what can I type", "What can I type?"]) {
    const reply = chatHintsReply(q);
    assert.ok(reply, q);
    const lines = reply.split("\n");
    assert.equal(lines.length, 7);
    assert.deepEqual(lines, [...CHAT_HINTS]);
  }
  assert.equal(chatHintsReply("hello"), undefined);
  assert.equal(chatHintsReply(42), undefined);
});

test("every command in CHAT_HINTS is accepted by the parsers (no dead hint)", () => {
  assert.ok(pageActionOf("open notepad on effibit01"));
  assert.ok(pageActionOf("open http://host:3000"));
  assert.ok(pageActionOf("close the app"));
  assert.ok(pageActionOf("new chat"));
  assert.ok(pageActionOf("show my skills"));
  assert.ok(chatActionOf("archive mission Changi"));
  assert.ok(chatActionOf("delete mission Changi"));
});
