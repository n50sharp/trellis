// Card t_9ecd4077: pane toolset defaults and migration for the overlord's agent profiles.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ensureOverlordAgentProfiles, withToolset } from "./agent_profiles.ts";
import { loadAgentProfile, loadModelsCatalog } from "./config.ts";
import { paneTools, Registry } from "../../tools/src/index.ts";
import { DEFAULT_AGENT_TOOLSETS } from "./skills_home.ts";

const dirWith = (files: Record<string, string>): string => {
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), "t9ecd-"));
  fs.mkdirSync(path.join(cfg, "agents"));
  for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(cfg, "agents", `${n}.toml`), t);
  return cfg;
};
const read = (cfg: string, n: string) => fs.readFileSync(path.join(cfg, "agents", `${n}.toml`), "utf8");

test("withToolset appends once and keeps other settings", () => {
  assert.equal(withToolset('model = "m"\ntoolsets = ["memory","history"]\nrole = "x"\n', "pane"), 'model = "m"\ntoolsets = ["memory", "history", "pane"]\nrole = "x"\n');
  const once = withToolset('toolsets = []\n', "pane");
  assert.equal(once, 'toolsets = ["pane"]\n');
  assert.equal(withToolset(once, "pane"), once);
  assert.equal(withToolset('role = "x"\n[caps]\nturns = 3\n', "pane"), 'role = "x"\ntoolsets = ["pane"]\n[caps]\nturns = 3\n');
});

test("migration: an existing overlord.toml gains pane and keeps everything else; assist and worker are created", () => {
  const cfg = dirWith({ overlord: 'persona = "p"\nrole = "overlord"\nmodel = "m1"\ntoolsets = ["memory", "history"]\n[caps]\nturns = 9\n' });
  const r = ensureOverlordAgentProfiles(cfg);
  assert.deepEqual(r.changed.sort(), ["overlord", "overlord-assist", "overlord-plan", "worker"]);
  const o = loadAgentProfile(cfg, "overlord")!;
  assert.deepEqual(o.toolsets.sort(), ["history", "memory", "pane"]);
  assert.equal(o.model, "m1");
  assert.match(read(cfg, "overlord"), /\[caps\]\nturns = 9/);
  for (const n of ["overlord-assist", "worker"]) {
    const p = loadAgentProfile(cfg, n)!;
    assert.ok(p.toolsets.includes("pane"), n);
    assert.equal(p.model, "m1");
  }
  assert.deepEqual(ensureOverlordAgentProfiles(cfg).changed, [], "second start changes nothing");
});

test("migration: an old no-tools assist profile gets pane; no model means no worker yet", () => {
  const cfg = dirWith({ "overlord-assist": 'persona = "a"\nrole = "assistant"\ntoolsets = []\n' });
  ensureOverlordAgentProfiles(cfg);
  assert.ok(loadAgentProfile(cfg, "overlord-assist")!.toolsets.includes("pane"));
  assert.equal(fs.existsSync(path.join(cfg, "agents", "worker.toml")), false);
});

test("the assist and overlord profiles resolve the pane tools in the registry", () => {
  const cfg = dirWith({ overlord: 'persona = "p"\nrole = "overlord"\nmodel = "m1"\ntoolsets = ["memory", "history"]\n' });
  ensureOverlordAgentProfiles(cfg);
  const reg = new Registry();
  for (const t of paneTools(() => undefined)) reg.register(t);
  for (const n of ["overlord", "overlord-assist", "worker"]) {
    const names = reg.forAgent(loadAgentProfile(cfg, n)!.toolsets).map((t) => t.name);
    for (const t of ["pane_list", "pane_snapshot", "pane_act", "pane_open"]) assert.ok(names.includes(t), `${n} lacks ${t}`);
  }
});

