// Wave-0 skeleton test (specs/009-missions/tasks.md O9d): the package and its sub-modules load and the task
// kinds match the fleet kind table (schema/v1/fleet/kinds.json).
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

import * as fleet from "./index.ts";

test("@trellis/fleet loads queue, minion and dispatch", () => {
  assert.equal(typeof fleet.queue, "object");
  assert.equal(typeof fleet.minion, "object");
  assert.equal(typeof fleet.dispatch, "object");
});

test("task kinds are in the fleet kind table as origin X", () => {
  const table = JSON.parse(
    fs.readFileSync(new URL("../../../../schema/v1/fleet/kinds.json", import.meta.url), "utf8"),
  ) as { kinds: { kind: string; origin: string }[] };
  for (const kind of fleet.TASK_KINDS) {
    const row = table.kinds.find((k) => k.kind === kind);
    assert.ok(row, `${kind} missing from kinds.json`);
    assert.equal(row.origin, "X", kind);
  }
});
