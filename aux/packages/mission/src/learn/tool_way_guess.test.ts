// v1.0.12 (review MINOR B): the value guessed for a tool's input has the type the tool declares. A string input whose remembered answer
// value or example is a JSON number (321) was learned as the number 321, so the skill card said the input was a number and the plan check
// refused flight "SQ321". Pure functions: no app, no network.
import assert from "node:assert/strict";
import { test } from "node:test";
import { guessToolArgs, guessValue, type ToolMemory } from "./tool_way.ts";

const mem = (o: Record<string, string | number | boolean>): ToolMemory => new Map(Object.entries(o)) as ToolMemory;

test("a string input gets a remembered number as text", () => {
  const r = guessToolArgs({ params: [{ name: "flight", type: "string", required: true }] }, mem({ flight: 321 }));
  assert.deepEqual(r.args, { flight: "321" });
  assert.deepEqual(r.missing, []);
});

test("a string input gets a number example (or listed choice or hint) as text", () => {
  assert.deepEqual(guessToolArgs({ params: [{ name: "flight", type: "string", required: true, example: 321 }] }).args, { flight: "321" });
  assert.equal(guessValue({ name: "flight", type: "string", required: true, hint: 321 }), "321");
  assert.equal(guessValue({ name: "flight", type: "string", required: true, choice: 7 }), "7");
  assert.equal(guessValue({ name: "flight", type: "string", required: true }, undefined, 321), "321");
});

test("a number input still gets a number; a boolean a boolean; text stays text", () => {
  assert.deepEqual(guessToolArgs({ params: [{ name: "limit", type: "number", required: true }] }, mem({ limit: 5 })).args, { limit: 5 });
  assert.deepEqual(guessToolArgs({ params: [{ name: "limit", type: "integer", required: true, example: 5 }] }).args, { limit: 5 });
  assert.deepEqual(guessToolArgs({ params: [{ name: "limit", type: "integer", required: true }] }).args, { limit: 1 });
  assert.deepEqual(guessToolArgs({ params: [{ name: "all", type: "boolean", required: true }] }).args, { all: false });
  assert.deepEqual(guessToolArgs({ params: [{ name: "flight", type: "string", required: true }] }, mem({ flight: "SQ321" })).args, { flight: "SQ321" });
});

test("an input with no declared type keeps what the app said (a number stays a number)", () => {
  assert.equal(guessValue({ name: "q", required: true }, mem({ q: 321 })), 321);
});
