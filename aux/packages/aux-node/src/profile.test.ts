// T033 step 1: aux.toml [memory] / [lanes], context.toml, agent skills[] / [notes], and the bus.hello profile.
// Specification: docs/spec/05-design.md section 8; schema/v1/aux-api.json bus.hello result.profile,
// transport.aux_state.memory_config; docs/spec/01-prd.md E06-S07.

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";

import { CoreClient, CoreError } from "@trellis/aux-sdk";

import { startAuxApiServer } from "./api.ts";
import { DEFAULT_CONTEXT, loadAuxConfig, loadBusProfile, loadContextConfig } from "./config.ts";
import { connect, helloAgent, startFakeCore, tempDir, tempEndpoint, writeConfig } from "./testutil.ts";

const AGENT_TOML = `schema_version = 1
persona = "You are coder."
role = "coder"
model = "claude-sonnet-4-6"
fallback = ["gpt-4.1"]
toolsets = ["files"]

[caps]
turns = 10
`;

test("config defaults: no aux.toml, no context.toml, agent without skills/notes", (t) => {
  const dir = tempDir(t);
  const configDir = writeConfig(dir, { "agents/coder.toml": AGENT_TOML });
  assert.deepEqual(loadAuxConfig(configDir, { modelPresent: () => false }).memory, { embedder: "hash" });
  assert.deepEqual(loadContextConfig(configDir), DEFAULT_CONTEXT);
  const p = loadBusProfile(configDir, "coder");
  assert.ok(p);
  assert.deepEqual(p, {
    persona: "You are coder.",
    role: "coder",
    model: "claude-sonnet-4-6",
    fallback: ["gpt-4.1"],
    toolsets: ["files"],
    caps: { turns: 10 },
    skills: [],
    notes: { memory_chars: 6600, user_chars: 4125 },
    context: {
      budget_ratio: 0.7,
      budget_cap: 1_000_000_000,
      tail_floor: 20000,
      retrieval: { k: 5, max_tokens: 3000 },
      tool_result_blob_tokens: 8000,
    },
    lanes: {
      compaction: { model: "claude-sonnet-4-6", fallback: ["gpt-4.1"] },
      curation: { model: "claude-sonnet-4-6", fallback: ["gpt-4.1"] },
      search: { model: "claude-sonnet-4-6", fallback: ["gpt-4.1"] },
    },
  });
  assert.equal(loadBusProfile(configDir, "nobody"), null);
});

test("config overrides: embedder off, lanes, context keys, skills and notes budgets", (t) => {
  const dir = tempDir(t);
  // skills must be a top-level key, so it goes before [caps]; [notes] is its own table.
  const configDir = writeConfig(dir, {
    "agents/coder.toml": `skills = ["deploy", "review"]\n` + AGENT_TOML + `\n[notes]\nmemory_chars = 3000\n`,
    "aux.toml": `schema_version = 1
[memory]
embedder = "off"

[lanes.compaction]
model = "claude-haiku-4-5"
fallback = ["gpt-4.1-mini"]

[lanes.search]
fallback = []
`,
    "context.toml": `schema_version = 1
budget_ratio = 0.5
budget_cap = 90_000
[retrieval]
k = 3
[handover]
daily = "04:30"
`,
  });
  assert.deepEqual(loadAuxConfig(configDir).memory, { embedder: "off" });
  const ctx = loadContextConfig(configDir);
  assert.equal(ctx.budget_ratio, 0.5);
  assert.equal(ctx.budget_cap, 90000);
  assert.deepEqual(ctx.retrieval, { k: 3, max_tokens: 3000 });
  assert.equal(ctx.tail_floor, 20000);
  assert.deepEqual(ctx.handover, { daily: "04:30" });
  const p = loadBusProfile(configDir, "coder")!;
  assert.deepEqual(p.skills, ["deploy", "review"]);
  assert.deepEqual(p.notes, { memory_chars: 3000, user_chars: 4125 });
  assert.equal(p.context.budget_ratio, 0.5);
  assert.equal((p.context as Record<string, unknown>).handover, undefined);
  assert.deepEqual(p.lanes.compaction, { model: "claude-haiku-4-5", fallback: ["gpt-4.1-mini"] });
  assert.deepEqual(p.lanes.curation, { model: "claude-sonnet-4-6", fallback: ["gpt-4.1"] });
  assert.deepEqual(p.lanes.search, { model: "claude-sonnet-4-6", fallback: [] });
});

