// V13J: reasoning effort on catalog models and the pi-ai compat flags that go with it.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as types from "./types.ts";
import type { CatalogModel } from "./types.ts";

const model = (id: string, api: CatalogModel["api"], effort?: string, capabilities: string[] = ["text", "tools", "reasoning"]) =>
  ({
    id,
    provider: api === "anthropic-messages" ? "anthropic" : "openai",
    api,
    egress_profile: "p",
    context_window: 200_000,
    max_output: 64_000,
    cost: { input: 1, output: 2, cache_read: 0.1, cache_write: 1 },
    capabilities,
    ...(effort === undefined ? {} : { reasoning_effort: effort }),
  }) as CatalogModel;
const effortOf = (entry: CatalogModel): unknown =>
  (types as unknown as { reasoningEffortOf: (e: CatalogModel) => unknown }).reasoningEffortOf(entry);
const compatOf = (entry: CatalogModel) =>
  (types.toPiModel(entry) as { compat?: { supportsDeveloperRole?: boolean; forceAdaptiveThinking?: boolean } }).compat;

test("V13J reasoningEffortOf returns low, medium, high for reasoning or thinking models", () => {
  for (const e of ["low", "medium", "high"]) {
    assert.equal(effortOf(model("gpt-5", "openai-completions", e)), e);
    assert.equal(effortOf(model("gpt-5", "openai-completions", e, ["thinking"])), e);
  }
});

test("V13J reasoningEffortOf is undefined for no value, a bad value, or a model that cannot reason", () => {
  for (const e of [undefined, "", "turbo", "HIGH"]) assert.equal(effortOf(model("gpt-5", "openai-completions", e)), undefined);
  assert.equal(effortOf(model("gpt-4.1", "openai-completions", "high", ["text", "tools"])), undefined);
  const bare = model("gpt-4.1", "openai-completions", "high");
  delete bare.capabilities;
  assert.equal(effortOf(bare), undefined);
});

test("V13J toPiModel with an effort keeps the system role on openai-completions", () => {
  assert.equal(compatOf(model("gpt-5", "openai-completions", "high"))?.supportsDeveloperRole, false);
});

test("V13J toPiModel with an effort uses adaptive thinking for Claude 5, opus 4.6-4.8 and sonnet 4.6", () => {
  for (const id of ["claude-sonnet-5-5[1m]", "claude-sonnet-5[1m]", "claude-haiku-5-5[1m]", "claude-opus-5-5[1m]", "claude-opus-5[1m]", "claude-fable-5-2[1m]", "claude-fable-5-1[1m]", "claude-opus-4-8[1m]", "claude-opus-4-7", "claude-opus-4-6", "claude-sonnet-4-6"]) {
    assert.equal(compatOf(model(id, "anthropic-messages", "high"))?.forceAdaptiveThinking, true, id);
  }
  for (const id of ["claude-haiku-4-5", "claude-haiku-4-5-20251001"]) {
    assert.notEqual(compatOf(model(id, "anthropic-messages", "high"))?.forceAdaptiveThinking, true, id);
  }
});

test("V13J toPiModel without an effective effort is exactly as before (no compat key)", () => {
  const cases = [
    model("gpt-5", "openai-completions"),
    model("claude-sonnet-5-5[1m]", "anthropic-messages", ""),
    model("claude-sonnet-4-6", "anthropic-messages", "high", ["text", "tools"]),
  ];
  for (const entry of cases) {
    assert.deepEqual(types.toPiModel(entry), {
      id: entry.id,
      name: entry.id,
      api: entry.api,
      provider: entry.provider,
      baseUrl: types.toPiModel(entry).baseUrl,
      input: ["text", "image"],
      cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1 },
      reasoning: entry.capabilities!.includes("reasoning"),
      contextWindow: 200_000,
      maxTokens: 64_000,
    });
  }
});

// cu5: computer_use and image capabilities on CatalogModel, toPiModel, supportsComputerUse, and resolveCatalogModel.
const supportsComputerUse = (entry: CatalogModel): boolean =>
  (types as unknown as { supportsComputerUse: (e: CatalogModel) => boolean }).supportsComputerUse(entry);

test("cu16: toPiModel sets input to [text, image] for every entry, with or without an image flag", () => {
  const future = model("zz-future-9", "openai-completions");
  delete future.capabilities;
  const cases: Array<[string, CatalogModel]> = [
    ["claude preset-like", model("claude-opus-5-5", "anthropic-messages", undefined, ["text", "tools"])],
    ["ryzen-like", model("qwen-local", "openai-completions", undefined, ["text", "tools", "reasoning"])],
    ["nous", { ...model("deepseek/deepseek-v4-flash-0731", "openai-completions", undefined, ["text", "tools"]), provider: "nous" }],
    ["unknown future id, capabilities undefined", future],
    ["explicit image", model("deepseek/deepseek-v4.1-flash-1214", "openai-completions", undefined, ["text", "tools", "image"])],
    ["image and computer_use", model("deepseek/deepseek-v4.1-flash-1214", "openai-completions", undefined, ["text", "tools", "reasoning", "image", "computer_use"])],
  ];
  for (const [name, entry] of cases) assert.deepEqual(types.toPiModel(entry).input, ["text", "image"], name);
});

test("cu5: supportsComputerUse checks computer_use in capabilities", () => {
  assert.equal(supportsComputerUse(model("deepseek/deepseek-v4.1-flash-1214", "openai-completions", undefined, ["text", "tools", "reasoning", "image", "computer_use"])), true);
  assert.equal(supportsComputerUse(model("m", "openai-completions", undefined, ["computer_use"])), true);
  assert.equal(supportsComputerUse(model("deepseek/deepseek-v4-flash-0731", "openai-completions", undefined, ["text", "tools", "reasoning", "image"])), false);
  const bare = model("m", "openai-completions");
  delete bare.capabilities;
  assert.equal(supportsComputerUse(bare), false);
});

test("cu5: catalog entry retains computer_use and image through resolveCatalogModel", () => {
  const entry = model("deepseek/deepseek-v4.1-flash-1214", "openai-completions", undefined, ["text", "tools", "reasoning", "image", "computer_use"]);
  assert.deepEqual(entry.capabilities, ["text", "tools", "reasoning", "image", "computer_use"]);
  const resolved = types.resolveCatalogModel([entry], "deepseek/deepseek-v4.1-flash-1214");
  assert.equal(resolved, entry);
  assert.deepEqual(resolved?.capabilities, ["text", "tools", "reasoning", "image", "computer_use"]);
  assert.equal(types.resolveCatalogModel([entry], `${entry.provider}/${entry.id}`), entry);
});
