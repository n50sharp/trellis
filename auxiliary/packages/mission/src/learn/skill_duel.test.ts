// Pure unit tests for K1 skill duel helpers (skill_duel.ts): clean check, median timing, way ranking, and duel verdict.
import assert from "node:assert/strict";
import { test } from "node:test";
import { skillHash } from "../../../aux-sdk/src/fingerprint.ts";
import { buildSkillText } from "./skillfile.ts";
import {
  isCleanSkill,
  judgeDuel,
  medianMs,
  wayOfSkill,
  wayRank,
  type DuelSide,
  type SkillRunCheck,
} from "./skill_duel.ts";
import type { LearnedSkillData, LearnStep } from "./types.ts";

const ORIGIN = "http://maps.test:8080";
const APP = { name: "World map", origin: ORIGIN };
const click1 = (name: string): LearnStep => ({
  kind: "click",
  target: { role: "button", name, point: { x: 10, y: 10 }, vw: 1280, vh: 720 },
});

function skillData(overrides: Partial<LearnedSkillData> = {}): LearnedSkillData {
  return {
    v: 1,
    app: APP,
    name: "Show cloud layer",
    start_url: `${ORIGIN}/world`,
    steps: [click1("Layers"), click1("Cloud layer")],
    test: { status: "working", at: "2026-12-14T00:00:00Z" },
    ...overrides,
  };
}

test("isCleanSkill: true only when test.status is working and no failed/needs_agent run exists for the current version", () => {
  const v1 = skillData();
  const v1Text = buildSkillText(v1);
  const v1Hash = skillHash(v1Text, "learned");

  assert.equal(isCleanSkill(v1), true);
  assert.equal(isCleanSkill(v1, [], v1Text), true);
  assert.equal(isCleanSkill(v1, [{ result: "worked", steps_version: 1 }, { result: "already_past", steps_version: 1 }], v1Text), true);

  // missing / untested / not_working -> false
  assert.equal(isCleanSkill(skillData({ test: undefined })), false);
  assert.equal(isCleanSkill(skillData({ test: { status: "untested", reason: "never run" } })), false);
  assert.equal(isCleanSkill(skillData({ test: { status: "not_working", reason: "gone" } })), false);

  // failed or needs_agent for current steps_version -> false
  const badV1: SkillRunCheck[] = [{ result: "failed", steps_version: 1 }];
  assert.equal(isCleanSkill(v1, badV1, v1Text), false);
  assert.equal(isCleanSkill(v1, [{ result: "needs_agent", steps_version: 1 }], v1Text), false);

  // v1 run without steps_version matches by skill_hash
  assert.equal(isCleanSkill(v1, [{ result: "failed", skill_hash: v1Hash }], v1Text), false);
  assert.equal(isCleanSkill(v1, [{ result: "needs_agent", skill_hash: v1Hash }], v1Text), false);
  // older skill_hash does not taint the current skill
  assert.equal(isCleanSkill(v1, [{ result: "failed", skill_hash: "000000000000" }], v1Text), true);

  // failure on older steps_version (v1) does not taint v2
  const v2 = skillData({ steps_version: 2 });
  const v2Text = buildSkillText(v2);
  assert.equal(isCleanSkill(v2, [{ result: "failed", steps_version: 1 }, { result: "needs_agent", steps_version: 1 }], v2Text), true);
  assert.equal(isCleanSkill(v2, [{ result: "failed", steps_version: 1 }, { result: "worked", steps_version: 2 }], v2Text), true);
  // failure on v2 -> false
  assert.equal(isCleanSkill(v2, [{ result: "failed", steps_version: 2 }], v2Text), false);
});

test("medianMs: handles empty, single, odd, even, and unsorted inputs", () => {
  assert.equal(medianMs([]), 0);
  assert.equal(medianMs([10]), 10);
  assert.equal(medianMs([100, 120]), 110);
  assert.equal(medianMs([300, 100, 200]), 200);
  assert.equal(medianMs([400, 100, 300, 200]), 250);
});

