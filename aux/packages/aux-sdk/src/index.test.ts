// Implements tests for @trellis/aux-sdk (docs/spec/05-design.md section 6.1 and section 9).
import assert from "node:assert/strict";
import { test } from "node:test";
import { SDK_VERSION } from "./index.ts";

test("SDK_VERSION equals 0.0.0", () => {
  assert.equal(SDK_VERSION, "0.0.0");
});