// Card t_f786764d (A1b): old presets are upgraded on start, with a note in the audit.
test("A1b: old window / output presets in models.toml and the 0.45 / 120000 context preset are upgraded, with an audit note", () => {
  const cfg = dirWith({ overlord: 'model = "deepseek/deepseek-v4-flash-0731"\ntoolsets = ["pane"]\n[context]\nbudget_ratio = 0.45\nbudget_cap = 120000\ntail_floor = 5000\n' });
  fs.writeFileSync(
    path.join(cfg, "models.toml"),
    `[model."deepseek/deepseek-v4-flash-0731"]\nprovider = "nous"\ncontext_window = 128000\nmax_output = 8192\n\n` +
      `[model."claude-sonnet-4-6"]\nprovider = "anthropic"\ncontext_window = 200000\nmax_output = 4096\n\n` +
      `[model."claude-haiku-4-5"]\nprovider = "anthropic"\ncontext_window = 200000 # keep\nmax_output = 4096\n\n` +
      `[model."mine"]\nprovider = "x"\ncontext_window = 128000\nmax_output = 4096\n`,
  );
  const r = ensureOverlordAgentProfiles(cfg);
  assert.ok(r.changed.includes("models"));
  const models = loadModelsCatalog(cfg);
  const by = (id: string) => models.find((m) => m.id === id)!;
  assert.equal(by("deepseek/deepseek-v4-flash-0731").context_window, 1_000_000);
  assert.equal(by("claude-sonnet-4-6").context_window, 1_000_000);
  assert.ok(by("claude-sonnet-4-6").max_output > 4096);
  assert.equal(by("claude-haiku-4-5").context_window, 200_000, "the table agrees: not an old preset");
  assert.equal(by("mine").context_window, 128_000, "unknown model: the owner's value stays");
  assert.match(fs.readFileSync(path.join(cfg, "models.toml"), "utf8"), /context_window = 1000000/);
  assert.ok(fs.readdirSync(cfg).some((f) => f.startsWith("models.toml.bak-")), "backup of the old file");
  const ov = read(cfg, "overlord");
  assert.doesNotMatch(ov, /budget_ratio|budget_cap/);
  assert.match(ov, /tail_floor = 5000/, "other owner settings stay");
  assert.ok(r.notes.some((n) => /deepseek.*context_window 128000/.test(n)));
  const audit = fs.readFileSync(path.join(cfg, "audit", "config-upgrades.jsonl"), "utf8");
  assert.match(audit, /model_table_upgrade/);
  assert.deepEqual(ensureOverlordAgentProfiles(cfg).notes, [], "second start: nothing left to upgrade");
});

test("A1b: a models.toml entry without a window takes the table value, never zero", () => {
  const cfg = dirWith({});
  fs.writeFileSync(path.join(cfg, "models.toml"), `[model."deepseek/deepseek-v4-flash-0731"]\nprovider = "nous"\n[model."zzz"]\nprovider = "x"\n`);
  const m = loadModelsCatalog(cfg);
  assert.equal(m[0]!.context_window, 1_000_000);
  assert.equal(m[1]!.context_window, 128_000);
  assert.ok(m[1]!.max_output > 0);
});

test("B1: new assist and worker profiles are written with the v0.10.2 default toolsets (skills, notes, todo, clarify, files, web, terminal ...)", () => {
  const cfg = dirWith({ overlord: 'persona = "p"\nrole = "overlord"\nmodel = "m1"\ntoolsets = ["memory", "history"]\n' });
  ensureOverlordAgentProfiles(cfg);
  const w = loadAgentProfile(cfg, "worker");
  if (w) for (const t of DEFAULT_AGENT_TOOLSETS) assert.ok(w.toolsets.includes(t), `worker has ${t}`);
  assert.ok(loadAgentProfile(cfg, "overlord-assist"), "assist profile written");
});

test("D12: the assist profile has only the chat's tools (pane, memory, history, skills, notes), never files or terminal", () => {
  const cfg = dirWith({ overlord: 'persona = "p"\nrole = "overlord"\nmodel = "m1"\ntoolsets = ["memory"]\n' });
  ensureOverlordAgentProfiles(cfg);
  const p = loadAgentProfile(cfg, "overlord-assist")!;
  assert.deepEqual([...p.toolsets].sort(), ["fleet", "history", "memory", "notes", "pane", "skills", "vision"]);
  assert.match(read(cfg, "overlord-assist"), /toolsets_locked = true/);
});

