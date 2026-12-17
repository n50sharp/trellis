// The cleaner for a model's final reply.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanReply, hasDsmlToolCall } from "./reply_clean.ts";

test("v131d: hasDsmlToolCall sees DSML call tags (fullwidth or ASCII bars), not prose with bars or angle brackets", () => {
  assert.equal(hasDsmlToolCall('<｜DSML｜parameter name="ref" string="true">e78</｜DSML｜parameter>'), true);
  assert.equal(hasDsmlToolCall("</｜DSML｜invoke>\n</｜DSML｜tool_calls>"), true);
  assert.equal(hasDsmlToolCall('<|DSML|invoke name="x">'), true);
  assert.equal(hasDsmlToolCall("a | b, x < y, <b>bold</b>, ｜ alone, the word DSML, |DSML| only"), false);
  assert.equal(hasDsmlToolCall("OK"), false);
});

test("a clean 'OK' stays exactly 'OK'", () => {
  assert.equal(cleanReply("OK"), "OK");
});

test("normal text is untouched", () => {
  const t = "The build passed.\n\nTwo files changed: a.ts and b.ts. <b>bold</b> stays.";
  assert.equal(cleanReply(t), t);
});

test("DeepSeek-style tool-call markup is removed", () => {
  const raw = "OK<｜tool▁calls▁begin｜><｜tool▁call▁begin｜>function<｜tool▁sep｜>read\n```json\n{\"a\":1}\n```<｜tool▁call▁end｜><｜tool▁calls▁end｜>";
  assert.equal(cleanReply(raw), "OK");
});

test("an unclosed tool-call block drops to the end", () => {
  assert.equal(cleanReply("OK <｜tool▁calls▁begin｜><｜tool▁call▁begin｜>function<｜tool▁sep｜>x"), "OK");
});

test("<tool_call>...</tool_call> is removed, also when it is not closed", () => {
  assert.equal(cleanReply('Done.<tool_call>{"name":"x","arguments":{}}</tool_call>'), "Done.");
  assert.equal(cleanReply('Done.\n<tool_call>{"name":"x"'), "Done.");
});

test("stray control tokens are removed", () => {
  assert.equal(cleanReply("OK<｜end▁of▁sentence｜>"), "OK");
  assert.equal(cleanReply("OK<|im_end|>"), "OK");
});

test("an immediately repeated answer is folded", () => {
  assert.equal(cleanReply("OK OK"), "OK");
  assert.equal(cleanReply("OK\n\nOK\n\nOK"), "OK");
  assert.equal(cleanReply("OK<｜tool▁calls▁begin｜>junk<｜tool▁calls▁end｜>OK"), "OK");
  assert.equal(cleanReply("The answer is 42. The answer is 42."), "The answer is 42.");
});

test("a repeat that is not the whole answer is left alone", () => {
  assert.equal(cleanReply("OK, then OK."), "OK, then OK.");
});

test("empty and whitespace pass through safely", () => {
  assert.equal(cleanReply(""), "");
  assert.equal(cleanReply("  \n"), "");
});
