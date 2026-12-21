import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createWelcome } from "./welcome.ts";
import { PROVIDER_PRESETS } from "./providers.ts";
import { lookupModelLimits } from "../../../agent-runtime/src/model_table.ts";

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
test("A1b: provider presets take window and output from the model table (DeepSeek V4 Flash 1M, GPT-5 output not 4096)", () => {
  const all = PROVIDER_PRESETS.flatMap((p) => p.models);
  const ds = all.find((m) => m.id === "deepseek/deepseek-v4-flash-0731")!;
  assert.equal(ds.context_window, 1_000_000);
  for (const m of all) {
    const limits = lookupModelLimits(m.id)!;
    assert.deepEqual([m.context_window, m.max_output], [limits.window, limits.max_output], m.id);
    assert.ok(m.max_output > 4096, `${m.id} max_output ${m.max_output}`);
  }
  assert.ok(all.every((m) => m.context_window > 0 && m.max_output > 0));
  const src = fs.readFileSync(new URL("./providers.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /context_window: \d/, "no typed window left in the presets");
});

test("cu17a: reconcileLiveModels never changes the selected model, whatever the list holds", async () => {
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
  assert.equal((await w.get()).model, "Deepseek v4.1 flash");
  assert.match(fs.readFileSync(path.join(cfg, "agents", "overlord.toml"), "utf8"), /model = "Deepseek v4\.1 flash"/);
  assert.match(fs.readFileSync(path.join(state, "welcome.json"), "utf8"), /Deepseek v4\.1 flash/);
});

test("K54 c4: saving a claude model writes [model.claude-*] with egress_profile claude and zero cost", async () => {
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

// V13J: reasoning effort per model.
const V13J_DS = "deepseek/deepseek-v4-flash-0731";
type V13JIn = Parameters<ReturnType<typeof createWelcome>["save"]>[0] & { reasoning_effort?: string };
const v13jSave = (w: ReturnType<typeof createWelcome>, provider: string, model: string, effort?: string) =>
  w.save({ name: "Ada", provider, model, ...(effort === undefined ? {} : { reasoning_effort: effort }) } as V13JIn);
const v13jToml = (cfg: string) => fs.readFileSync(path.join(cfg, "models.toml"), "utf8");
const v13jSection = (cfg: string, id: string) => {
  const t = v13jToml(cfg);
  const from = t.indexOf(`[model.${JSON.stringify(id)}]`);
  assert.ok(from >= 0, `section for ${id}`);
  const to = t.indexOf("\n[", from + 1);
  return t.slice(from, to < 0 ? undefined : to).trimEnd();
};
// cu16: Welcome writes "image" for every model
const V13J_PLAIN = 'capabilities = ["text", "tools", "image"]';
const V13J_REASON = 'capabilities = ["text", "tools", "reasoning", "image"]';
const v13jEfforts = (s: unknown) => (s as { reasoning_efforts?: Record<string, string> }).reasoning_efforts;

test("V13J presets mark which models can reason", () => {
  const flag = (p: string, id: string) => (PROVIDER_PRESETS.find((x) => x.id === p)!.models.find((m) => m.id === id) as { reasoning?: true }).reasoning;
  assert.equal(flag("nous", V13J_DS), true);
  assert.equal(flag("openai", "gpt-5"), true);
  assert.equal(flag("openai", "gpt-4.1"), undefined);
  assert.equal(flag("openrouter", "openai/gpt-4.1"), undefined);
});

for (const level of ["low", "medium", "high"]) {
  test(`V13J save ${level} on a reasoning preset writes reasoning_effort and the reasoning capability`, async () => {
    const { w, cfg } = setup();
    await v13jSave(w, "nous", V13J_DS, level);
    const s = v13jSection(cfg, V13J_DS);
    assert.ok(s.split("\n").includes(`reasoning_effort = "${level}"`), s);
    assert.ok(s.split("\n").includes(V13J_REASON), s);
  });
}

test("V13J Default on a preset is byte-identical to a plain save, also after high", async () => {
  const fresh = setup();
  await v13jSave(fresh.w, "nous", V13J_DS);
  const plain = v13jToml(fresh.cfg);
  assert.doesNotMatch(plain, /reasoning/);
  const { w, cfg } = setup();
  await v13jSave(w, "nous", V13J_DS, "high");
  assert.match(v13jToml(cfg), /reasoning_effort = "high"/);
  await v13jSave(w, "nous", V13J_DS, "");
  assert.equal(v13jToml(cfg), plain);
});

test("V13J save without reasoning_effort keeps what the model's section has", async () => {
  const { w, cfg } = setup();
  await v13jSave(w, "nous", V13J_DS, "medium");
  await v13jSave(w, "nous", V13J_DS);
  const s = v13jSection(cfg, V13J_DS);
  assert.match(s, /^reasoning_effort = "medium"$/m);
  assert.ok(s.includes(V13J_REASON), s);
});

test("V13J an invalid effort is refused and nothing is written", async () => {
  const { w, cfg, state } = setup();
  const before = v13jToml(cfg);
  const agent = fs.readFileSync(path.join(cfg, "agents", "overlord.toml"), "utf8");
  await assert.rejects(v13jSave(w, "nous", V13J_DS, "turbo"), { code: "E_BAD_REQUEST", message: "Reasoning effort must be Default, Low, Medium or High." });
  assert.equal(v13jToml(cfg), before);
  assert.equal(fs.readFileSync(path.join(cfg, "agents", "overlord.toml"), "utf8"), agent);
  assert.equal(fs.existsSync(path.join(state, "welcome.json")), false);
});

for (const cap of ["reasoning", "thinking"]) {
  test(`V13J a non-preset model hand-flagged ${cap} keeps the reasoning capability on re-save, with or without an effort`, async () => {
    const { w, cfg } = setup();
    fs.appendFileSync(path.join(cfg, "models.toml"), `\n[model."my/thinker"]\nprovider = "openrouter"\napi = "openai-completions"\negress_profile = "openrouter"\ncontext_window = 10\nmax_output = 5\ncapabilities = ["text", "tools", "${cap}"]\n`);
    await v13jSave(w, "openrouter", "my/thinker");
    let s = v13jSection(cfg, "my/thinker");
    assert.ok(s.includes(V13J_REASON), s);
    assert.doesNotMatch(s, /reasoning_effort/);
    await v13jSave(w, "openrouter", "my/thinker", "low");
    s = v13jSection(cfg, "my/thinker");
    assert.match(s, /^reasoning_effort = "low"$/m);
    assert.ok(s.includes(V13J_REASON), s);
    await v13jSave(w, "openrouter", "my/thinker", "");
    s = v13jSection(cfg, "my/thinker");
    assert.ok(s.includes(V13J_REASON), s);
    assert.doesNotMatch(s, /reasoning_effort/);
  });
}

test("V13J a model that cannot reason ignores a sent effort", async () => {
  const { w, cfg } = setup();
  const s = await v13jSave(w, "openai", "gpt-4.1", "high");
  const sec = v13jSection(cfg, "gpt-4.1");
  assert.doesNotMatch(sec, /reasoning/);
  assert.ok(sec.includes(V13J_PLAIN), sec);
  assert.equal("gpt-4.1" in (v13jEfforts(s) ?? { "gpt-4.1": "missing reasoning_efforts" }), false);
});

test("V13J other models' sections stay untouched when an effort is saved", async () => {
  const { w, cfg } = setup();
  fs.appendFileSync(path.join(cfg, "models.toml"), `\n[model."keep/me"]\nprovider = "x"\nreasoning_effort = "low"\ncapabilities = ["text", "reasoning"]\n`);
  const other = v13jSection(cfg, "other.test");
  const keep = v13jSection(cfg, "keep/me");
  await v13jSave(w, "nous", V13J_DS, "high");
  assert.match(v13jSection(cfg, V13J_DS), /^reasoning_effort = "high"$/m);
  assert.equal(v13jSection(cfg, "other.test"), other);
  assert.equal(v13jSection(cfg, "keep/me"), keep);
});

test("V13J get and save report reasoning_efforts for every model that can reason", async () => {
  const { w, cfg } = setup();
  fs.appendFileSync(path.join(cfg, "models.toml"), `\n[model."my/thinker"]\nprovider = "x"\nreasoning_effort = "low"\ncapabilities = ["text", "thinking"]\n\n[model."my/plain"]\nprovider = "x"\ncapabilities = ["text"]\n`);
  const expected: Record<string, string> = { "my/thinker": "low" };
  for (const p of PROVIDER_PRESETS) for (const m of p.models) if (!["gpt-4.1", "openai/gpt-4.1"].includes(m.id)) expected[m.id] = "";
  // the prefilled model other.test is not in the catalogue, so it is listed while it is current (V131)
  assert.deepEqual(v13jEfforts(await w.get()), { ...expected, "other.test": "" });
  const saved = await v13jSave(w, "nous", V13J_DS, "high");
  assert.deepEqual(v13jEfforts(saved), { ...expected, [V13J_DS]: "high" });
  assert.deepEqual(v13jEfforts(await w.get()), { ...expected, [V13J_DS]: "high" });
});

// V131: the current model when it is not in the catalogue.
const V131_UNK = "deepseek/deepseek-v4.1-flash-1017:tee";
const v131Unknown = (s: unknown) => (s as { reasoning_unknown?: string }).reasoning_unknown;

test("V131 an unknown current model is reported as reasoning_unknown with an empty effort, and no effort is written", async () => {
  const { w, cfg } = setup();
  const before = v13jEfforts(await w.get());
  const saved = await v13jSave(w, "nous", V131_UNK, "high");
  for (const s of [saved, await w.get()]) {
    assert.equal(s.model, V131_UNK);
    assert.equal(v131Unknown(s), V131_UNK);
    const efforts = { ...v13jEfforts(s) };
    assert.equal(efforts[V131_UNK], "");
    delete efforts[V131_UNK];
    const rest = { ...before };
    delete rest["other.test"];
    delete efforts["other.test"];
    assert.deepEqual(efforts, rest);
  }
  assert.doesNotMatch(v13jToml(cfg), /reasoning_effort/);
});

test("V131 a catalogue non-reasoning current model has no reasoning_unknown and no entry", async () => {
  const { w } = setup();
  const saved = await v13jSave(w, "openai", "gpt-4.1");
  for (const s of [saved, await w.get()]) {
    assert.equal(v131Unknown(s), "");
    assert.equal("gpt-4.1" in v13jEfforts(s)!, false);
  }
});

test("V131 a catalogue reasoning current model has no reasoning_unknown", async () => {
  const { w } = setup();
  const saved = await v13jSave(w, "nous", V13J_DS);
  for (const s of [saved, await w.get()]) assert.equal(v131Unknown(s), "");
});

test("V131 a non-preset current model hand-flagged reasoning has no reasoning_unknown", async () => {
  const { w, cfg } = setup();
  fs.appendFileSync(path.join(cfg, "models.toml"), `\n[model."my/thinker"]\nprovider = "openrouter"\napi = "openai-completions"\negress_profile = "openrouter"\ncontext_window = 10\nmax_output = 5\ncapabilities = ["text", "tools", "reasoning"]\n`);
  const saved = await v13jSave(w, "openrouter", "my/thinker");
  for (const s of [saved, await w.get()]) assert.equal(v131Unknown(s), "");
});

// v1.3.2 mr1 (v132-design.md "mr1", docs/v1.3.2/mr0-model-reload.md Verdict symptom 3): Welcome shows the model the
// agent files hold (the one an agent says bus.hello with), its provider from models.toml; welcome.json is only a fallback.
test("mr1 after a hand edit of the agent files, get shows the files' model and its provider from models.toml", async () => {
  const { w, cfg } = setup();
  await w.save({ name: "Ada", provider: "nous", model: "deepseek/deepseek-v4-flash-0731", by: "human:ada" });
  for (const a of ["overlord", "assistant"]) fs.writeFileSync(path.join(cfg, "agents", `${a}.toml`), `persona = "p"\nmodel = "other.test"\n`);
  const g = await w.get();
  assert.deepEqual([g.name, g.done, g.provider, g.model], ["Ada", true, "x", "other.test"]);
  assert.equal(g.base_url, "", "provider x has no preset");
});

test("mr1 the overlord file comes first: a different model in a later agent file is not shown", async () => {
  const { w, cfg } = setup();
  await w.save({ name: "Ada", provider: "nous", model: "deepseek/deepseek-v4-flash-0731" });
  fs.writeFileSync(path.join(cfg, "agents", "assistant.toml"), `persona = "p"\nmodel = "other.test"\n`);
  assert.equal((await w.get()).model, "deepseek/deepseek-v4-flash-0731");
});

test("mr1 a file model with no models.toml section takes its provider from the preset that lists it", async () => {
  const { w, cfg } = setup();
  await w.save({ name: "Ada", provider: "nous", model: "deepseek/deepseek-v4-flash-0731" });
  fs.writeFileSync(path.join(cfg, "agents", "overlord.toml"), `persona = "p"\nmodel = "gpt-5"\n`);
  const g = await w.get();
  assert.deepEqual([g.provider, g.model], ["openai", "gpt-5"]);
});

test("mr1 with no agent file holding a model, get shows the saved model (fallback)", async () => {
  const { cfg, state } = setup();
  const w = createWelcome({ configDir: cfg, stateDir: state, agents: ["nobody"] });
  await w.save({ name: "Ada", provider: "openrouter", model: "free/model-x" });
  const g = await w.get();
  assert.deepEqual([g.provider, g.model], ["openrouter", "free/model-x"]);
});

// cu5: image + computer_use capability flags written on save, preserved safely, and reported as computer_use_models.
const CU5_CAPS = 'capabilities = ["text", "tools", "reasoning", "image", "computer_use"]';
const cu5Models = (s: unknown) => (s as { computer_use_models?: string[] }).computer_use_models;

for (const id of ["deepseek/deepseek-v4.1-flash-1214", "deepseek-flash"]) {
  test(`cu5: saving ${id} on openrouter writes image and computer_use capabilities`, async () => {
    const { w, cfg } = setup();
    const saved = await w.save({ name: "Ada", provider: "openrouter", model: id, by: "human:ada" });
    const sec = v13jSection(cfg, id);
    assert.ok(sec.split("\n").includes(CU5_CAPS), sec);
    assert.ok(cu5Models(saved)?.includes(id), `save() computer_use_models should include ${id}: ${JSON.stringify(cu5Models(saved))}`);
    assert.ok(cu5Models(await w.get())?.includes(id), `get() computer_use_models should include ${id}`);
  });
}

for (const [label, info] of [
  ["input", { input: ["text", "image"] }],
  ["input_modalities", { input_modalities: ["text", "image"] }],
] as const) {
  test(`cu5: live modelInfo reporting ${label}: [text, image] writes image and computer_use capabilities`, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "welcome-cu5-"));
    const cfg = path.join(dir, "cfg");
    const state = path.join(dir, "state");
    fs.mkdirSync(path.join(cfg, "agents"), { recursive: true });
    const id = "vendor/unknown-vision-model";
    const w = createWelcome({
      configDir: cfg,
      stateDir: state,
      now: () => new Date("2026-11-25T00:00:00Z"),
      modelInfo: (() => info) as unknown as Parameters<typeof createWelcome>[0]["modelInfo"],
    });
    const saved = await w.save({ name: "Ada", provider: "openrouter", model: id, by: "human:ada" });
    const sec = v13jSection(cfg, id);
    assert.ok(sec.split("\n").includes(CU5_CAPS), sec);
    assert.ok(cu5Models(saved)?.includes(id), `computer_use_models should include ${id}: ${JSON.stringify(cu5Models(saved))}`);
  });
}

test("cu16: saving a non-computer-use model writes the image flag (every model takes pictures) and no computer_use", async () => {
  for (const [provider, id] of [
    ["nous", "deepseek/deepseek-v4-flash-0731"],
    ["openrouter", "deepseek/deepseek-v4-pro"],
    ["openai", "gpt-4.1"],
    ["anthropic", "claude-sonnet-5-5[1m]"],
  ] as const) {
    const { w, cfg } = setup();
    const saved = await w.save({ name: "Ada", provider, model: id, by: "human:ada" });
    const sec = v13jSection(cfg, id);
    const capLine = sec.split("\n").find((l) => l.startsWith("capabilities = ")) ?? "";
    assert.match(capLine, /"image"/, `${provider}/${id}: ${sec}`);
    assert.doesNotMatch(capLine, /"computer_use"/, `${provider}/${id}: ${sec}`);
    assert.equal(cu5Models(saved)?.includes(id) ?? false, false, `${id} must not be in computer_use_models`);
  }
});

test("cu16: a section that already has image keeps it on re-save, and a section without it round-trips (parse back) either way", async () => {
  for (const hasImage of [true, false]) {
    const { w, cfg } = setup();
    const id = hasImage ? "custom/with-image" : "custom/without-image";
    fs.appendFileSync(
      path.join(cfg, "models.toml"),
      `\n[model.${JSON.stringify(id)}]\nprovider = "openrouter"\napi = "openai-completions"\negress_profile = "openrouter"\ncontext_window = 128000\nmax_output = 8192\ncapabilities = ["text", "tools"${hasImage ? ', "image"' : ""}]\n`,
    );
    await assert.doesNotReject(() => w.save({ name: "Ada", provider: "openrouter", model: id, by: "human:ada" }));
    const sec = v13jSection(cfg, id);
    const capLine = sec.split("\n").find((l) => l.startsWith("capabilities = ")) ?? "";
    const parsed = JSON.parse(capLine.slice("capabilities = ".length)) as string[];
    assert.ok(Array.isArray(parsed) && parsed.includes("text") && parsed.includes("tools"), sec);
    if (hasImage) assert.ok(parsed.includes("image"), sec);
    const g = await w.get();
    assert.equal(g.model, id);
  }
});

test("cu5: existing 1214 section without computer_use is not rewritten by saving another model or reconcileLiveModels", async () => {
  const { w, cfg } = setup();
  const id = "deepseek/deepseek-v4.1-flash-1214";
  fs.appendFileSync(
    path.join(cfg, "models.toml"),
    `\n[model.${JSON.stringify(id)}]\nprovider = "openrouter"\napi = "openai-completions"\negress_profile = "openrouter"\ncontext_window = 1000000\nmax_output = 64000\ncapabilities = ["text", "tools"]\n`,
  );
  const before = v13jSection(cfg, id);
  await w.save({ name: "Ada", provider: "openai", model: "gpt-4.1", by: "human:ada" });
  assert.equal(v13jSection(cfg, id), before);
  await w.reconcileLiveModels!("openrouter", {
    source: "live",
    models: [{ id, label: "DeepSeek V4.1 Flash 1214", context_window: 1_000_000, max_output: 64_000 }],
  });
  assert.equal(v13jSection(cfg, id), before);
});

test("cu5: non-1214 custom model hand-flagged with image keeps image on re-save without adding computer_use", async () => {
  const { w, cfg } = setup();
  const id = "custom/hand-vision";
  fs.appendFileSync(
    path.join(cfg, "models.toml"),
    `\n[model.${JSON.stringify(id)}]\nprovider = "openrouter"\napi = "openai-completions"\negress_profile = "openrouter"\ncontext_window = 128000\nmax_output = 8192\ncapabilities = ["text", "tools", "image"]\n`,
  );
  await w.save({ name: "Ada", provider: "openrouter", model: id, by: "human:ada" });
  const sec = v13jSection(cfg, id);
  const capLine = sec.split("\n").find((l) => l.startsWith("capabilities = ")) ?? "";
  assert.match(capLine, /"image"/, sec);
  assert.doesNotMatch(capLine, /"computer_use"/, sec);
  assert.equal(cu5Models(await w.get())?.includes(id) ?? false, false);
});

test("cu5: get() and save() report computer_use_models only for sections with computer_use", async () => {
  const { w, cfg } = setup();
  fs.appendFileSync(
    path.join(cfg, "models.toml"),
    `\n[model."hand/cu-model"]\nprovider = "openrouter"\napi = "openai-completions"\negress_profile = "openrouter"\ncontext_window = 128000\nmax_output = 8192\ncapabilities = ["text", "tools", "image", "computer_use"]\n\n[model."hand/plain-model"]\nprovider = "openrouter"\napi = "openai-completions"\negress_profile = "openrouter"\ncontext_window = 128000\nmax_output = 8192\ncapabilities = ["text", "tools", "image"]\n`,
  );
  const g = await w.get();
  assert.ok(Array.isArray(cu5Models(g)), "get() must include computer_use_models array");
  assert.ok(cu5Models(g)!.includes("hand/cu-model"));
  assert.equal(cu5Models(g)!.includes("hand/plain-model"), false);
  const s = await w.save({ name: "Ada", provider: "openai", model: "gpt-4.1", by: "human:ada" });
  assert.ok(Array.isArray(cu5Models(s)), "save() must include computer_use_models array");
  assert.ok(cu5Models(s)!.includes("hand/cu-model"));
  assert.equal(cu5Models(s)!.includes("hand/plain-model"), false);
  assert.equal(cu5Models(s)!.includes("gpt-4.1"), false);
});

test("cu5 (Cheng Q7): PROVIDER_PRESETS has no deepseek provider and nous preset stays unchanged", () => {
  assert.equal(PROVIDER_PRESETS.some((p) => p.id === "deepseek"), false);
  const nous = PROVIDER_PRESETS.find((p) => p.id === "nous");
  assert.ok(nous);
  assert.equal(nous.models[0].id, "deepseek/deepseek-v4-flash-0731");
});

// v1.4.0 cu17b: Claude models are in no preset; what is known of one comes from the live list and the model table.
test("saved model missing from the list is kept", async () => {
  // matchStaleModel would turn the first one into the listed claude-haiku-4-5-20251001
  for (const model of ["claude-haiku-4-5", "claude-opus-5-5[1m]", "claude-opus-5.5"]) {
    const { w, state } = setup();
    const saved = await w.save({ name: "Ada", provider: "claude", model, by: "human:ada" });
    assert.deepEqual([saved.provider, saved.model], ["claude", model]);
    await w.reconcileLiveModels!("claude", {
      source: "live",
      models: [{ id: "claude-opus-5-5", label: "Opus (claude-opus-5-5)" }, { id: "claude-haiku-4-5-20251001", label: "Haiku 4.5 (claude-haiku-4-5-20251001)" }],
    });
    const g = await w.get();
    assert.deepEqual([g.provider, g.model], ["claude", model], "nothing switches by itself");
    assert.equal((JSON.parse(fs.readFileSync(path.join(state, "welcome.json"), "utf8")) as { model: string }).model, model, "the saved record too");
    assert.equal((await w.save({ name: "Ada", provider: "claude", model })).model, model, "saving again keeps it");
  }
});

test("cu17b: a Claude model from the live list saves with the model table's limits and its reasoning effort", async () => {
  const { cfg, state } = setup();
  const model = "claude-opus-5-5";
  const w = createWelcome({
    configDir: cfg,
    stateDir: state,
    modelInfo: ((p: string, m: string) => (p === "claude" && m === model ? { reasoning: true } : undefined)) as Parameters<typeof createWelcome>[0]["modelInfo"],
  });
  const plain = await v13jSave(w, "claude", model);
  const limits = lookupModelLimits(model)!;
  let sec = v13jSection(cfg, model);
  assert.match(sec, new RegExp(`^context_window = ${limits.window}$`, "m"));
  assert.match(sec, new RegExp(`^max_output = ${limits.max_output}$`, "m"));
  assert.ok(sec.includes(V13J_PLAIN), `Default sends nothing: ${sec}`);
  assert.equal(v13jEfforts(plain)![model], "");
  assert.equal(v131Unknown(plain), "", "Claude Code said it takes an effort");
  const high = await v13jSave(w, "claude", model, "high");
  sec = v13jSection(cfg, model);
  assert.match(sec, /^reasoning_effort = "high"$/m);
  assert.ok(sec.includes(V13J_REASON), sec);
  assert.equal(v13jEfforts(high)![model], "high");
  assert.equal(v13jEfforts(await w.get())![model], "high");
});

test("cu17b: saving again keeps the price a paid model already has when no preset names it", async () => {
  const { w, cfg } = setup();
  const model = "claude-sonnet-4-6";
  fs.appendFileSync(path.join(cfg, "models.toml"), `\n[model."${model}"]\nprovider = "anthropic"\napi = "anthropic-messages"\negress_profile = "anthropic"\ncontext_window = 1000000\nmax_output = 64000\ncost_input = 3\ncost_output = 15\ncost_cache_read = 0.3\ncost_cache_write = 3.75\ncapabilities = ["text", "tools"]\n`);
  await w.save({ name: "Ada", provider: "anthropic", model, by: "human:ada" });
  const sec = v13jSection(cfg, model);
  assert.match(sec, /^cost_input = 3\ncost_output = 15\ncost_cache_read = 0\.3\ncost_cache_write = 3\.75$/m);
  await w.save({ name: "Ada", provider: "claude", model, by: "human:ada" });
  assert.match(v13jSection(cfg, model), /^cost_input = 0\ncost_output = 0$/m, "the subscription has no price per token");
});
