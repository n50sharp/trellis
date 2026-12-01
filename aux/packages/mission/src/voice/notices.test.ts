// R77 (v0.11.2): verify THIRD_PARTY_NOTICES.md covers every licence in VOICE_FILES and the ported hermes-talk / hermes-jev code.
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
  assert.ok(notices.includes("v1.0") || notices.includes("v1_0"), "Kokoro-82M version v1.0 must appear");
  assert.ok(notices.includes("0.0.31"), "vad-web version 0.0.31 must appear");
  assert.ok(notices.includes("1.22.0"), "onnxruntime-web version 1.22.0 must appear");
});

test("THIRD_PARTY_NOTICES.md includes all voice pack components and required attributions", () => {
  const notices = readNotices();

  const components = [
    "sherpa-onnx",
    "SenseVoiceSmall",
    "SenseVoiceSmall by FunASR/FunAudioLLM",
    "Kokoro-82M",
    "Silero VAD",
    "vad-web",
    "onnxruntime-web",
  ];
  for (const item of components) {
    assert.ok(notices.includes(item), `THIRD_PARTY_NOTICES.md must include "${item}"`);
  }
});

test("THIRD_PARTY_NOTICES.md includes hermes-talk and hermes-jev MIT notices", () => {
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

  // hermes-jev privacy.py (MIT, ported in agent-runtime/src/fast_privacy.ts)
  assert.match(notices, /^##\s+hermes-jev\b/m, "hermes-jev heading must be present");
  assert.ok(notices.includes("privacy.py"), "hermes-jev privacy.py must be cited");
  assert.ok(notices.includes("fast_privacy.ts"), "agent-runtime/src/fast_privacy.ts must be cited");
  assert.ok(notices.includes("Steve Darlow"), "hermes-jev copyright holder must appear");
});
