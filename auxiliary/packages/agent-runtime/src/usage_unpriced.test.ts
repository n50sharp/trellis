import assert from "node:assert/strict";
import test from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { addTurnUsage, computeCallUsage, emptyTurnUsage } from "./usage.ts";
import type { CatalogModel } from "./types.ts";

function fakeAssistantMsg(input = 1000, output = 500): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text: "ok" }],
    api: "openai-completions",
    provider: "nous",
    model: "test-model",
    usage: {
      input,
      output,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: input + output,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: Date.now(),
  };
}

function baseModel(cost: CatalogModel["cost"]): CatalogModel {
  return {
    id: "test-model",
    provider: "nous",
    api: "openai-completions",
    egress_profile: "nous",
    context_window: 128000,
    max_output: 4096,
    cost,
  };
}

test("computeCallUsage marks model with no rates as unpriced and omits cost", () => {
  const model = baseModel({} as CatalogModel["cost"]);
  const payload = computeCallUsage(fakeAssistantMsg(1000, 500), model, 0);
  assert.equal(payload.unpriced, true);
  assert.equal("cost" in payload, false, "cost must be absent for unpriced model");
  assert.equal(payload.input, 1000);
  assert.equal(payload.output, 500);
});

test("computeCallUsage keeps explicit zero rates as priced 0", () => {
  const model = baseModel({ input: 0, output: 0, cache_read: 0, cache_write: 0 });
  const payload = computeCallUsage(fakeAssistantMsg(1000, 500), model, 0);
  assert.equal(payload.unpriced, undefined);
  assert.equal(payload.cost, 0);
});

test("computeCallUsage computes cost for priced model and addTurnUsage handles unpriced", () => {
  const priced = baseModel({ input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 });
  const p1 = computeCallUsage(fakeAssistantMsg(1_000_000, 100_000), priced, 0);
  assert.equal(p1.unpriced, undefined);
  assert.ok(Math.abs((p1.cost ?? 0) - 4.5) < 1e-9);

  const unpriced = baseModel({} as CatalogModel["cost"]);
  const p2 = computeCallUsage(fakeAssistantMsg(200, 100), unpriced, 0);
  const acc = emptyTurnUsage();
  addTurnUsage(acc, p2);
  assert.equal(acc.input, 200);
  assert.equal(acc.output, 100);
  assert.equal(acc.cost, 0);
  assert.equal(Number.isNaN(acc.cost), false);
});
