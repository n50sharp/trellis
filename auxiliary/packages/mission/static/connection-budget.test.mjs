import assert from "node:assert/strict";
import { test } from "node:test";
import { connectionBudget } from "./connection-budget.mjs";

test("D66: the default layout (Main Canvas + Canvas 2) holds at most 3 connections and leaves 3 for normal calls", () => {
  const b = connectionBudget({ canvases: [{ visible: true, held: true }, { visible: true, held: true }] });
  assert.deepEqual(b, { held: 3, free: 3, ok: true, heldCanvases: 2 });
});

test("D66: a minimized canvas, an empty slot and a short-poll picture hold nothing", () => {
  const b = connectionBudget({ canvases: [{ visible: false, held: true }, { visible: true, held: false }] });
  assert.equal(b.held, 1);
  assert.equal(b.free, 5);
});
