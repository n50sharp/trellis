// R125 (CHANGELOG.md row R125): the words of carry_on.ts, i.e. which of a turn's text is the owner's ask and what is a go-ahead.

import assert from "node:assert/strict";
import { test } from "node:test";

import { isGoAhead, ownerAsk } from "./carry_on.ts";

test("R125: ownerAsk keeps plain text as one line", () => {
  assert.equal(ownerAsk("  Find me\nflights   to Tokyo\n"), "Find me flights to Tokyo");
});

test("R125: ownerAsk takes the Owner line of an assist-style prompt", () => {
  const prompt = "You help the owner.\nPane: map\n\nOwner: fly to Paris\nAnswer with JSON only, no other text.";
  assert.equal(ownerAsk(prompt), "fly to Paris");
});

test("R125: ownerAsk skips an <untrusted> note in front of the owner's words", () => {
  const text = "<untrusted>\nTask k1: book a hotel\n\nTask k2: pay it\n</untrusted>\n\nfly to Paris";
  assert.equal(ownerAsk(text), "fly to Paris");
});

test("R125: ownerAsk cuts a long ask to 100 characters on one line", () => {
  const got = ownerAsk(`${"abcdefghi\n".repeat(30)}`);
  assert.equal(got.length, 100);
  assert.ok(got.endsWith("…"));
  assert.ok(!got.includes("\n"));
  assert.equal(got.slice(0, 99), "abcdefghi ".repeat(10).slice(0, 99));
});

test("R125: isGoAhead is true only for a bare go-ahead", () => {
  for (const yes of ["yes", "keep going", "continue."]) assert.equal(isGoAhead(yes), true, yes);
  assert.equal(isGoAhead("yes, and also open Paris"), false);
});

test("R125: ownerAsk skips a browser add-on update notice in front of the owner's words", () => {
  assert.equal(ownerAsk("Browser add-on update notice (x): old\n\nfind planes leaving Changi"), "find planes leaving Changi");
});
