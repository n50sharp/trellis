// Tests for the one failure fingerprint and the skill run hashes (card t_6470d3e5, v1.1.0 C12 / V6).
// docs/78-v110-design.md 5.1 (skill_hash, page_sig, inputs_hash) and 5.4 point 1 (fp). Imported from src/index.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";

import { failureFingerprint, FP_TEXT_MAX, hash12, inputsHash, normaliseErrorText, pageSig, skillHash } from "./fingerprint.ts";

test("C12 hash12 is the Hermes memory_fingerprint: 12 hex of sha256 over the trimmed text", () => {
  assert.equal(hash12("hello"), "2cf24dba5fb0");
  assert.equal(hash12("  hello \n"), "2cf24dba5fb0");
});

test("C12 30 identical failures share one fp; a changed number, id, time, url or quoted value keeps it", () => {
  const fps = new Set<string>();
  for (let i = 0; i < 30; i++) {
    fps.add(
      failureFingerprint({
        skill: "weather.app:cloud-layer",
        error_code: "target_missing",
        step_index: 3,
        error_text: `Step 3 "Cloud layer ${i}" not found after ${1000 + i * 7} ms at 2026-12-0${(i % 9) + 1}T10:${10 + i}:00Z (req 8f3a2b${i}c9, https://weather.example/x?id=${i})`,
      }),
    );
  }
  assert.equal(fps.size, 1, "one fingerprint for 30 runs that differ only in values");
  const [fp] = [...fps];
  assert.match(fp!, /^[0-9a-f]{12}$/);
  // what makes a failure different does change it
  const base = {
    skill: "weather.app:cloud-layer",
    error_code: "target_missing",
    step_index: 3,
    error_text: "STEP 7 'Clouds' not found after 5 ms at 2025-01-01T00:00:00Z (req abcdef12, http://x.example)",
  };
  // "#, #" joins into one "#": a run of values is one placeholder
  assert.equal(normaliseErrorText(base.error_text), "step # not found after # ms at # (req #)");
  assert.equal(failureFingerprint(base), fp);
  assert.notEqual(failureFingerprint({ ...base, step_index: 4 }), fp);
  assert.notEqual(failureFingerprint({ ...base, error_code: "timeout" }), fp);
  assert.notEqual(failureFingerprint({ ...base, skill: "other" }), fp);
  assert.notEqual(failureFingerprint({ ...base, error_text: "Step 3 page did not load" }), fp);
});

test("C12 normaliseErrorText: lowercase, values to #, masked with the K2 module, at most 200 characters", () => {
  assert.equal(normaliseErrorText('Button "Save" missing at 10:42:01 on step 12'), "button # missing at # on step #");
  assert.equal(normaliseErrorText("Open https://a.example/b?c=1 failed: id 3f2a9c1e-0000-4000-8000-123456789abc"), "open # failed: id #");
  const secret = "sk-ant-api03-" + "A".repeat(40);
  const out = normaliseErrorText(`auth failed with key ${secret}`);
  assert.ok(!out.includes("aaaa") && !out.toLowerCase().includes("sk-ant"), out);
  assert.ok(normaliseErrorText("word ".repeat(100)).length <= FP_TEXT_MAX);
  assert.equal(normaliseErrorText(""), "");
});

const FENCE = "```json trellis-learned";

function learnedFile(data: Record<string, unknown>, testLine?: string): string {
  return [
    "---",
    "name: cloud-layer",
    "---",
    "# Cloud layer",
    "",
    ...(testLine ? [testLine, ""] : []),
    "## Steps",
    "",
    "1. Click the button Cloud layer",
    "",
    "## Machine steps",
    "",
    FENCE,
    JSON.stringify(data),
    "```",
    "",
  ].join("\n");
}

test("C12 skillHash: a new test result keeps the hash; a step edit changes it", () => {
  const data = { name: "cloud-layer", steps: [{ act: "click", role: "button", name: "Cloud layer" }] };
  const before = learnedFile(data);
  // skillfile.ts testPatches: the JSON gets `test`, a Test run line is added before ## Steps
  const tested = learnedFile({ ...data, test: { status: "done", reason: "", at: "2026-12-09T10:00:00Z" } }, "Test run: worked on 9 Dec. Agents may run it.");
  const retested = learnedFile({ ...data, test: { status: "failed", reason: "step 1", at: "2026-12-10T10:00:00Z" } }, "Test run: failed on 10 Dec (step 1). Ask the owner.");
  assert.notEqual(before, tested);
  assert.equal(skillHash(tested), skillHash(before));
  assert.equal(skillHash(retested), skillHash(before));
  assert.match(skillHash(before), /^[0-9a-f]{12}$/);
  const edited = learnedFile({ ...data, steps: [{ act: "click", role: "button", name: "Clouds" }] }).replace("Cloud layer\n\n## Machine", "Clouds\n\n## Machine");
  assert.notEqual(skillHash(edited), skillHash(before));
  // a text skill is hashed as it is
  assert.notEqual(skillHash("Test run: x\nbody", "text"), skillHash("body", "text"));
});

test("C12 pageSig and inputsHash do not depend on order; inputsHash never keeps the values readable", () => {
  assert.equal(pageSig([{ role: "button", name: "A" }, { role: "link", name: "B" }]), pageSig([{ role: "link", name: "B" }, { role: "button", name: "A" }]));
  assert.notEqual(pageSig([{ role: "button", name: "A" }]), pageSig([{ role: "button", name: "C" }]));
  const h = inputsHash({ city: "Paris", days: 3 });
  assert.equal(h, inputsHash({ days: 3, city: "Paris" }));
  assert.notEqual(h, inputsHash({ city: "Rome", days: 3 }));
  assert.ok(!h.includes("Paris"));
});
