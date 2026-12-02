// R104b (Kheira v0.1.0): the agents' own prompts and the server's messages say Kheira; inside names stay as they are.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

import { ASSIST_PERSONA, PLANNER_PERSONA, WORKER_PERSONA } from "./agent_profiles.ts";

test("R104b: every agent persona introduces the product as Kheira", () => {
  for (const p of [ASSIST_PERSONA, PLANNER_PERSONA, WORKER_PERSONA]) {
    assert.match(p, /Kheira/);
    assert.doesNotMatch(p, /Trellis/);
  }
});

test("R104b: the not-ready messages say Kheira; inside names (live header, env var) stay", () => {
  const wire = fs.readFileSync(new URL("./wire_turns.ts", import.meta.url), "utf8");
  assert.match(wire, /Restart Kheira so it can start/);
  assert.doesNotMatch(wire, /restart Trellis/i);
  const panes = fs.readFileSync(new URL("./panes.ts", import.meta.url), "utf8");
  assert.match(panes, /Trellis-Live-Req/);
  const tailnet = fs.readFileSync(new URL("./tailnet.ts", import.meta.url), "utf8");
  assert.match(tailnet, /TRELLIS_MINION_PAGE_URL/);
  assert.doesNotMatch(tailnet, /Open Trellis/);
});
