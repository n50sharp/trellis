import { test } from "node:test";
import assert from "node:assert/strict";
import { PROVIDER_PRESETS } from "./providers.ts";

test("claude preset has no key, anthropic-messages api, zero cost, and pinned models; other presets unchanged", () => {
  assert.deepEqual(
    PROVIDER_PRESETS.map((p) => p.id),
    ["nous", "anthropic", "openai", "google", "openrouter", "claude"],
  );

  const claude = PROVIDER_PRESETS.find((p) => p.id === "claude");
  assert.ok(claude, "claude preset must exist");
  assert.equal(claude.api, "anthropic-messages");
  assert.equal(claude.key_header, "");
  assert.equal(claude.key_scheme, "");
  assert.equal(claude.default, undefined);

  const ids = claude.models.map((m) => m.id);
  assert.deepEqual(ids, [
    "claude-sonnet-5-5[1m]",
    "claude-sonnet-5[1m]",
    "claude-haiku-5-5[1m]",
    "claude-haiku-4-5-20251001",
    "claude-opus-5-5[1m]",
    "claude-opus-5[1m]",
    "claude-opus-4-8[1m]",
    "claude-fable-5-2[1m]",
    "claude-fable-5-1[1m]",
  ]);
  for (const m of claude.models) {
    assert.deepEqual(m.cost, { input: 0, output: 0, cache_read: 0, cache_write: 0 }, `${m.id} cost must be zero`);
    if (m.id.endsWith("[1m]")) {
      assert.equal(m.context_window, 1_000_000, `${m.id} must have 1M window`);
    } else {
      assert.equal(m.context_window, 200_000, `${m.id} must have 200K window`);
    }
    assert.ok(m.max_output > 4096, `${m.id} max_output`);
  }

  // Existing presets stay intact.
  const anthropic = PROVIDER_PRESETS.find((p) => p.id === "anthropic")!;
  assert.equal(anthropic.key_header, "x-api-key");
  assert.equal(anthropic.models[0]!.cost?.input, 3);
});
