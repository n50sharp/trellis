// v1.1.0 R1 (install blocker): the YAML parser, the text scanner and liftMetadata moved from @trellis/skills into
// @trellis/aux-sdk so @trellis/tools can import them by package name (tools cannot import skills: skills depends on tools).
// skills/src/yaml.ts, scan.ts and spec.ts only re-export them: one source. This test checks the re-exports are the very
// same functions as the aux-sdk ones, and that the fingerprint helpers memory and skills now import come from the index.
// (A relative path into another package is fine in a test: the install check skips *.test.ts.)

import assert from "node:assert/strict";
import { test } from "node:test";

import * as sdk from "./index.ts";
import * as fp from "./fingerprint.ts";
import * as skillsYaml from "../../skills/src/yaml.ts";
import * as skillsScan from "../../skills/src/scan.ts";
import * as skillsSpec from "../../skills/src/spec.ts";
import * as skillsIndex from "../../skills/src/index.ts";

test("R1: skills yaml re-exports are the aux-sdk functions", () => {
  assert.equal(skillsYaml.parseYaml, sdk.parseYaml);
  assert.equal(skillsYaml.splitFrontmatter, sdk.splitFrontmatter);
  assert.equal(skillsYaml.YamlError, sdk.YamlError);
  assert.equal(skillsIndex.parseYaml, sdk.parseYaml);
  assert.equal(skillsIndex.splitFrontmatter, sdk.splitFrontmatter);
  assert.equal(skillsIndex.YamlError, sdk.YamlError);
});

test("R1: skills scan re-exports are the aux-sdk functions", () => {
  assert.equal(skillsScan.scanText, sdk.scanText);
  assert.equal(skillsScan.SCAN_RULES, sdk.SCAN_RULES);
  assert.equal(skillsScan.INSTALL_POLICY, sdk.INSTALL_POLICY);
  assert.equal(skillsScan.scanPackage, sdk.scanPackage);
  assert.equal(skillsScan.shouldAllowInstall, sdk.shouldAllowInstall);
  assert.equal(skillsScan.formatScanReport, sdk.formatScanReport);
  assert.equal(skillsIndex.scanText, sdk.scanText);
  assert.equal(skillsIndex.scanPackage, sdk.scanPackage);
});

test("R1: skills spec re-exports liftMetadata and KHEIRA_KEYS from aux-sdk", () => {
  assert.equal(skillsSpec.liftMetadata, sdk.liftMetadata);
  assert.equal(skillsSpec.KHEIRA_KEYS, sdk.KHEIRA_KEYS);
  assert.equal(skillsIndex.liftMetadata, sdk.liftMetadata);
  // behaviour unchanged: metadata wins over a top-level key of the same name; nothing moves -> the same object back
  const fm = { name: "x", version: "1", metadata: { version: "2" } };
  assert.deepEqual(sdk.liftMetadata(fm), { name: "x", version: "2", metadata: { version: "2" } });
  const plain = { name: "x" };
  assert.equal(sdk.liftMetadata(plain), plain);
});

test("R1: fingerprint helpers come from the aux-sdk index", () => {
  assert.equal(sdk.failureFingerprint, fp.failureFingerprint);
  assert.equal(sdk.skillHash, fp.skillHash);
  assert.equal(sdk.normaliseErrorText, fp.normaliseErrorText);
  assert.equal(sdk.pageSig, fp.pageSig);
  assert.equal(sdk.inputsHash, fp.inputsHash);
  assert.equal(sdk.hash12, fp.hash12);
});

test("R1: memory's redact re-export is the aux-sdk redaction pass", async () => {
  const red = await import("./redact.ts");
  const mem = await import("../../memory/src/redact.ts");
  assert.equal(sdk.redactForFleet, red.redactForFleet);
  assert.equal(sdk.REDACTED, red.REDACTED);
  assert.equal(mem.redactForFleet, red.redactForFleet);
  assert.equal(mem.REDACTED, red.REDACTED);
});
