// D109a: look() gives the page address as a line, so a mission step's done-when can be checked against the map position in it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { LearnService } from "./index.ts";
import { FixturePane, LAYOUT_A, MemStore } from "./fixture.test-util.ts";

test("look() lists the page address after the title", async () => {
  const pane = new FixturePane(LAYOUT_A, "World map");
  pane.url = "http://maps.test:8080/#v=2&lat=1.3644&lon=103.9915";
  const svc = new LearnService({ panes: pane, store: new MemStore(), settleMs: 0, sleep: async () => {} });
  const lines = await svc.look("p1");
  assert.equal(lines[0], 'page "World map"');
  assert.equal(lines[1], 'address "http://maps.test:8080/#v=2&lat=1.3644&lon=103.9915"');
});
