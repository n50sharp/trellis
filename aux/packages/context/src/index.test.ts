import { test } from "node:test";
import assert from "node:assert/strict";
import * as ctx from "./index.ts";

test("package exports the compiler, prune, compaction, handover and prompts", () => {
  assert.equal(ctx.PACKAGE, "@trellis/context");
  for (const name of ["ContextCompiler", "budgetFor", "pruneToolResultText", "digestOldToolResults", "compact", "decide", "handover", "startView", "estimateTokens"]) {
    assert.equal(typeof (ctx as Record<string, unknown>)[name], "function", name);
  }
  assert.equal(ctx.CONTEXT_DEFAULTS.budget_ratio, 0.45);
  assert.equal(ctx.CONTEXT_DEFAULTS.tool_result_blob_tokens, 8000);
  assert.equal(ctx.estimateTokens("abcdefgh"), 2);
  assert.match(ctx.SEGMENT_PROMPT_VERSION, /^segment\/\d+$/);
  assert.match(ctx.HANDOVER_PROMPT_VERSION, /^handover\/\d+$/);
});
