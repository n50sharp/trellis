// T157: the mode decision table (spec 012 design decision 3).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ActInfo } from "../driver/actions.ts";
import { type Mode, modeDecision } from "./trust.ts";

const act = (o: Partial<ActInfo> = {}): ActInfo => ({ kind: "click", origin: "https://app.example.test", irreversible: false, irreversible_class: "none", state_changing: true, ...o });
const miss = { hit: false };
const hit = { hit: true, sop: "s1", entry: { kinds: ["click"], irreversible: ["submit_unknown_form"] } };

describe("modeDecision", () => {
  test("no mode: today's behaviour (allow)", () => {
    assert.equal(modeDecision({ mode: null, act: act(), sop: miss }).decision, "allow");
  });
  test("read-only kinds are allowed in every mode", () => {
    for (const mode of ["advisor", "operator", "supervisor"] as Mode[]) {
      for (const kind of ["scroll", "wait", "screenshot"] as const) {
        assert.equal(modeDecision({ mode, act: act({ kind, state_changing: false }), sop: miss }).decision, "allow", `${mode} ${kind}`);
      }
    }
  });
  test("advisor drafts every state-changing act", () => {
    assert.equal(modeDecision({ mode: "advisor", act: act(), sop: hit }).decision, "draft");
    assert.equal(modeDecision({ mode: "advisor", act: act({ irreversible: true, irreversible_class: "submit_unknown_form" }), sop: miss }).decision, "draft");
  });
  test("operator confirms reversible and irreversible acts", () => {
    assert.equal(modeDecision({ mode: "operator", act: act(), sop: hit }).decision, "confirm");
    assert.equal(modeDecision({ mode: "operator", act: act({ irreversible: true, irreversible_class: "delete" as never }), sop: miss }).decision, "confirm");
  });
  test("supervisor: SOP hit allows; irreversible class not listed confirms; miss is operator_fallback", () => {
    assert.equal(modeDecision({ mode: "supervisor", act: act(), sop: hit }).decision, "allow");
    const listed = act({ irreversible: true, irreversible_class: "submit_unknown_form" });
    assert.equal(modeDecision({ mode: "supervisor", act: listed, sop: hit }).decision, "allow");
    const unlisted = act({ irreversible: true, irreversible_class: "delete" as never });
    assert.equal(modeDecision({ mode: "supervisor", act: unlisted, sop: hit }).decision, "confirm");
    const m = modeDecision({ mode: "supervisor", act: act(), sop: miss });
    assert.deepEqual([m.decision, m.rule], ["confirm", "operator_fallback"]);
  });
});
