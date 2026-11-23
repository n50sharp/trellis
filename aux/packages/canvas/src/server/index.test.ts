import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";

test("canvas skeleton loads and ships its static dir", async () => {
  const mod = await import("./index.ts");
  assert.deepEqual(Object.keys(mod), []);
  assert.ok(existsSync(new URL("../../static/", import.meta.url)));
});
