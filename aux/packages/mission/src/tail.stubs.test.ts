// spec 013 T169: every wave-0 tail contract name is exported (kept green after the real cards land).
import assert from "node:assert/strict";
import { test } from "node:test";
import * as mission from "./index.ts";
import * as fleet from "../../fleet/src/index.ts";

const fn = (m: object, names: string[]) => {
  for (const n of names) assert.equal(typeof (m as Record<string, unknown>)[n], "function", n);
};

test("tail contract names are exported", () => {
  fn(mission, ["describe", "compile", "parse", "createDrafts", "handleRules", "diffLines"]);
  fn(mission, ["createSpans", "metrics", "toOtlpJson", "createPusher", "handleTraces"]);
  fn(mission, ["handleUpdates", "createBackupSchedule", "handleBackup"]);
  fn(mission.updates, ["createRollout", "handleUpdates"]);
  fn(mission.rules, ["compile", "handleRules"]);
  fn(mission.traces, ["createSpans"]);
  fn(mission.backup, ["createBackupSchedule"]);
  fn(fleet.minion, ["createUpdater"]);
});
