// Verify THIRD_PARTY_NOTICES.md covers every licence in VOICE_FILES and the ported hermes-talk code.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { VOICE_FILES } from "./assets.ts";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");
const NOTICES_PATH = path.join(REPO_ROOT, "THIRD_PARTY_NOTICES.md");

function readNotices(): string {
  return fs.readFileSync(NOTICES_PATH, "utf8");
}

test("THIRD_PARTY_NOTICES.md covers every licence named in VOICE_FILES", () => {
  const notices = readNotices();

  // Extract licence tokens from VOICE_FILES (e.g. "Apache-2.0", "FunASR Model License v1.1", "ISC", "MIT")
  const expectedLicences = new Set<string>();
  for (const file of VOICE_FILES) {
    if (file.licence.includes("Apache-2.0")) expectedLicences.add("Apache-2.0");
    if (file.licence.includes("FunASR Model License v1.1")) expectedLicences.add("FunASR Model License v1.1");
    if (file.licence.includes("ISC")) expectedLicences.add("ISC");
    if (file.licence.includes("MIT")) expectedLicences.add("MIT");
  }

  for (const licence of expectedLicences) {
    assert.ok(notices.includes(licence), `THIRD_PARTY_NOTICES.md must include licence "${licence}"`);
  }

  // Exact versions from VOICE_FILES in assets.ts
  assert.ok(notices.includes("2.0.3"), "sherpa-onnx version 2.0.3 must appear");
  assert.ok(notices.includes("2024-07-17"), "SenseVoiceSmall version 2024-07-17 must appear");
  assert.equal(/kokoro/i.test(notices), false, "R90: Kokoro is no longer shipped, so it must not be in the notices");
  assert.ok(notices.includes("0.0.31"), "vad-web version 0.0.31 must appear");
  assert.ok(notices.includes("1.22.0"), "onnxruntime-web version 1.22.0 must appear");
});

test("THIRD_PARTY_NOTICES.md includes all voice pack components and required attributions", () => {
  const notices = readNotices();

  const components = [
    "sherpa-onnx",
    "SenseVoiceSmall",
    "SenseVoiceSmall by FunASR/FunAudioLLM",
    "Silero VAD",
    "vad-web",
    "onnxruntime-web",
  ];
  for (const item of components) {
    assert.ok(notices.includes(item), `THIRD_PARTY_NOTICES.md must include "${item}"`);
  }
});

test("THIRD_PARTY_NOTICES.md includes the hermes-talk MIT notice and no hermes-jev notice", () => {
  const notices = readNotices();

  // hermes-talk (MIT, full text; ported player, barge-in order, speech timing, endpointing idea)
  assert.match(notices, /^##\s+hermes-talk\b/m, "hermes-talk heading must be present");
  assert.ok(notices.includes("SmokeDev"), "hermes-talk copyright holder must appear");
  assert.ok(notices.includes("voice-player.mjs"), "hermes-talk ported player must be cited");
  assert.ok(notices.includes("barge-in"), "hermes-talk barge-in order must be cited");
  assert.ok(notices.includes("speech timing"), "hermes-talk speech timing must be cited");
  assert.ok(notices.includes("endpointing"), "hermes-talk endpointing idea must be cited");

  // Full MIT text check inside hermes-talk section
  const talkSection = notices.slice(notices.indexOf("## hermes-talk"));
  assert.ok(
    talkSection.includes("Permission is hereby granted, free of charge, to any person obtaining a copy"),
    "hermes-talk section must include the full MIT license text",
  );

  // JEV was removed in v1.3.2 with the code ported from it: its notice must go with it (a notice for code that is not shipped is wrong)
  assert.doesNotMatch(notices, /^##\s+hermes-jev\b/m, "no hermes-jev section: its ported code is deleted");
  assert.ok(!notices.includes("fast_privacy.ts"), "fast_privacy.ts is deleted, so the notices must not cite it");
  assert.ok(!notices.includes("Steve Darlow"), "the hermes-jev copyright holder appears only in the deleted notice");
});