test("D12: an assist profile an older start filled with every default loses files and terminal", () => {
  const cfg = dirWith({ "overlord-assist": `persona = "a"\nrole = "assistant"\ntoolsets = [${DEFAULT_AGENT_TOOLSETS.map((t) => JSON.stringify(t)).join(", ")}]\n` });
  const r = ensureOverlordAgentProfiles(cfg);
  assert.ok(r.changed.includes("overlord-assist"));
  const p = loadAgentProfile(cfg, "overlord-assist")!;
  assert.ok(!p.toolsets.includes("files") && !p.toolsets.includes("terminal"));
  assert.ok(p.toolsets.includes("pane"));
  assert.deepEqual(ensureOverlordAgentProfiles(cfg).changed, [], "second start changes nothing");
});

test("D7: 131072 is raised to 1M, pinned = true is kept, and caps.input_tokens scales up too", () => {
  const cfg = dirWith({
    overlord: 'model = "deepseek/deepseek-v4-flash-0731"\ntoolsets = ["pane"]\n[caps]\nturns = 25\ninput_tokens = 2000000\n',
  });
  fs.writeFileSync(
    path.join(cfg, "models.toml"),
    `[model."deepseek/deepseek-v4-flash-0731"]\nprovider = "nous"\ncontext_window = 131072\nmax_output = 8192\n\n` +
      `[model."claude-sonnet-4-6"]\nprovider = "anthropic"\ncontext_window = 131072\nmax_output = 8192\npinned = true\n`,
  );
  const r = ensureOverlordAgentProfiles(cfg);
  const models = loadModelsCatalog(cfg);
  const ds = models.find((m) => m.id === "deepseek/deepseek-v4-flash-0731")!;
  const claude = models.find((m) => m.id === "claude-sonnet-4-6")!;
  assert.equal(ds.context_window, 1_000_000, "131072 raised to table value 1M");
  assert.equal(ds.max_output, 64_000);
  assert.equal(claude.context_window, 131_072, "pinned = true kept");
  assert.equal(claude.max_output, 8_192, "pinned = true kept");
  assert.equal(loadAgentProfile(cfg, "overlord")!.caps.input_tokens, 17_500_000, "caps.input_tokens raised to 0.7 x 1M x 25");
  assert.ok(r.notes.some((n) => /131072/.test(n)));
  assert.ok(r.notes.some((n) => /caps\.input_tokens/.test(n)));
  assert.deepEqual(ensureOverlordAgentProfiles(cfg).notes, [], "idempotent on second start");
});

test("D7: stale model name maps to listed id and is audited; nothing changes when list is unavailable", () => {
  const cfg = dirWith({
    overlord: 'model = "Deepseek v4.1 flash"\ntoolsets = ["pane"]\n',
  });
  fs.writeFileSync(
    path.join(cfg, "models.toml"),
    `[model."Deepseek v4.1 flash"]\nprovider = "nous"\napi = "openai-completions"\negress_profile = "nous"\ncontext_window = 128000\nmax_output = 8192\n`,
  );
  // 1. No live list -> nothing changes for stale name
  ensureOverlordAgentProfiles(cfg);
  assert.equal(loadAgentProfile(cfg, "overlord")!.model, "Deepseek v4.1 flash");

  // 2. Live list available -> stale name mapped and audited
  const r = ensureOverlordAgentProfiles(cfg, {
    liveModels: {
      nous: [
        { id: "deepseek/deepseek-v4-flash-0731", label: "DeepSeek V4 Flash", context_window: 1_000_000 },
        { id: "nousresearch/hermes-4-70b", label: "Hermes 4 70B", context_window: 131_072 },
      ],
    },
  });
  assert.equal(loadAgentProfile(cfg, "overlord")!.model, "deepseek/deepseek-v4-flash-0731");
  assert.ok(r.notes.some((n) => /stale model.*Deepseek v4\.1 flash.*deepseek\/deepseek-v4-flash-0731/.test(n)));
  const audit = fs.readFileSync(path.join(cfg, "audit", "config-upgrades.jsonl"), "utf8");
  assert.match(audit, /model_name_mapped/);
});

