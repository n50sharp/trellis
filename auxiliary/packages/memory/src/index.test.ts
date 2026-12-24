import { test } from "node:test";
import assert from "node:assert/strict";
import * as mem from "./index.ts";

test("package exports the library surface T033 wires into trellis-aux", () => {
  assert.equal(mem.PACKAGE, "@trellis/memory");
  for (const name of [
    "openNodeDb", "Projector", "recall", "historySearch", "historyGrep", "historyExpand", "listItems", "remember",
    "HashEmbedder", "quantizeInt8", "SqliteVectorIndex", "BuiltinProvider", "ProviderRegistry", "RECALL_WEIGHTS", "estimateTokens",
  ]) {
    assert.ok(name in mem, `missing export ${name}`);
  }
  assert.equal(mem.estimateTokens("12345678"), 2);
});
