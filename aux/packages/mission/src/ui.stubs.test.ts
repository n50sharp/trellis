// spec 015 T192: every wave-0 contract name is exported (kept green after the real cards land).
import assert from "node:assert/strict";
import { test } from "node:test";
import * as mission from "./index.ts";
import * as fleet from "../../fleet/src/index.ts";

const fn = (m: object, names: string[]) => {
  for (const n of names) assert.equal(typeof (m as Record<string, unknown>)[n], "function", n);
};

test("ui flow contract names are exported", () => {
  fn(mission, ["createWelcome", "createFlow", "handleWelcome", "createAssist", "handleAssist"]);
  fn(mission, ["createTeam", "handleTeam", "createTerminalService", "handleTerminal"]);
  fn(mission.welcome, ["createWelcome", "createFlow", "handleWelcome"]);
  fn(mission.assist, ["createAssist", "handleAssist"]);
  fn(mission.team, ["createTeam", "handleTeam"]);
  fn(mission.terminal, ["createTerminalService", "handleTerminal"]);
  assert.ok(Array.isArray(mission.PROVIDER_PRESETS));
  fn(fleet, ["createTerminalHandler"]);
});