test("R182: an agent profile holding exactly the old notes defaults 2200/1375 is raised to 6600/4125", (t) => {
  const dir = tempDir(t);
  const configDir = writeConfig(dir, {
    "agents/old.toml": AGENT_TOML + `\n[notes]\nmemory_chars = 2200\nuser_chars = 1375\n`,
    "agents/own.toml": AGENT_TOML + `\n[notes]\nmemory_chars = 2201\nuser_chars = 2000\n`,
  });
  assert.deepEqual(loadBusProfile(configDir, "old")!.notes, { memory_chars: 6600, user_chars: 4125 });
  assert.deepEqual(loadBusProfile(configDir, "own")!.notes, { memory_chars: 2201, user_chars: 2000 });
});

test("config errors are E_BAD_REQUEST with the file and key", (t) => {
  const dir = tempDir(t);
  const configDir = writeConfig(dir, { "aux.toml": `[memory]\nembedder = "onnx"\n`, "context.toml": `[handover]\ndaily = "3am"\n` });
  assert.throws(() => loadAuxConfig(configDir), (e: unknown) => e instanceof CoreError && e.code === "E_BAD_REQUEST" && /memory\.embedder/.test(e.message));
  assert.throws(() => loadContextConfig(configDir), (e: unknown) => e instanceof CoreError && /handover\.daily/.test(e.message));
});

test("bus.hello result profile carries skills, notes, context and lanes; existing fields unchanged", async (t) => {
  const dir = tempDir(t);
  const configDir = writeConfig(dir, {
    "agents/coder.toml": `skills = ["deploy"]\n` + AGENT_TOML,
    "aux.toml": `[lanes.curation]\nmodel = "claude-haiku-4-5"\n`,
  });
  let hello: { profile: Record<string, unknown>; catalog: unknown[] } | null = null;
  const core = await startFakeCore(dir, { onAgent: helloAgent((_c, r) => (hello = r)) });
  const client = new CoreClient({ endpoint: core.endpoint });
  const srv = await startAuxApiServer({
    core: client,
    socketPath: tempEndpoint(dir, "aux"),
    configDir,
    stateDir: path.join(dir, "state"),
  });
  const cli = await connect(srv.socketPath);
  try {
    await cli.call("agent.start", { agent: "coder" });
    assert.ok(hello);
    const profile = (hello as { profile: Record<string, unknown> }).profile;
    assert.equal(profile.model, "claude-sonnet-4-6");
    assert.deepEqual(profile.fallback, ["gpt-4.1"]);
    assert.deepEqual(profile.toolsets, ["files"]);
    assert.deepEqual(profile.caps, { turns: 10 });
    assert.equal(profile.persona, "You are coder.");
    assert.deepEqual(profile.skills, ["deploy"]);
    assert.deepEqual(profile.notes, { memory_chars: 6600, user_chars: 4125 });
    assert.deepEqual((profile.context as { retrieval: unknown }).retrieval, { k: 5, max_tokens: 3000 });
    assert.deepEqual(profile.lanes, {
      compaction: { model: "claude-sonnet-4-6", fallback: ["gpt-4.1"] },
      curation: { model: "claude-haiku-4-5", fallback: [] },
      search: { model: "claude-sonnet-4-6", fallback: ["gpt-4.1"] },
    });
  } finally {
    cli.close();
    await srv.close();
    await client.close();
    await core.close();
  }
});