test("wayOfSkill and wayRank: tool/api (4) > read (3) > address (2) > click (1)", () => {
  assert.equal(wayRank("tool"), 4);
  assert.equal(wayRank("read"), 3);
  assert.equal(wayRank("address"), 2);
  assert.equal(wayRank("click"), 1);

  const mcpTool = skillData({
    steps: [],
    tool: { via: "mcp", endpoint: "/mcp", steps: [{ tool: "cloud_on", args: {}, kind: "read" }] },
  });
  const apiTool = skillData({
    steps: [],
    tool: { via: "api", endpoint: "/api/cloud", steps: [{ tool: "/api/cloud", args: {}, kind: "read" }] },
  });
  const readData = skillData({
    steps: [],
    goal: { text: "List clouds", check: { kind: "data", op: "List clouds", fields: ["id"] } },
  });
  const directAddr = skillData({
    direct: { in: "query", key: "layer", value: "cloud" },
  });
  const clicksOnly = skillData();

  assert.equal(wayRank(wayOfSkill(mcpTool)), 4);
  assert.equal(wayRank(wayOfSkill(apiTool)), 4);
  assert.equal(wayOfSkill(readData), "read");
  assert.equal(wayOfSkill(directAddr), "address");
  assert.equal(wayOfSkill(clicksOnly), "click");
});

test("judgeDuel: keeps old on failure or tie, promotes new when clearly better without unacceptable regressions", () => {
  const side = (o: Partial<DuelSide> = {}): DuelSide => ({
    passes: 2,
    total: 2,
    ms: [200, 200],
    steps: 2,
    way: "click",
    ...o,
  });

  // candidate fails a run -> old wins
  const candFail = judgeDuel(side(), side({ passes: 1, ms: [50, 50], steps: 1, way: "tool" }));
  assert.equal(candFail.winner, "old");

  // tie -> old wins
  const tie = judgeDuel(side(), side());
  assert.equal(tie.winner, "old");
  assert.equal(tie.oldMs, 200);
  assert.equal(tie.newMs, 200);

  // >=10% lower median ms (and not worse by >1 step or worse way) -> new wins
  const faster = judgeDuel(side(), side({ ms: [180, 180] }));
  assert.equal(faster.winner, "new");
  assert.equal(faster.oldMs, 200);
  assert.equal(faster.newMs, 180);

  const fasterPlusOneStep = judgeDuel(side(), side({ ms: [150, 150], steps: 3 }));
  assert.equal(fasterPlusOneStep.winner, "new");

  // <10% faster with same steps and way -> old wins
  assert.equal(judgeDuel(side(), side({ ms: [190, 190] })).winner, "old");

  // fewer steps (and not >10% slower or worse way) -> new wins
  assert.equal(judgeDuel(side({ steps: 3 }), side({ steps: 2 })).winner, "new");

  // more robust way (and not >10% slower or >1 step more) -> new wins
  assert.equal(judgeDuel(side({ way: "click" }), side({ way: "tool" })).winner, "new");
  assert.equal(judgeDuel(side({ way: "click" }), side({ way: "read" })).winner, "new");
  assert.equal(judgeDuel(side({ way: "read" }), side({ way: "tool" })).winner, "new");

  // fewer steps, BUT >10% slower -> old wins
  assert.equal(judgeDuel(side({ ms: [100, 100], steps: 2 }), side({ ms: [120, 120], steps: 1 })).winner, "old");

  // >=10% faster, BUT >1 more step -> old wins
  assert.equal(judgeDuel(side({ ms: [200, 200], steps: 2 }), side({ ms: [100, 100], steps: 4 })).winner, "old");

  // faster & fewer steps, BUT less robust way -> old wins
  assert.equal(judgeDuel(side({ ms: [200, 200], steps: 2, way: "tool" }), side({ ms: [100, 100], steps: 1, way: "click" })).winner, "old");

  // candidate passes all while old failed a duel run -> new wins
  assert.equal(judgeDuel(side({ passes: 1, ms: [100, 100], steps: 1, way: "tool" }), side({ passes: 2, ms: [250, 250], steps: 3, way: "click" })).winner, "new");
});
