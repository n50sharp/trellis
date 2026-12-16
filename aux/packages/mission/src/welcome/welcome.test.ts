import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createWelcome } from "./welcome.ts";
import { PROVIDER_PRESETS } from "./providers.ts";

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "welcome-"));
  const cfg = path.join(dir, "cfg");
  const state = path.join(dir, "state");
  fs.mkdirSync(path.join(cfg, "agents"), { recursive: true });
  fs.writeFileSync(path.join(cfg, "models.toml"), `[model."other.test"]\nprovider = "x"\napi = "openai-completions"\negress_profile = "x"\ncontext_window = 10\nmax_output = 5\n`);
  for (const a of ["overlord", "assistant"]) fs.writeFileSync(path.join(cfg, "agents", `${a}.toml`), `persona = "p"\nmodel = "other.test"\n`);
  const w = createWelcome({ configDir: cfg, stateDir: state, now: () => new Date("2026-11-25T00:00:00Z") });
  return { cfg, state, w };
}

test("providers data: one default, base_url everywhere, nous is deepseek", () => {
  assert.equal(PROVIDER_PRESETS.filter((p) => p.default).length, 1);
  for (const p of PROVIDER_PRESETS) assert.ok(p.base_url);
  assert.equal(PROVIDER_PRESETS[0].id, "nous");
  assert.equal(PROVIDER_PRESETS[0].models[0].id, "deepseek/deepseek-v4-flash-0731");
});

test("get pre-fills from existing config with done false", async () => {
  const { w } = setup();
  const g = await w.get();
  assert.equal(g.done, false);
  assert.equal(g.model, "other.test");
  assert.equal(g.provider, "x");
});

test("save then get; models.toml keeps sections, one section on second save; agents rewritten; no secret", async () => {
  const { w, cfg, state } = setup();
  const model = "deepseek/deepseek-v4-flash-0731";
  const s = await w.save({ name: "Ada", provider: "nous", model, by: "human:ada" });
  assert.equal(s.done, true);
  await w.save({ name: "Ada", provider: "nous", model, by: "human:ada" });
  const g = await w.get();
  assert.deepEqual([g.name, g.provider, g.model, g.done, g.base_url, g.api], ["Ada", "nous", model, true, "https://inference-api.nousresearch.com/v1", "openai-completions"]);
  const toml = fs.readFileSync(path.join(cfg, "models.toml"), "utf8");
  assert.ok(toml.includes('[model."other.test"]'));
  assert.equal(toml.split(`[model."${model}"]`).length - 1, 1);
  assert.match(toml, /egress_profile = "nous"/);
  for (const a of ["overlord", "assistant"]) assert.match(fs.readFileSync(path.join(cfg, "agents", `${a}.toml`), "utf8"), /model = "deepseek\/deepseek-v4-flash-0731"/);
  const saved = JSON.parse(fs.readFileSync(path.join(state, "welcome.json"), "utf8"));
  assert.equal(saved.by, "human:ada");
  assert.equal(saved.at, "2026-11-25T00:00:00.000Z");
  assert.doesNotMatch(JSON.stringify(g), /"(secret|api_key|key|token)"/);
});

test("free model id and unknown provider", async () => {
  const { w } = setup();
  assert.equal((await w.save({ name: "A", provider: "openrouter", model: "free/model-x" })).model, "free/model-x");
  await assert.rejects(w.save({ name: "A", provider: "nope", model: "m" }));
});

test("setup_complete: complete needs a saved welcome, survives a restart, reset clears it and keeps models", async () => {
  const { cfg, state, w } = setup();
  await assert.rejects(() => w.complete(), (e: { code?: string }) => e.code === "E_CONFLICT");
  await w.save({ name: "Ada", provider: "nous", model: "deepseek/deepseek-v4-flash-0731", by: "human:ada" });
  assert.equal((await w.get()).setup_complete, false);
  const done = await w.complete();
  assert.deepEqual([done.setup_complete, done.done, done.role], [true, true, "overlord"]);
  // a new store on the same dir reads the file
  const w2 = createWelcome({ configDir: cfg, stateDir: state });
  assert.equal(await w2.setupComplete(), true);
  const rec = JSON.parse(fs.readFileSync(path.join(state, "welcome.json"), "utf8"));
  assert.deepEqual([rec.setup_complete, rec.role, rec.completed_at, rec.name], [true, "overlord", "2026-11-25T00:00:00.000Z", "Ada"]);
  assert.deepEqual(fs.readdirSync(state), ["welcome.json"], "no tmp file left behind");
  // re-saving settings after completion keeps it complete
  await w2.save({ name: "Ada L", provider: "nous", model: "deepseek/deepseek-v4-flash-0731" });
  assert.equal(await w2.setupComplete(), true);
  const r = await w2.reset();
  assert.deepEqual([r.done, r.setup_complete], [false, false]);
  assert.equal(await createWelcome({ configDir: cfg, stateDir: state }).setupComplete(), false);
  assert.match(fs.readFileSync(path.join(cfg, "models.toml"), "utf8"), /deepseek-v4-flash-0731/);
});

