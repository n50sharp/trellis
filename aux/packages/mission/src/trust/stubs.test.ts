// Every wave-0 trust contract name is exported (spec 012 T155); real cards replace the stubs, the names stay.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as mission from "../index.ts";

test("trust contract names are exported from the mission index", () => {
  for (const name of [
    "createModes",
    "handleMode",
    "createRecommendations",
    "handleRecommendation",
    "createOrderGrouping",
    "createCorrelator",
    "handleAudit",
    "setTrustProjector",
  ]) {
    assert.equal(typeof (mission as Record<string, unknown>)[name], "function", name);
  }
});
