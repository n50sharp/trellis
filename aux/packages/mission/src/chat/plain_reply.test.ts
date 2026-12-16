// The plain-reply line in front of a machine agent's prompt (chat/plain_reply.ts). The reply format itself is in the agents' rules.
import assert from "node:assert/strict";
import { test } from "node:test";

import { PLAIN_REPLY, withPlainRule } from "./plain_reply.ts";

test("PLAIN_REPLY points at the reply style in the rules and keeps ids, paths and error codes out", () => {
  assert.equal(PLAIN_REPLY, "Follow the reply style in your rules. Leave out ids, file paths and error codes unless the owner asks for them.");
});

test("withPlainRule puts the line in front of the prompt once", () => {
  const once = withPlainRule("Open VAOS.");
  assert.equal(once, `${PLAIN_REPLY}\n\nOpen VAOS.`);
  assert.equal(withPlainRule("Open VAOS.", "s-agent"), once);
  assert.equal(once.split(PLAIN_REPLY).length - 1, 1);
});

test("withPlainRule leaves a prompt that already has the line as it is", () => {
  const once = withPlainRule("Open VAOS.");
  assert.equal(withPlainRule(once), once);
  const inside = `Earlier text.\n${PLAIN_REPLY}\nMore.`;
  assert.equal(withPlainRule(inside, "s-agent"), inside);
});

test("withPlainRule leaves a watch check (session work:...) as it is: it answers JSON", () => {
  assert.equal(withPlainRule("Answer with a JSON object.", "work:w_1"), "Answer with a JSON object.");
});
