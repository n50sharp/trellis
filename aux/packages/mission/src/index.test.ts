// Wave-0 skeleton test (specs/009-missions/tasks.md O9d): the package loads, the static page loads board.mjs,
// and the mission states match the mission_state_change schema.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { MISSION_STATES, MISSION_STATIC_DIR } from "./index.ts";

test("static/index.html loads board.mjs and board.mjs exists", () => {
  const html = fs.readFileSync(path.join(MISSION_STATIC_DIR, "index.html"), "utf8");
  assert.match(html, /<script type="module" src="\.\/board\.mjs"><\/script>/);
  assert.ok(fs.existsSync(path.join(MISSION_STATIC_DIR, "board.mjs")));
});

test("mission states match schema/v1/events.json mission_state_change", () => {
  const events = JSON.parse(
    fs.readFileSync(new URL("../../../../schema/v1/events.json", import.meta.url), "utf8"),
  ) as { kinds: Record<string, { properties: Record<string, { enum?: string[] }> }> };
  const change = events.kinds["mission_state_change"];
  assert.ok(change, "mission_state_change missing");
  assert.deepEqual(change.properties["to"]?.enum, [...MISSION_STATES]);
  assert.ok(events.kinds["mission_created"] && events.kinds["mission_planned"]);
});

test("R72: the package exports the learn service and its HTTP handler; the Watch me control is a static module", async () => {
  const m = await import("./index.ts");
  assert.equal(typeof m.LearnService, "function");
  assert.equal(typeof m.handleLearnHttp, "function");
  assert.equal(typeof m.learn.replaySkill, "function");
  for (const f of ["learn.mjs", "learn.css"]) assert.ok(fs.existsSync(path.join(MISSION_STATIC_DIR, f)), f);
});