test("D13+D27: the assist profile resolves to chat tools only: pane, memory, history, skills, notes; never files, terminal, code_exec, delegate, or restart", () => {
  const cfg = dirWith({ overlord: 'persona = "p"\nmodel = "m1"\ntoolsets = ["files", "terminal", "pane"]\n' });
  ensureOverlordAgentProfiles(cfg);
  const p = loadAgentProfile(cfg, "overlord-assist")!;
  for (const t of ["pane", "memory", "history", "skills", "notes"]) assert.ok(p.toolsets.includes(t), `has ${t}`);
  for (const t of ["files", "terminal", "web", "code_exec", "delegate", "restart"]) assert.ok(!p.toolsets.includes(t), `no ${t}`);
  // an install that already has files, terminal, code_exec, delegate, restart on it loses them and stays locked
  const old = dirWith({ overlord: 'persona = "p"\nmodel = "m1"\n', "overlord-assist": 'persona = "a"\nrole = "assistant"\ntoolsets = ["files", "terminal", "code_exec", "delegate", "restart", "pane", "memory"]\n' });
  ensureOverlordAgentProfiles(old);
  const q = loadAgentProfile(old, "overlord-assist")!;
  for (const t of ["files", "terminal", "code_exec", "delegate", "restart"]) assert.ok(!q.toolsets.includes(t), `no ${t}`);
  assert.ok(q.toolsets.includes("vision"), "upgraded assist profile gets vision");
});

test("D16: an existing locked assist profile without vision gets vision back on upgrade", () => {
  const cfg = dirWith({
    overlord: 'persona = "p"\nmodel = "m1"\n',
    "overlord-assist": 'persona = "a"\nrole = "assistant"\ntoolsets = ["memory", "history", "pane", "skills", "notes"]\ntoolsets_locked = true\n',
  });
  const r = ensureOverlordAgentProfiles(cfg);
  assert.ok(r.changed.includes("overlord-assist"));
  const p = loadAgentProfile(cfg, "overlord-assist")!;
  assert.ok(p.toolsets.includes("vision"));
  assert.ok(!p.toolsets.includes("files") && !p.toolsets.includes("terminal"));
  assert.deepEqual(ensureOverlordAgentProfiles(cfg).changed, [], "idempotent on second start");
});

test("D32: an old overlord-assist without a toolsets line gets the chat toolsets, and the planner profile is created with no terminal tools", () => {
  const cfg = dirWith({ overlord: 'model = "m1"\ntoolsets = ["memory"]\n', "overlord-assist": 'persona = "a"\nrole = "assistant"\n', "overlord-plan": 'toolsets = ["memory", "terminal", "code_exec"]\n' });
  try {
    ensureOverlordAgentProfiles(cfg);
    for (const n of ["overlord-assist", "overlord-plan"]) {
      const text = read(cfg, n);
      assert.match(text, /toolsets = \[/, n);
      for (const t of ["terminal", "code_exec", "files"]) assert.doesNotMatch(text, new RegExp(`"${t}"`), `${n} has ${t}`);
    }
  } finally {
    fs.rmSync(cfg, { recursive: true, force: true });
  }
  const fresh = dirWith({ overlord: 'model = "m1"\ntoolsets = ["memory"]\n' });
  try {
    ensureOverlordAgentProfiles(fresh);
    assert.deepEqual(JSON.parse(/toolsets = (\[[^\]]*\])/.exec(read(fresh, "overlord-plan"))![1]!), ["memory", "history"]);
    assert.match(read(fresh, "overlord-plan"), /toolsets_locked = true/);
  } finally {
    fs.rmSync(fresh, { recursive: true, force: true });
  }
});

