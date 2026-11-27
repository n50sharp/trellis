import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_WINDOW,
  effectiveTurnInputCap,
  lookupModelLimits,
  resolveMaxOutput,
  resolveWindow,
  scaledTurnInputCap,
  upgradeLegacyMaxOutput,
  upgradeLegacyWindow,
} from "./model_table.ts";

test("table: DeepSeek V4 Flash is 1M, through a provider prefix and a date suffix; the longest key wins", () => {
  assert.equal(lookupModelLimits("deepseek/deepseek-v4-flash-0731")?.window, 1_000_000);
  assert.equal(lookupModelLimits("deepseek-v3.2")?.window, 65_536);
  assert.equal(lookupModelLimits("deepseek-coder")?.window, 128_000);
  assert.equal(lookupModelLimits("claude-haiku-4-5")?.window, 200_000);
  assert.equal(lookupModelLimits("claude-sonnet-4-6")?.window, 1_000_000);
  assert.equal(lookupModelLimits("gpt-4.1")?.window, 1_047_576);
  assert.equal(lookupModelLimits("gemini-2.5-pro")?.window, 1_048_576);
  assert.equal(lookupModelLimits("a-model-nobody-knows"), undefined);
});

test("table: a Claude output cap is no longer 4096", () => {
  assert.ok(lookupModelLimits("claude-sonnet-4-6")!.max_output > 4096);
  assert.ok(lookupModelLimits("claude-haiku-4-5")!.max_output > 4096);
});

test("lookup order: explicit models.toml > live /v1/models > table > safe default", () => {
  const id = "deepseek/deepseek-v4-flash-0731";
  assert.equal(resolveWindow({ id, explicit: 64_000, live: 500_000 }), 64_000);
  assert.equal(resolveWindow({ id, live: 500_000 }), 500_000);
  assert.equal(resolveWindow({ id }), 1_000_000);
  assert.equal(resolveWindow({ id: "unknown-model" }), DEFAULT_WINDOW);
  assert.equal(resolveWindow({ id, explicit: 0, live: Number.NaN }), 1_000_000, "zero / NaN are not values");
  assert.equal(resolveMaxOutput({ id: "claude-haiku-4-5" }) > 4096, true);
  assert.equal(resolveMaxOutput({ id: "claude-haiku-4-5", explicit: 2000 }), 2000);
});

test("old presets: 128000 / 200000 for a model the table knows is bigger are upgraded; others are left", () => {
  assert.equal(upgradeLegacyWindow("deepseek/deepseek-v4-flash-0731", 128_000), 1_000_000);
  assert.equal(upgradeLegacyWindow("claude-sonnet-4-6", 200_000), 1_000_000);
  assert.equal(upgradeLegacyWindow("claude-haiku-4-5", 200_000), undefined, "table agrees: not bigger");
  assert.equal(upgradeLegacyWindow("deepseek/deepseek-v4-flash-0731", 300_000), undefined, "not a preset value: the owner's");
  assert.equal(upgradeLegacyWindow("unknown", 128_000), undefined);
  assert.ok(upgradeLegacyMaxOutput("claude-sonnet-4-6", 4096)! > 4096);
  assert.equal(upgradeLegacyMaxOutput("claude-sonnet-4-6", 5000), undefined);
});

test("per-turn cap: 0.70 x window x calls; the old 2,000,000 preset is replaced, bigger owner values stay", () => {
  assert.equal(scaledTurnInputCap(1_000_000, 10), 7_000_000);
  assert.equal(scaledTurnInputCap(200_000, 20), 2_800_000);
  assert.equal(effectiveTurnInputCap(undefined, 1_000_000, 10), 7_000_000);
  assert.equal(effectiveTurnInputCap(2_000_000, 1_000_000, 10), 7_000_000, "old preset scales up");
  assert.equal(effectiveTurnInputCap(2_000_000, 128_000, 5), 2_000_000, "never lowers the old preset");
  assert.equal(effectiveTurnInputCap(50_000_000, 1_000_000, 10), 50_000_000, "explicit above the default stays");
  assert.equal(effectiveTurnInputCap(300_000, 1_000_000, 10), 300_000, "a deliberate lower value stays");
});