test("an old welcome.json without the new fields still reads, as not complete", async () => {
  const { cfg, state } = setup();
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, "welcome.json"), JSON.stringify({ name: "Old", provider: "nous", model: "m", by: "x", at: "2026-01-01T00:00:00Z" }));
  const w = createWelcome({ configDir: cfg, stateDir: state });
  const g = await w.get();
  assert.deepEqual([g.done, g.name, g.setup_complete], [true, "Old", false]);
});

// Presets no longer hard-code windows; they come from the built-in model table.
test("A1b: provider presets take window and output from the model table (DeepSeek V4 Flash 1M, Claude output not 4096)", () => {
  const all = PROVIDER_PRESETS.flatMap((p) => p.models);
  const ds = all.find((m) => m.id === "deepseek/deepseek-v4-flash-0731")!;
  assert.equal(ds.context_window, 1_000_000);
  const claude = all.filter((m) => m.id.startsWith("claude-"));
  assert.ok(claude.length >= 2);
  for (const m of claude) assert.ok(m.max_output > 4096, `${m.id} max_output ${m.max_output}`);
  assert.equal(all.find((m) => m.id === "claude-haiku-4-5")!.context_window, 200_000);
  assert.ok(all.every((m) => m.context_window > 0 && m.max_output > 0));
  const src = fs.readFileSync(new URL("./providers.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /context_window: \d/, "no typed window left in the presets");
});

test("D7: reconcileLiveModels maps stale agent/welcome model names when live list loads, and skips builtin", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "welcome-d7-"));
  const cfg = path.join(dir, "cfg");
  const state = path.join(dir, "state");
  fs.mkdirSync(path.join(cfg, "agents"), { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(cfg, "models.toml"), `[model."Deepseek v4.1 flash"]\nprovider = "nous"\napi = "openai-completions"\negress_profile = "nous"\ncontext_window = 128000\nmax_output = 8192\n`);
  fs.writeFileSync(path.join(cfg, "agents", "overlord.toml"), `persona = "p"\nmodel = "Deepseek v4.1 flash"\n`);
  fs.writeFileSync(path.join(state, "welcome.json"), JSON.stringify({ name: "Ada", provider: "nous", model: "Deepseek v4.1 flash", by: "x", at: "2026-11-27T00:00:00Z" }));

  const w = createWelcome({ configDir: cfg, stateDir: state, agents: ["overlord"] });
  await w.reconcileLiveModels!("nous", {
    source: "builtin",
    models: [{ id: "deepseek/deepseek-v4-flash-0731", label: "DeepSeek V4 Flash" }],
  });
  assert.equal((await w.get()).model, "Deepseek v4.1 flash", "builtin list unavailable: nothing changes");

  await w.reconcileLiveModels!("nous", {
    source: "live",
    models: [{ id: "deepseek/deepseek-v4-flash-0731", label: "DeepSeek V4 Flash", context_window: 1_000_000 }],
  });
  assert.equal((await w.get()).model, "deepseek/deepseek-v4-flash-0731");
  assert.match(fs.readFileSync(path.join(cfg, "agents", "overlord.toml"), "utf8"), /deepseek\/deepseek-v4-flash-0731/);
});

test("K54 c4: saving claude preset writes [model.claude-*] with egress_profile claude and zero cost", async () => {
  const { w, cfg } = setup();
  const model = "claude-sonnet-5-5[1m]";
  const s = await w.save({ name: "Ada", provider: "claude", model, by: "human:ada" });
  assert.equal(s.provider, "claude");
  assert.equal(s.model, model);
  assert.equal(s.api, "anthropic-messages");
  const toml = fs.readFileSync(path.join(cfg, "models.toml"), "utf8");
  assert.ok(toml.includes(`[model."${model}"]`));
  assert.match(toml, /provider = "claude"/);
  assert.match(toml, /api = "anthropic-messages"/);
  assert.match(toml, /egress_profile = "claude"/);
  assert.match(toml, /context_window = 1000000/);
  assert.match(toml, /cost_input = 0\ncost_output = 0/);
  for (const a of ["overlord", "assistant"]) {
    assert.match(fs.readFileSync(path.join(cfg, "agents", `${a}.toml`), "utf8"), /model = "claude-sonnet-5-5\[1m\]"/);
  }
});