test("D32 rework: the planner profile follows the overlord's model on every start", () => {
  const cfg = dirWith({ overlord: 'model = "m1"\ntoolsets = ["memory"]\n' });
  try {
    ensureOverlordAgentProfiles(cfg);
    assert.match(read(cfg, "overlord-plan"), /^model = "m1"$/m);
    fs.writeFileSync(path.join(cfg, "agents", "overlord.toml"), 'model = "m2"\ntoolsets = ["memory"]\n');
    ensureOverlordAgentProfiles(cfg);
    assert.match(read(cfg, "overlord-plan"), /^model = "m2"$/m);
    assert.doesNotMatch(read(cfg, "overlord-plan"), /m1/);
  } finally {
    fs.rmSync(cfg, { recursive: true, force: true });
  }
});

test("D70: pane is stripped from an existing overlord-plan.toml", () => {
  const cfg = dirWith({
    overlord: 'model = "m1"\ntoolsets = ["memory", "pane"]\n',
    "overlord-plan": 'model = "m1"\ntoolsets = ["memory", "history", "pane", "terminal"]\n',
  });
  try {
    ensureOverlordAgentProfiles(cfg);
    const p = loadAgentProfile(cfg, "overlord-plan")!;
    assert.ok(!p.toolsets.includes("pane"), "pane must be stripped from overlord-plan");
    assert.ok(!p.toolsets.includes("terminal"), "terminal must be stripped from overlord-plan");
    assert.deepEqual(p.toolsets, ["memory", "history"]);
  } finally {
    fs.rmSync(cfg, { recursive: true, force: true });
  }
});

// R200 F6 (docs/ux/v112/r200-chat-speed.md section 3, card F6): the chat rules go once into the assist system prompt.
test("R200 F6: a new assist profile holds PLAIN_REPLY, PANE_HELP and HANDOFF_HELP once in its persona", async () => {
  const { PLAIN_REPLY } = await import("../../mission/src/chat/plain_reply.ts");
  const { PANE_HELP, HANDOFF_HELP, assistRulesInProfile } = await import("./agent_profiles.ts");
  const cfg = dirWith({ overlord: 'persona = "p"\nrole = "overlord"\nmodel = "m1"\ntoolsets = ["memory"]\n' });
  try {
    ensureOverlordAgentProfiles(cfg);
    const persona = loadAgentProfile(cfg, "overlord-assist")!.persona!;
    for (const r of [PLAIN_REPLY, PANE_HELP, HANDOFF_HELP]) assert.equal(persona.split(r).length - 1, 1, r.slice(0, 40));
    assert.ok(persona.startsWith("You are the Kheira assistant"), "the persona line comes first");
    assert.equal(assistRulesInProfile(cfg), true);
    assert.deepEqual(ensureOverlordAgentProfiles(cfg).changed, [], "second start changes nothing");
  } finally {
    fs.rmSync(cfg, { recursive: true, force: true });
  }
});

