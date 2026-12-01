// R87 (v0.11.2, Testrun 7): with no image-reading model the first vision answer in a turn is clear and final, later
// ones in the same turn are short and make no backend call (no screenshot, no analyze). A machine WITH a model is unchanged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Registry } from "./registry.ts";
import { visionTools, NO_VISION_FIRST_MESSAGE, NO_VISION_AGAIN_MESSAGE, type VisionBackend } from "./vision.ts";
import { makeCtx, tempDir, rmrf, text } from "./testutil.ts";

function noModelBackend() {
  const calls = { analyze: 0, screenshot: 0 };
  const b: VisionBackend = {
    hasModel: () => false,
    async analyze() {
      calls.analyze++;
      return "never";
    },
    async screenshot() {
      calls.screenshot++;
      return null;
    },
  };
  return { b, calls };
}

function setup(b: VisionBackend, turnId: string) {
  const ws = tempDir();
  const reg = new Registry();
  for (const t of visionTools(() => b)) reg.register(t);
  const ctx = makeCtx(ws, { turnId });
  let i = 0;
  return {
    reg,
    call: (args: unknown, tid?: string) => reg.runTool("vision_analyze", args, { ...ctx, ...(tid ? { turnId: tid } : {}), toolCallId: `tc-${++i}` }),
    done: () => rmrf(ws),
  };
}

test("first no-model answer is the full final message; the 2nd and 3rd are short and make no backend call", async () => {
  const { b, calls } = noModelBackend();
  const t = setup(b, "turn-1");
  try {
    const first = await t.call({ image: "pane-1" });
    assert.equal(text(first), NO_VISION_FIRST_MESSAGE);
    assert.match(text(first), /^No model on this machine can read images\./);
    assert.match(text(first), /Do not take more screenshots or look at the screen again in this task/);
    assert.match(text(first), /page text tools/);
    assert.match(text(first), /tell the owner once that an image model is needed/);
    const second = await t.call({ image: "pane-1", question: "a different question" });
    const third = await t.call({ image: "other.png" });
    assert.equal(text(second), NO_VISION_AGAIN_MESSAGE);
    assert.equal(text(third), NO_VISION_AGAIN_MESSAGE);
    assert.match(NO_VISION_AGAIN_MESSAGE, /still no image model - stop looking/);
    assert.ok(NO_VISION_AGAIN_MESSAGE.length < NO_VISION_FIRST_MESSAGE.length / 2);
    assert.deepEqual(calls, { analyze: 0, screenshot: 0 });
  } finally {
    t.done();
  }
});

test("the no-model answers are marked in details so the loop can count them", async () => {
  const { b } = noModelBackend();
  const t = setup(b, "turn-1");
  try {
    const first = await t.call({ image: "pane-1" });
    const again = await t.call({ image: "pane-1" });
    assert.equal((first.details as { data?: { no_vision_model?: boolean } }).data?.no_vision_model, true);
    assert.equal((again.details as { data?: { no_vision_model?: boolean } }).data?.no_vision_model, true);
  } finally {
    t.done();
  }
});

test("a new turn starts again with the full message", async () => {
  const { b } = noModelBackend();
  const t = setup(b, "turn-1");
  try {
    assert.equal(text(await t.call({ image: "a" }, "turn-1")), NO_VISION_FIRST_MESSAGE);
    assert.equal(text(await t.call({ image: "b" }, "turn-1")), NO_VISION_AGAIN_MESSAGE);
    assert.equal(text(await t.call({ image: "c" }, "turn-2")), NO_VISION_FIRST_MESSAGE);
  } finally {
    t.done();
  }
});

test("a machine WITH a vision model is unchanged: every call goes to the backend", async () => {
  const seen: string[] = [];
  const b: VisionBackend = {
    hasModel: () => true,
    async analyze(r) {
      seen.push(r.question);
      return `saw: ${r.question}`;
    },
    async screenshot() {
      return { mediaType: "image/png", base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==" };
    },
  };
  const t = setup(b, "turn-1");
  try {
    for (let i = 0; i < 5; i++) {
      const r = await t.call({ image: "pane-1", question: `q${i}` });
      assert.equal(text(r), `saw: q${i}`);
      assert.equal((r.details as { data?: { no_vision_model?: boolean } }).data?.no_vision_model, undefined);
    }
    assert.equal(seen.length, 5);
  } finally {
    t.done();
  }
});
