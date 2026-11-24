// spec 011 T135: every wave-0 stub is exported under its contract name (kept green after the real cards land).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as skills from "../../skills/src/index.ts";
import * as memory from "../../memory/src/index.ts";
import * as fleet from "../../fleet/src/index.ts";
import * as mission from "./index.ts";

const has = (m: object, names: string[]) => {
  for (const n of names) assert.equal(typeof (m as Record<string, unknown>)[n], "function", n);
};

test("contract names are exported", () => {
  has(skills, ["classifyChange", "runT1Gate", "candidateHash", "parseDriverSkill", "driversForApp", "driverPromptBlock", "proposeDriverChange", "createSkillAdopter"]);
  has(memory, ["redactForFleet", "proposeFleetMemory", "createFleetPull"]);
  has(fleet.fleetmem, ["FleetMemoryStore", "intakeMemoryProposal", "serveMemoryPull", "pushToNodes"]);
  has(fleet, ["proposeT1Change", "changeToolSpec"]);
  has(fleet.changes, ["createChanges", "intakeChange", "decideChange"]);
  has(mission, ["createGapHandler", "handleChanges", "createRollout", "createNotifier", "createTelegramChannel", "parseNotifyConfig"]);
});