test("R200 F6: an installed assist profile is upgraded: rules added once, owner's model line kept, planning/web/interaction/cleanup dropped", async () => {
  const { ASSIST_PERSONA, assistRulesInProfile } = await import("./agent_profiles.ts");
  const installed =
    `persona = ${JSON.stringify(ASSIST_PERSONA)}\nrole = "assistant"\nmodel = "owner/picked-model"   # the owner's choice\n` +
    `toolsets = ["memory", "history", "pane", "skills", "notes", "planning", "interaction", "web", "vision", "mcp", "cleanup"]\ntoolsets_locked = true\n[caps]\nturns = 7\n`;
  const cfg = dirWith({ overlord: 'persona = "p"\nmodel = "m1"\n', "overlord-assist": installed });
  try {
    assert.equal(assistRulesInProfile(cfg), false, "the old file has no rules yet");
    const r = ensureOverlordAgentProfiles(cfg);
    assert.ok(r.changed.includes("overlord-assist"));
    const text = read(cfg, "overlord-assist");
    assert.match(text, /^model = "owner\/picked-model"   # the owner's choice$/m, "model line kept as the owner wrote it");
    assert.match(text, /\[caps\][\s\S]*turns = 7/);
    const p = loadAgentProfile(cfg, "overlord-assist")!;
    assert.deepEqual([...p.toolsets].sort(), ["fleet", "history", "mcp", "memory", "notes", "pane", "skills", "vision"]);
    assert.equal(assistRulesInProfile(cfg), true);
    assert.deepEqual(ensureOverlordAgentProfiles(cfg).changed, [], "second start changes nothing");
  } finally {
    fs.rmSync(cfg, { recursive: true, force: true });
  }
});

test("R200 F6: the owner's own persona is kept with the rules after it; an older rules block is replaced, never doubled", async () => {
  const { upgradeAssistPersona, ASSIST_RULES_BLOCK } = await import("./agent_profiles.ts");
  const own = `persona = "I am Ngom's helper."\nrole = "assistant"\n`;
  const once = upgradeAssistPersona(own);
  const persona = (t: string) => JSON.parse(/^persona = (".*")$/m.exec(t)![1]!) as string;
  assert.equal(persona(once), `I am Ngom's helper.\n\n${ASSIST_RULES_BLOCK}`);
  assert.equal(upgradeAssistPersona(once), once, "idempotent");
  const stale = `persona = ${JSON.stringify("I am Ngom's helper.\n\nKheira chat rules (r200-00000000): old words")}\n`;
  assert.equal(persona(upgradeAssistPersona(stale)), `I am Ngom's helper.\n\n${ASSIST_RULES_BLOCK}`);
  // a multi-line persona is the owner's own TOML: left as it is (the chat then keeps the rules in each message)
  const multi = `persona = """\nmine\n"""\nrole = "assistant"\n`;
  assert.equal(upgradeAssistPersona(multi), multi);
  // no persona line: the Kheira persona with the rules is added before any table
  assert.match(upgradeAssistPersona(`role = "assistant"\n[caps]\nturns = 3\n`), /^persona = "You are the Kheira assistant[^\n]*\nrole = "assistant"\n\[caps\]/);
});

// card t_b72683f0 (design 5.4, CC4): the hand-off tool `take_work` is in the toolset `fleet`, which only the Overlord's chat agent has
const toolsetsOf = (cfg: string, n: string): string[] => JSON.parse(/^toolsets = (\[.*\])$/m.exec(read(cfg, n))![1]!) as string[];

test("CC4: a fresh start gives overlord-assist the fleet toolset; worker, overlord and the planner do not get it", () => {
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), "cc4-fresh-"));
  try {
    fs.mkdirSync(path.join(cfg, "agents"));
    fs.writeFileSync(path.join(cfg, "agents", "overlord.toml"), 'model = "m1"\ntoolsets = ["memory", "pane"]\n');
    ensureOverlordAgentProfiles(cfg);
    assert.ok(toolsetsOf(cfg, "overlord-assist").includes("fleet"));
    for (const n of ["worker", "overlord", "overlord-plan"]) assert.equal(toolsetsOf(cfg, n).includes("fleet"), false, n);
    assert.equal((DEFAULT_AGENT_TOOLSETS as readonly string[]).includes("fleet"), false, "a minion's default agent never has it");
  } finally {
    fs.rmSync(cfg, { recursive: true, force: true });
  }
});

test("CC4: an installed overlord-assist.toml without fleet gets it on the next start, once", () => {
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), "cc4-old-"));
  try {
    fs.mkdirSync(path.join(cfg, "agents"));
    fs.writeFileSync(path.join(cfg, "agents", "overlord-assist.toml"), 'persona = "a"\nrole = "assistant"\ntoolsets = ["memory", "history", "pane", "skills", "notes", "vision"]\ntoolsets_locked = true\n');
    assert.ok(ensureOverlordAgentProfiles(cfg).changed.includes("overlord-assist"));
    assert.deepEqual(toolsetsOf(cfg, "overlord-assist"), ["memory", "history", "pane", "skills", "notes", "vision", "fleet"]);
    const once = read(cfg, "overlord-assist");
    ensureOverlordAgentProfiles(cfg);
    assert.equal(read(cfg, "overlord-assist"), once);
  } finally {
    fs.rmSync(cfg, { recursive: true, force: true });
  }
});

