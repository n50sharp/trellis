import assert from "node:assert/strict";
import { test } from "node:test";
import * as modelTable from "./model_table.ts";
import {
  DEFAULT_WINDOW,
  effectiveTurnInputCap,
  lookupModelLimits,
  matchStaleModel,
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

test("D7: any window or output smaller than known (table or live) is raised unless pinned", () => {
  assert.equal(upgradeLegacyWindow("deepseek/deepseek-v4-flash-0731", 128_000), 1_000_000);
  assert.equal(upgradeLegacyWindow("deepseek/deepseek-v4-flash-0731", 131_072), 1_000_000, "non-preset 131072 is raised too");
  assert.equal(upgradeLegacyWindow("deepseek/deepseek-v4-flash-0731", 131_072, { pinned: true }), undefined, "pinned kept");
  assert.equal(upgradeLegacyWindow("claude-sonnet-4-6", 200_000), 1_000_000);
  assert.equal(upgradeLegacyWindow("claude-haiku-4-5", 200_000), undefined, "table agrees: not bigger");
  assert.equal(upgradeLegacyWindow("unknown", 128_000), undefined);
  assert.equal(upgradeLegacyWindow("unknown", 128_000, { live: 262_144 }), 262_144, "live /v1/models context_length raises unknown model");
  assert.equal(upgradeLegacyWindow("unknown", 128_000, { live: 262_144, pinned: true }), undefined, "pinned beats live too");
  assert.ok(upgradeLegacyMaxOutput("claude-sonnet-4-6", 4096)! > 4096);
  assert.ok(upgradeLegacyMaxOutput("claude-sonnet-4-6", 8192)! > 8192);
  assert.equal(upgradeLegacyMaxOutput("claude-sonnet-4-6", 8192, { pinned: true }), undefined);
});

test("D7: matchStaleModel maps loose name/punctuation/version variants without crossing families", () => {
  const list = [
    { id: "deepseek/deepseek-v4-flash-0731", label: "DeepSeek V4 Flash" },
    { id: "deepseek/deepseek-v4-pro", label: "DeepSeek V4 Pro" },
    { id: "nousresearch/hermes-4-70b", label: "Hermes 4 70B" },
    { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
    { id: "claude-haiku-4-5", label: "Claude Haiku 4.5" },
  ];
  assert.equal(matchStaleModel("deepseek/deepseek-v4-flash-0731", list), undefined, "exact match is not stale");
  assert.equal(matchStaleModel("Deepseek v4.1 flash", list)?.id, "deepseek/deepseek-v4-flash-0731");
  assert.equal(matchStaleModel("claude-sonnet-4.6", list)?.id, "claude-sonnet-4-6");
  assert.equal(matchStaleModel("hermes 4 70b", list)?.id, "nousresearch/hermes-4-70b");
  assert.equal(matchStaleModel("claude-sonnet-4.5", list), undefined, "different minor version 4.5 != 4.6");
  assert.equal(matchStaleModel("deepseek-v3-flash", list), undefined, "different major version v3 != v4");
  assert.equal(matchStaleModel("hermes-4-8b", list), undefined, "different size 8b != 70b");
  assert.equal(matchStaleModel("totally-unknown-model", list), undefined);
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

// cu5: DeepSeek V4.1 Flash 1214+ and deepseek-flash capability detection (image + computer_use).
const lookupModelCapabilities = (id: string) =>
  (modelTable as unknown as {
    lookupModelCapabilities: (id: string) => { image: boolean; computer_use: boolean };
  }).lookupModelCapabilities(id);

test("cu5: lookupModelCapabilities marks DeepSeek V4.1 Flash 1214+ and deepseek-flash as image + computer_use", () => {
  for (const id of [
    "deepseek/deepseek-v4.1-flash-1214",
    "deepseek/deepseek-v4.1-flash-1214:free",
    "deepseek/deepseek-v4.1-flash-1215",
    "deepseek/deepseek-v4.1-flash-1231",
    "deepseek/deepseek-v4.1-flash-20261214",
    "deepseek/deepseek-v4.1-flash-20270115",
    "DEEPSEEK/DEEPSEEK-V4.1-FLASH-1214",
    "deepseek-flash",
    "deepseek/deepseek-flash",
    "deepseek-flash-1214",
    "deepseek-flash-20270101",
  ]) {
    assert.deepEqual(lookupModelCapabilities(id), { image: true, computer_use: true }, id);
  }
  assert.equal(lookupModelLimits("deepseek/deepseek-v4.1-flash-1214")?.window, 1_000_000);
});

test("cu5: lookupModelCapabilities returns computer_use false for older DeepSeek, undated, invalid date, and other models; image is true (cu16)", () => {
  for (const id of [
    "deepseek/deepseek-v4-flash-0731",
    "deepseek/deepseek-v4-flash-1220",
    "deepseek/deepseek-v4-pro",
    "deepseek/deepseek-v4-pro-1220",
    "deepseek/deepseek-v4.1-flash-1017",
    "deepseek/deepseek-v4.1-flash-1017:tee",
    "deepseek-v4.1-flash",
    "~deepseek/deepseek-flash-latest",
    "deepseek/deepseek-flash-latest",
    "deepseek/deepseek-v4.1-flash-1301",
    "deepseek/deepseek-v4.1-flash-20261213",
    "claude-sonnet-4-6",
    "gpt-5",
    "unknown-model",
  ]) {
    assert.deepEqual(lookupModelCapabilities(id), { image: true, computer_use: false }, id);
  }
});

test("cu16: lookupModelCapabilities returns image true for every id (claude, nous, ryzen-like, unknown future); computer_use unchanged", () => {
  for (const id of ["claude-opus-5-5", "claude-sonnet-5-5[1m]", "Deepseek v4.1 flash", "nous/deepseek-v4.1-flash-1214", "qwen3-30b-a3b-ryzen", "zz-future-9"]) {
    assert.equal(lookupModelCapabilities(id).image, true, id);
  }
  assert.equal(lookupModelCapabilities("claude-opus-5-5").computer_use, false);
  assert.equal(lookupModelCapabilities("zz-future-9").computer_use, false);
  assert.equal(lookupModelCapabilities("nous/deepseek-v4.1-flash-1214").computer_use, true);
});
