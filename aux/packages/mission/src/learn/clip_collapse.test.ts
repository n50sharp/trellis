// N21 review cycle 3: util/text.ts clip only cuts, but the learn code's own clips also collapsed whitespace before the
// cut (tool descriptions and journal lines come from app files with newlines and indentation). Both must stay one line.
import assert from "node:assert/strict";
import { test } from "node:test";
import { clip } from "./plan_journal_words.ts";
import { parseToolList } from "./seed.ts";

test("journal clip collapses whitespace runs before the cut", () => {
  assert.equal(clip("  one\n   two\t three  ", 40), "one two three");
  assert.equal(clip("aaaa bbbb cccc", 8), "aaaa bb…");
});

test("a tool description with newlines and indentation is stored as one clean line", () => {
  const list = parseToolList(JSON.stringify([{ name: "list_orders", description: "List the orders\n    in the shop\n\n  (paged)" }]));
  assert.equal(list[0]!.description, "List the orders in the shop (paged)");
});