// CC6 (docs/v1.3.0/k62-overlord-vs-minion.md 5.2): the Overlord chat drives panes with its pane tools and hands work over with the
// take_work tool in ONE native turn; its rules no longer ask for a JSON answer.
test("CC6: the overlord-assist rules say to use the pane tools and the take_work tool, never a JSON answer", async () => {
  const { PANE_HELP, HANDOFF_HELP, ASSIST_PERSONA } = await import("./agent_profiles.ts");
  for (const [name, text] of Object.entries({ PANE_HELP, HANDOFF_HELP, ASSIST_PERSONA })) {
    assert.doesNotMatch(text, /never call a tool|JSON answer|"pane_act":|reply with ONLY|pane_act field/i, name);
  }
  assert.match(PANE_HELP, /pane tools/);
  for (const t of ["pane_snapshot", "pane_act", "pane_open"]) assert.ok(PANE_HELP.includes(t), `PANE_HELP names ${t}`);
  assert.match(HANDOFF_HELP, /take_work tool/);
  assert.match(ASSIST_PERSONA, /pane tools/);
});

test("CC6: an installed assist profile written before CC6 loses the JSON-answer sentence of its persona and keeps the rest", async () => {
  const { upgradeAssistPersona, ASSIST_RULES_BLOCK } = await import("./agent_profiles.ts");
  const old = "You are the Kheira assistant on the main machine. Answer briefly. You read and drive the apps open on this machine with the pane_act field of the JSON answer the prompt asks for. Be kind.";
  const text = `persona = ${JSON.stringify(`${old}\n\nKheira chat rules (r200-00000000): old rules`)}\nmodel = "m1"\n`;
  const persona = /^persona = (".*")$/m.exec(upgradeAssistPersona(text))![1]!;
  assert.equal(JSON.parse(persona), `You are the Kheira assistant on the main machine. Answer briefly. You read and drive the apps open on this machine with your pane tools. Be kind.\n\n${ASSIST_RULES_BLOCK}`);
});

// k62c (docs/v1.3.2/k62d-reply-style.md E6, k62a V3): an assist profile installed by T211 kept its old default head
// "You are the Trellis setup assistant ... You have no tools; never claim to have changed anything." in front of the
// rules block, which contradicts the pane tools and the reply style. The upgrade drops it; a current persona is unchanged.
test("k62c: upgradeAssistPersona drops the old 'You have no tools' head; a current persona is unchanged", async () => {
  const { upgradeAssistPersona, ASSIST_RULES_BLOCK, ASSIST_PERSONA, ASSIST_SYSTEM_PERSONA } = await import("./agent_profiles.ts");
  const persona = (t: string) => JSON.parse(/^persona = (".*")$/m.exec(t)![1]!) as string;
  const oldHead =
    "You are the Trellis setup assistant. Answer briefly and in plain words about the screen the owner is on: " +
    "what to fill in, what a button does, what to do next. You have no tools; never claim to have changed anything.";
  // the file k62a found installed on the main machine (docs/v1.3.2/k62a/installed/overlord-assist.toml): old head + r200 rules
  const installed = `persona = ${JSON.stringify(`${oldHead}\n\nKheira chat rules (r200-8778f1e0): old rules`)}\nmodel = "m1"\n`;
  const up = upgradeAssistPersona(installed);
  assert.doesNotMatch(persona(up), /You have no tools/);
  assert.doesNotMatch(persona(up), /Trellis setup assistant/);
  assert.equal(persona(up), `${ASSIST_PERSONA}\n\n${ASSIST_RULES_BLOCK}`, "the old default head becomes the current default");
  assert.match(up, /\nmodel = "m1"\n$/, "other lines kept");
  assert.equal(upgradeAssistPersona(up), up, "idempotent");
  // the old head alone (no rules block yet) is upgraded the same way
  assert.equal(persona(upgradeAssistPersona(`persona = ${JSON.stringify(oldHead)}\n`)), ASSIST_SYSTEM_PERSONA);
  // an owner's own words around the old sentence are kept; only that sentence goes
  const own = `persona = ${JSON.stringify("I am Ngom's helper. You have no tools; never claim to have changed anything. Be kind.")}\n`;
  const ownUp = persona(upgradeAssistPersona(own));
  assert.doesNotMatch(ownUp, /You have no tools/);
  assert.ok(ownUp.startsWith("I am Ngom's helper. "), ownUp);
  assert.ok(ownUp.includes(" Be kind.\n\n"), ownUp);
  // a current persona (no old head) is unchanged
  const current = `persona = ${JSON.stringify(ASSIST_SYSTEM_PERSONA)}\nrole = "assistant"\n`;
  assert.equal(upgradeAssistPersona(current), current);
});

