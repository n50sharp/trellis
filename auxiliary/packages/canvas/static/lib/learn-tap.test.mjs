import assert from "node:assert/strict";
import { test } from "node:test";
import { createLearnTap, learnEvents } from "./learn-tap.mjs";

test("learnEvents keeps clicks, wheel, keys down and text; drops moves and key-ups", () => {
  const out = learnEvents([{ type: "move" }, { type: "down" }, { type: "up" }, { type: "key_up" }, { type: "key_down" }, { type: "text" }, { type: "wheel" }, null]);
  assert.deepEqual(out.map((e) => e.type), ["down", "key_down", "text", "wheel"]);
});

test("not recording: tap sends nothing; recording: batches go to the session in order and the tap waits for the answer", async () => {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    await new Promise((r) => setTimeout(r, 5));
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const tap = createLearnTap({ fetch });
  await tap.tap([{ type: "down", x: 1, y: 2 }]);
  assert.equal(calls.length, 0);
  assert.equal(tap.active(), false);
  tap.set("lr-1");
  assert.equal(tap.active(), true);
  const a = tap.tap([{ type: "down", x: 1, y: 2 }, { type: "move", x: 3, y: 4 }]);
  const b = tap.tap([{ type: "text", text: "hi" }]);
  await a;
  assert.ok(calls.length >= 1);
  await b;
  assert.deepEqual(calls.map((c) => c.body.events[0].type), ["down", "text"], "in order");
  assert.deepEqual(calls.map((c) => c.url), ["/mission/api/learn/lr-1/events", "/mission/api/learn/lr-1/events"]);
  assert.deepEqual(calls[0].body.events.map((e) => e.type), ["down"]);
  await tap.tap([{ type: "move", x: 1, y: 1 }]);
  assert.equal(calls.length, 2, "a batch with only moves is not sent");
  tap.set("");
  await tap.tap([{ type: "down", x: 1, y: 1 }]);
  assert.equal(calls.length, 2);
});

test("a refused or failing recorder shows one note and never throws (the owner's input still goes on)", async () => {
  const notes = [];
  let mode = "refuse";
  const fetch = async () => {
    if (mode === "throw") throw new Error("down");
    return { ok: false, status: 409, json: async () => ({ error: { message: "this recording is saved" } }) };
  };
  const tap = createLearnTap({ fetch, onProblem: (m) => notes.push(m) });
  tap.set("lr-1");
  await tap.tap([{ type: "down", x: 1, y: 1 }]);
  await tap.tap([{ type: "down", x: 1, y: 1 }]); // within 1 s: no second note
  assert.deepEqual(notes, ["Not recorded: this recording is saved"]);
  mode = "throw";
  await new Promise((r) => setTimeout(r, 1010));
  await tap.tap([{ type: "down", x: 1, y: 1 }]);
  assert.deepEqual(notes.at(-1), "Not recorded: down");
});
