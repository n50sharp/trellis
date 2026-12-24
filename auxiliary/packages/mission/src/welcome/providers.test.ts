import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { PROVIDER_PRESETS } from "./providers.ts";

test("claude preset has no key, anthropic-messages api and no models of its own; other presets unchanged", () => {
  assert.deepEqual(
    PROVIDER_PRESETS.map((p) => p.id),
    ["nous", "anthropic", "openai", "google", "openrouter", "claude"],
  );

  const claude = PROVIDER_PRESETS.find((p) => p.id === "claude");
  assert.ok(claude, "claude preset must exist");
  assert.equal(claude.api, "anthropic-messages");
  assert.equal(claude.key_header, "");
  assert.equal(claude.key_scheme, "");
  assert.equal(claude.default, undefined);

  assert.deepEqual(claude.models, [], "its models come from Claude Code (cu17b)");

  // Existing presets stay intact.
  const anthropic = PROVIDER_PRESETS.find((p) => p.id === "anthropic")!;
  assert.equal(anthropic.key_header, "x-api-key");
  assert.deepEqual(anthropic.models, [], "no Claude name is written by hand (cu17b)");
});

// v1.4.0 cu17b (Cheng 21 Dec): the Claude names come from Claude Code, never from this file.
test("no Claude name is hand-written in providers.ts", () => {
  const src = fs.readFileSync(new URL("./providers.ts", import.meta.url), "utf8");
  assert.deepEqual(src.match(/claude-(?:opus|sonnet|haiku|fable|mythos)[\w.[\]-]*|Claude (?:Opus|Sonnet|Haiku|Fable|Mythos)[ \d.]*/gi) ?? [], []);
  assert.deepEqual(PROVIDER_PRESETS.flatMap((p) => p.models).filter((m) => /claude/i.test(m.id)), []);
  assert.deepEqual(PROVIDER_PRESETS.find((p) => p.id === "claude")!.models, []);
});
