// R205-A: the mission session id the TaskRunner and the mission runner share.
import { test } from "node:test";
import assert from "node:assert/strict";
import { missionSessionId } from "./index.ts";

test("R205-A: a mission's session id is mission:<mission_id>", () => {
  assert.equal(missionSessionId("m1"), "mission:m1");
  assert.equal(missionSessionId("01JABC-x"), "mission:01JABC-x");
});
