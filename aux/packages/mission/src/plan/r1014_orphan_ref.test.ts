// v1.0.14: guards around the review t99bb8177 R161 fix: a command that reads an earlier answer is kept while an earlier step runs a command.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readsEarlierAnswer } from "./command_step.ts";

test("v1.0.14: readsEarlierAnswer: '@field' and a blank or missing identity input read an earlier answer; a given one does not", () => {
  assert.equal(readsEarlierAnswer({ icao24: "@id" }), true);
  assert.equal(readsEarlierAnswer({ callsign: "<from step 1>" }), true);
  assert.equal(readsEarlierAnswer({}, ["icao24"]), true);
  assert.equal(readsEarlierAnswer({ icao24: "7c6b2d" }, ["icao24"]), false);
  assert.equal(readsEarlierAnswer({ "area.lat": "1.36", "area.lon": "103.99" }, ["area.lat", "area.lon", "area.radius_km"]), false);
});

test("v1.0.14 lows: a literal identity value keeps the hint even when the skill takes another identity input too", () => {
  assert.equal(readsEarlierAnswer({ icao24: "7c6b2d" }, ["icao24", "callsign"]), false);
  assert.equal(readsEarlierAnswer({ icao24: "7c6b2d", callsign: "@callsign" }, ["icao24", "callsign"]), false);
  assert.equal(readsEarlierAnswer({ icao24: "@id" }, ["icao24", "callsign"]), true);
});