// k62c: the early "already has the current rules block" return must not keep the old head either (an install whose
// rules block is already current, but whose persona head was never upgraded).
test("k62c: the old 'You have no tools' head goes even when the rules block is already current", async () => {
  const { upgradeAssistPersona, ASSIST_SYSTEM_PERSONA, ASSIST_RULES_BLOCK } = await import("./agent_profiles.ts");
  const persona = (t: string) => JSON.parse(/^persona = (".*")$/m.exec(t)![1]!) as string;
  const oldHead =
    "You are the Trellis setup assistant. Answer briefly and in plain words about the screen the owner is on: " +
    "what to fill in, what a button does, what to do next. You have no tools; never claim to have changed anything.";
  const text = `persona = ${JSON.stringify(`${oldHead}\n\n${ASSIST_RULES_BLOCK}`)}\nrole = "assistant"\n`;
  const up = upgradeAssistPersona(text);
  assert.equal(persona(up), ASSIST_SYSTEM_PERSONA);
  assert.match(up, /\nrole = "assistant"\n$/);
  assert.equal(upgradeAssistPersona(up), up, "idempotent");
});

// k62h (docs/v1.3.2/k62a-reply-compare.md E1): mission steps on the main machine run on agent overlord
// (fleet.ts selfAgent picks overlord because worker.toml has no core account). On install and upgrade,
// overlord.toml's persona gets WORKER_PERSONA and PANE_HELP (idempotent, keeping the owner's own head
// and other lines); overlord-assist's persona is unchanged.
test("k62h: ensureOverlordAgentProfiles gives overlord.toml WORKER_PERSONA and PANE_HELP; overlord-assist unchanged", async () => {
  const { WORKER_PERSONA, PANE_HELP, ASSIST_SYSTEM_PERSONA } = await import("./agent_profiles.ts");
  const persona = (t: string) => JSON.parse(/^persona = (".*")$/m.exec(t)![1]!) as string;
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), "k62h-overlord-"));
  try {
    fs.mkdirSync(path.join(cfg, "agents"));
    const origOverlord = 'persona = "You are the Trellis overlord planner."\nrole = "tester"\nmodel = "m1"\ntoolsets = ["memory", "pane"]\n';
    fs.writeFileSync(path.join(cfg, "agents", "overlord.toml"), origOverlord);
    const res = ensureOverlordAgentProfiles(cfg);
    assert.ok(res.changed.includes("overlord"), "overlord.toml should be upgraded");
    const up = read(cfg, "overlord");
    const upPersona = persona(up);
    assert.ok(upPersona.startsWith("You are the Trellis overlord planner.\n\n"), "owner head kept");
    assert.ok(upPersona.includes(WORKER_PERSONA), "overlord persona includes WORKER_PERSONA");
    assert.ok(upPersona.includes(PANE_HELP), "overlord persona includes PANE_HELP");
    assert.match(up, /\nrole = "tester"\n/, "role kept");
    assert.match(up, /\nmodel = "m1"\n/, "model kept");
    assert.match(up, /\ntoolsets = \["memory", "pane"\]\n/, "toolsets kept");
    // overlord-assist persona is unchanged
    assert.equal(persona(read(cfg, "overlord-assist")), ASSIST_SYSTEM_PERSONA);
    // idempotent on second run
    const res2 = ensureOverlordAgentProfiles(cfg);
    assert.equal(res2.changed.includes("overlord"), false, "second run is idempotent");
    assert.equal(read(cfg, "overlord"), up);
  } finally {
    fs.rmSync(cfg, { recursive: true, force: true });
  }
});
