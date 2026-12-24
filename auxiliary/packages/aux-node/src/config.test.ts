// Tests for @trellis/aux-node config TOML parser, model catalog, agent profiles, and atomic model.set rewrite.
// Specification references:
// - docs/spec/05-design.md section 8 (agents/<agent>.toml)
// - schema/v1/aux-api.json (transport.aux_config, model.list, model.set, bus.hello.result.profile)

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { CoreError } from "@trellis/aux-sdk";

import {
  listAgentProfiles,
  loadAgentProfile,
  loadModelsCatalog,
  loadAuxConfig,
  loadAuxToml,
  loadBusProfile,
  loadChangesConfig,
  loadNotifyConfig,
  loadTailConfig,
  loadTrustConfig,
  parseTomlSubset,
  resolveAuxConfigDir,
  rewriteAgentModel,
} from "./config.ts";
import { loadBackgroundConfig, resetNodeBackground } from "./background.ts";
import { loadFleetConfig, type FleetDelivery } from "./fleet.ts";
import { DEFAULT_MINION_PAGES_PORT, loadMinionPagesConfig } from "./minion_pages.ts";
import { loadMissionsConfig, type MissionsCorePort } from "./missions.ts";
import { isTailnetServeEnabled, publishMinionPage, readConfiguredPageUrl } from "./tailnet.ts";
import { skillShareEnabled } from "./wire_changes_minion.ts";
import { startServices } from "./wire_services.ts";
import { createAuxTurns } from "./wire_turns.ts";
import { wireMinionPages } from "./wire_ui_minion.ts";

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "trellis-aux-cfg-"));
}

test("parseTomlSubset parses strings, numbers, bools, arrays, comments, and tables", () => {
  const input = `
# Top-level agent config
schema_version = 1
persona = "You are a helpful \\"agent\\".\\nBe concise."
role = 'coder-role'
active = true
disabled = false
max_retries = 3
ratio = 0.45
big = 128_000
fallback = ["gpt-4.1", "claude-haiku-4-5"]
toolsets = [
  "files",
  "shell", # trailing comment inside array
]

[caps]
turns = 25
tool_calls = 100
input_tokens = 200_000
wall_s = 300.5

[model."claude-sonnet-4-6"]
provider = "anthropic"
api = "anthropic-messages"
egress_profile = "anthropic"
base_url = "https://api.anthropic.com"
context_window = 200000
max_output = 8192
cost_input = 3.0
cost_output = 15.0
cost_cache_read = 0.3
cost_cache_write = 3.75
capabilities = ["text", "tools", "vision"]
`;

  const parsed = parseTomlSubset(input);
  assert.equal(parsed.schema_version, 1);
  assert.equal(parsed.persona, 'You are a helpful "agent".\nBe concise.');
  assert.equal(parsed.role, "coder-role");
  assert.equal(parsed.active, true);
  assert.equal(parsed.disabled, false);
  assert.equal(parsed.max_retries, 3);
  assert.equal(parsed.ratio, 0.45);
  assert.equal(parsed.big, 128000);
  assert.deepEqual(parsed.fallback, ["gpt-4.1", "claude-haiku-4-5"]);
  assert.deepEqual(parsed.toolsets, ["files", "shell"]);
  assert.deepEqual(parsed.caps, {
    turns: 25,
    tool_calls: 100,
    input_tokens: 200000,
    wall_s: 300.5,
  });

  const models = parsed.model as Record<string, Record<string, unknown>>;
  assert.equal(models["claude-sonnet-4-6"].provider, "anthropic");
  assert.deepEqual(models["claude-sonnet-4-6"].capabilities, ["text", "tools", "vision"]);
});

test("parseTomlSubset supports multiline strings and rejects malformed TOML", () => {
  const doc = parseTomlSubset(`
persona = """
Line 1
Line 2"""
notes = '''literal \\n stays'''
`);
  assert.equal(doc.persona, "Line 1\nLine 2");
  assert.equal(doc.notes, "literal \\n stays");

  assert.throws(() => parseTomlSubset(`broken = "unterminated`));
  assert.throws(() => parseTomlSubset(`[unclosed`));
  assert.throws(() => parseTomlSubset(`arr = ["a", 123`));
});

test("loadModelsCatalog and loadAgentProfile / listAgentProfiles read config directory", () => {
  const dir = makeTempDir();
  try {
    fs.mkdirSync(path.join(dir, "agents"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "models.toml"),
      `
[model.claude-sonnet-4-6]
provider = "anthropic"
api = "anthropic-messages"
egress_profile = "anthropic"
context_window = 200000
max_output = 8192
cost_input = 3.0
cost_output = 15.0
cost_cache_read = 0.3
cost_cache_write = 3.75
capabilities = ["text", "tools"]

[model."openai/gpt-4.1"]
provider = "openai"
api = "openai-completions"
egress_profile = "openai"
base_url = "https://api.openai.com/v1"
context_window = 128000
max_output = 4096
cost_input = 2.0
cost_output = 8.0
cost_cache_read = 0.5
cost_cache_write = 0.0
capabilities = ["text", "tools"]
`,
      "utf8",
    );

    fs.writeFileSync(
      path.join(dir, "agents", "coder.toml"),
      `
persona = "Senior engineer"
role = "coder"
model = "claude-sonnet-4-6"
fallback = ["openai/gpt-4.1"]
toolsets = ["files", "shell"]

[caps]
turns = 20
tool_calls = 50
input_tokens = 100000
wall_s = 120
`,
      "utf8",
    );

    const models = loadModelsCatalog(dir);
    assert.equal(models.length, 2);
    assert.deepEqual(models[0], {
      id: "claude-sonnet-4-6",
      provider: "anthropic",
      api: "anthropic-messages",
      egress_profile: "anthropic",
      context_window: 1_000_000, // A1b: 200000 is an old preset for a model the table knows is 1M
      max_output: 64_000, // D7: 8192 is smaller than the table's 64000 (not pinned)
      cost: { input: 3.0, output: 15.0, cache_read: 0.3, cache_write: 3.75 },
      capabilities: ["text", "tools"],
    });
    assert.equal(models[1].id, "openai/gpt-4.1");
    assert.equal(models[1].base_url, "https://api.openai.com/v1");

    fs.writeFileSync(
      path.join(dir, "models.toml"),
      fs.readFileSync(path.join(dir, "models.toml"), "utf8") +
        `\n[model."deepseek/deepseek-v4-flash-0731"]\nprovider = "nous"\ncontext_window = 131072\nmax_output = 8192\npinned = true\n`,
    );
    const pinnedModels = loadModelsCatalog(dir);
    const pinnedDs = pinnedModels.find((m) => m.id === "deepseek/deepseek-v4-flash-0731")!;
    assert.equal(pinnedDs.context_window, 131072, "pinned = true keeps owner's smaller window");
    assert.equal(pinnedDs.max_output, 8192, "pinned = true keeps owner's smaller max_output");

    const profile = loadAgentProfile(dir, "coder");
    assert.deepEqual(profile, {
      persona: "Senior engineer",
      role: "coder",
      model: "claude-sonnet-4-6",
      fallback: ["openai/gpt-4.1"],
      toolsets: ["files", "shell"],
      caps: { turns: 20, tool_calls: 50, input_tokens: 100000, wall_s: 120 },
    });

    const list = listAgentProfiles(dir);
    assert.equal(list.length, 1);
    assert.equal(list[0].agent, "coder");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("rewriteAgentModel rewrites only the model line byte-for-byte and leaves no temp files", () => {
  const dir = makeTempDir();
  try {
    const agentsDir = path.join(dir, "agents");
    fs.mkdirSync(agentsDir, { recursive: true });
    const filePath = path.join(agentsDir, "coder.toml");

    // Mix CRLF and comments to verify byte-for-byte preservation of everything else.
    const original =
      "# Header comment\r\n" +
      "schema_version = 1\r\n" +
      'persona = "Keep me intact"\r\n' +
      'model = "claude-sonnet-4-6" # inline comment\r\n' +
      'fallback = ["gpt-4.1"]\r\n' +
      "\r\n" +
      "[caps]\r\n" +
      "turns = 12\r\n";
    fs.writeFileSync(filePath, original, "utf8");

    rewriteAgentModel(dir, "coder", "openai/gpt-4.1");

    const updated = fs.readFileSync(filePath, "utf8");
    const expected =
      "# Header comment\r\n" +
      "schema_version = 1\r\n" +
      'persona = "Keep me intact"\r\n' +
      'model = "openai/gpt-4.1" # inline comment\r\n' +
      'fallback = ["gpt-4.1"]\r\n' +
      "\r\n" +
      "[caps]\r\n" +
      "turns = 12\r\n";
    assert.equal(updated, expected);
    assert.deepEqual(fs.readdirSync(agentsDir), ["coder.toml"]);

    assert.throws(
      () => rewriteAgentModel(dir, "missing-agent", "x"),
      (err: unknown) => err instanceof CoreError && err.code === "E_NOT_FOUND",
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveAuxConfigDir honors env override and platform defaults", () => {
  const prev = process.env.TRELLIS_AUX_CONFIG;
  try {
    delete process.env.TRELLIS_AUX_CONFIG;
    // an empty disk, whatever this machine has
    const got = resolveAuxConfigDir(undefined, { exists: () => false, holdsFile: () => false });
    if (process.platform === "win32") {
      assert.ok(got.toLowerCase().endsWith("\\trellis\\auxconf"), got);
    } else {
      assert.equal(got, "/etc/trellis/auxiliary");
    }
    process.env.TRELLIS_AUX_CONFIG = "/custom/aux/cfg";
    assert.equal(resolveAuxConfigDir(), "/custom/aux/cfg");
  } finally {
    if (prev === undefined) delete process.env.TRELLIS_AUX_CONFIG;
    else process.env.TRELLIS_AUX_CONFIG = prev;
  }
});

test("ax6: linux default settings folder: the new one, or the old one while the new one holds no file", () => {
  const now = "/etc/trellis/auxiliary";
  const old = "/etc/trellis/aux";
  const cases: [what: string, there: string[], filled: string[], want: string][] = [
    ["nothing on disk", [], [], now],
    ["only the old one", [old], [old], old],
    ["the new one is empty", [now, old], [old], old],
    ["the new one holds a file", [now, old], [now, old], now],
  ];
  for (const [what, there, filled, want] of cases) {
    const disk = { exists: (p: string) => there.includes(p), holdsFile: (d: string) => filled.includes(d) };
    assert.equal(resolveAuxConfigDir(undefined, { env: {}, platform: "linux", ...disk }), want, what);
  }
  const full = { exists: () => true, holdsFile: () => true };
  const mine = { platform: "linux" as const, env: { TRELLIS_AUX_CONFIG: "/from/env" }, ...full };
  assert.equal(resolveAuxConfigDir("/from/arg", mine), "/from/arg", "the argument wins");
  assert.equal(resolveAuxConfigDir(undefined, mine), "/from/env", "then the variable");
});

test("ax6: win32 default settings folder, on a real disk: the new one, or the old one while the new one holds no file", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ax6-"));
  try {
    const now = path.join(tmp, "Trellis", "auxconf");
    const old = path.join(tmp, "Trellis", "config", "aux");
    const got = () => resolveAuxConfigDir(undefined, { env: { ProgramData: tmp }, platform: "win32" });
    assert.equal(got(), now, "nothing on disk");
    fs.mkdirSync(old, { recursive: true });
    assert.equal(got(), old, "only the old one");
    fs.mkdirSync(path.join(now, "sub"), { recursive: true });
    assert.equal(got(), old, "the new one has only an empty folder in it");
    fs.writeFileSync(path.join(now, "sub", "x"), "x");
    assert.equal(got(), now, "the new one has a file in a folder");
    const none = { exists: () => false, holdsFile: () => false };
    assert.equal(resolveAuxConfigDir(undefined, { env: {}, platform: "win32", ...none }), path.join("C:\\ProgramData", "Trellis", "auxconf"), "no ProgramData variable");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// B2 (card t_e2ac88e6): meaning-based memory search needs embedder = "minilm" to be choosable.
test("aux.toml memory.embedder accepts minilm, hash and off; rejects others", () => {
  for (const v of ["minilm", "hash", "off"]) {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, "aux.toml"), `[memory]\nembedder = "${v}"\n`);
    assert.equal(loadAuxConfig(dir, { modelPresent: () => false }).memory.embedder, v);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const dir = makeTempDir();
  fs.writeFileSync(path.join(dir, "aux.toml"), `[memory]\nembedder = "gpt"\n`);
  assert.throws(() => loadAuxConfig(dir), /minilm/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("embedder defaults to minilm when the model file is present, else hash", () => {
  const dir = makeTempDir();
  assert.equal(loadAuxConfig(dir, { modelPresent: () => true }).memory.embedder, "minilm");
  assert.equal(loadAuxConfig(dir, { modelPresent: () => false }).memory.embedder, "hash");
  assert.equal(loadAuxConfig(dir, { modelPresent: () => { throw new Error("boom"); } }).memory.embedder, "hash");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("agent [learning] switches the post-turn review and the curator off; both default on", () => {
  const dir = makeTempDir();
  fs.mkdirSync(path.join(dir, "agents"));
  fs.writeFileSync(path.join(dir, "agents", "a.toml"), `model = "m1"\n`);
  fs.writeFileSync(path.join(dir, "agents", "b.toml"), `model = "m1"\n[learning]\nreview = false\nmin_tool_calls = 5\n`);
  fs.writeFileSync(path.join(dir, "agents", "c.toml"), `model = "m1"\n[learning]\nreview = "no"\n`);
  assert.equal(loadBusProfile(dir, "a")!.learning, undefined, "absent: the runtime default (on)");
  assert.deepEqual(loadBusProfile(dir, "b")!.learning, { review: false, min_tool_calls: 5, curator: true });
  assert.throws(() => loadBusProfile(dir, "c"), /learning\.review/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("loadAuxToml returns the same values as every old aux.toml reader on a full fixture", () => {
  const dir = makeTempDir();
  try {
    fs.writeFileSync(
      path.join(dir, "aux.toml"),
      `
[memory]
embedder = "off"

[lanes.compaction]
model = "m-compact"
fallback = ["f1"]

[notify]
link_base = "https://overlord.example.test:4443"
quiet_start = "22:00"
quiet_end = "07:00"
tz = "UTC"

[notify.telegram]
token_file = "/etc/trellis/telegram.token"
chat_id = "12345"

[changes]
opt_out = ["old-skill"]

[mission]
enabled = false
apps = ["https://app.test/foo", "invalid"]
default_mode = "advisor"
default_sops = ["sop-a"]

[fleet]
agent = "ops"

[backup]
target = "/var/backups/trellis"
schedule = "daily 04:00"
keep = 14

[updates]
dir = "/var/lib/trellis/updates"
drain_s = 120

[telemetry]
otlp_endpoint = "https://otel.example.test:4318"
keep_h = 48

[background]
settle_s = 12
cpu_pct = 35

[minion_pages]
enabled = true
port = 0
tailnet = false
page_url = "https://box.ts.net:4480/mission/"

[skills]
share = false
`,
      "utf8",
    );

    const got = loadAuxToml(dir, { modelPresent: () => false });
    const oldAux = loadAuxConfig(dir, { modelPresent: () => false });
    assert.deepEqual(got.memory, oldAux.memory);
    assert.deepEqual(got.lanes, oldAux.lanes);
    assert.deepEqual(got.notify, loadNotifyConfig(dir));
    assert.deepEqual(got.changes, loadChangesConfig(dir));
    assert.deepEqual(got.trust, loadTrustConfig(dir));
    assert.deepEqual(got.tail, loadTailConfig(dir));
    assert.deepEqual(got.background, loadBackgroundConfig(dir));

    const oldFleet = loadFleetConfig(dir, "overlord");
    assert.equal(got.fleet.agent, oldFleet.agent);
    assert.equal(got.mission.enabled, oldFleet.mission.enabled);

    const oldMissions = loadMissionsConfig(dir, "minion");
    assert.deepEqual(got.mission.apps, oldMissions.mission.apps);

    const oldMp = loadMinionPagesConfig(dir);
    assert.equal(got.minion_pages.enabled, oldMp.enabled);
    assert.equal(got.minion_pages.port, oldMp.port);
    assert.equal(got.minion_pages.tailnet, isTailnetServeEnabled(dir, {}));
    assert.equal(got.minion_pages.page_url, readConfiguredPageUrl(dir, {}));
    assert.equal(got.skills.share, skillShareEnabled(dir));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("loadAuxToml returns defaults when aux.toml is missing or configDir is undefined", () => {
  const emptyDir = makeTempDir();
  try {
    const empty = loadAuxToml(emptyDir, { modelPresent: () => false });
    const undef = loadAuxToml(undefined, { modelPresent: () => false });
    const oldAux = loadAuxConfig(emptyDir, { modelPresent: () => false });

    for (const got of [empty, undef]) {
      assert.equal(got.memory.embedder, "hash");
      assert.deepEqual(got.memory, oldAux.memory);
      assert.deepEqual(got.lanes, oldAux.lanes);
      assert.deepEqual(got.notify, loadNotifyConfig(emptyDir));
      assert.deepEqual(got.notify, loadNotifyConfig(undefined));
      assert.deepEqual(got.changes, loadChangesConfig(emptyDir));
      assert.deepEqual(got.changes, loadChangesConfig(undefined));
      assert.equal(got.trust.default_mode, "operator");
      assert.deepEqual(got.trust, loadTrustConfig(emptyDir));
      assert.deepEqual(got.trust, loadTrustConfig(undefined));
      assert.deepEqual(got.tail, loadTailConfig(emptyDir));
      assert.deepEqual(got.tail, loadTailConfig(undefined));
      assert.deepEqual(got.background, {});
      assert.deepEqual(got.background, loadBackgroundConfig(emptyDir));
      assert.deepEqual(got.background, loadBackgroundConfig(undefined));
      assert.deepEqual(got.fleet, {});
      assert.equal(got.fleet.agent, loadFleetConfig(emptyDir, "overlord").agent);
      assert.equal(got.mission.enabled, undefined);
      assert.deepEqual(got.mission.apps, []);
      assert.deepEqual(got.mission.apps, loadMissionsConfig(emptyDir, "minion").mission.apps);
      assert.equal(got.minion_pages.enabled, true);
      assert.equal(got.minion_pages.port, 4480);
      assert.equal(got.minion_pages.port, DEFAULT_MINION_PAGES_PORT);
      assert.equal(got.minion_pages.tailnet, true);
      assert.equal(got.minion_pages.page_url, undefined);
      assert.deepEqual(
        { enabled: got.minion_pages.enabled, port: got.minion_pages.port },
        loadMinionPagesConfig(emptyDir),
      );
      assert.equal(got.minion_pages.tailnet, isTailnetServeEnabled(emptyDir, {}));
      assert.equal(got.minion_pages.page_url, readConfiguredPageUrl(emptyDir, {}));
      assert.equal(got.skills.share, true);
      assert.equal(got.skills.share, skillShareEnabled(emptyDir));
    }
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});

test("auxiliary.toml is parsed once per start (counting reader)", async (t) => {
  const dir = makeTempDir();
  const stateDir = path.join(dir, "state");
  const prevSharedSkills = process.env.TRELLIS_SHARED_SKILLS_DIR;
  let svc: Awaited<ReturnType<typeof startServices>> | undefined;
  let mp: Awaited<ReturnType<typeof wireMinionPages>> = null;

  try {
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "auxiliary.toml"),
      `
[minion_pages]
enabled = true
port = 0
`,
      "utf8",
    );

    let customReads = 0;
    const withReader = loadAuxToml(dir, {
      modelPresent: () => false,
      readFile: (filePath) => {
        customReads++;
        return fs.readFileSync(filePath, "utf8");
      },
    });
    assert.equal(customReads, 1);
    assert.equal(withReader.minion_pages.enabled, true);
    assert.equal(withReader.minion_pages.port, 0);

    resetNodeBackground();
    const readSpy = t.mock.method(fs, "readFileSync");
    const countAuxReads = () =>
      readSpy.mock.calls.filter((c) => typeof c.arguments[0] === "string" && c.arguments[0].endsWith("auxiliary.toml")).length;

    const auxToml = loadAuxToml(dir);
    assert.equal(countAuxReads(), 1);

    const fakeCore: MissionsCorePort = {
      async hello() {
        return { role: "minion", node_id: "m1" };
      },
      async call<T>(method: string): Promise<T> {
        if (method === "fleet.status") return { state: "connected", overlord: "ov-1", node_id: "m1" } as T;
        if (method === "ledger.read" || method === "secret.list") return [] as T;
        return {} as T;
      },
      subscribe(_kinds: string[], _cb: (d: FleetDelivery) => void) {
        return () => {};
      },
      async ledgerAppend(events) {
        return events.map((_e, i) => ({ event_id: `ev-${i}`, seq: i + 1, hash: "h" }));
      },
      async ledgerRead() {
        return [];
      },
      async ledgerReadImported() {
        return [];
      },
      async reply() {},
    };

    const makeTurns = () =>
      createAuxTurns({
        async call<T>(method: string): Promise<T> {
          if (method === "agent.list") return { agents: [{ agent: "worker" }] } as T;
          if (method === "events.subscribe") return { ok: true } as T;
          return {} as T;
        },
        onNotification() {},
      });

    const errors: unknown[] = [];
    svc = await startServices({
      core: null,
      configDir: dir,
      stateDir,
      auxToml,
      fleetCore: fakeCore,
      missionsCore: fakeCore,
      onError: (e) => errors.push(e),
      connectTurns: makeTurns,
    });

    mp = await wireMinionPages({
      port: fakeCore,
      runner: svc.fleet?.runner ?? null,
      configDir: dir,
      stateDir,
      auxToml,
      turns: makeTurns,
      onError: (e) => errors.push(e),
    });
    assert.ok(mp);

    const pub = await publishMinionPage({
      port: 4480,
      configDir: dir,
      env: {},
      auxToml,
      exec: async () => ({ ok: true }),
      readStatus: async () => JSON.stringify({ Self: { DNSName: "b.ts.net.", TailscaleIPs: [] } }),
    });
    assert.deepEqual(pub, { served: true, url: "https://b.ts.net:4480/mission/" });
    assert.deepEqual(errors, []);
    assert.equal(countAuxReads(), 1);
  } finally {
    await mp?.close();
    await svc?.close();
    resetNodeBackground();
    if (prevSharedSkills === undefined) delete process.env.TRELLIS_SHARED_SKILLS_DIR;
    else process.env.TRELLIS_SHARED_SKILLS_DIR = prevSharedSkills;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("V13J loadModelsCatalog keeps reasoning_effort from models.toml and leaves it off when unset", () => {
  const dir = makeTempDir();
  try {
    fs.writeFileSync(
      path.join(dir, "models.toml"),
      `
[model."with-effort"]
provider = "nous"
capabilities = ["text","tools","reasoning"]
reasoning_effort = "high"

[model."without-effort"]
provider = "nous"
capabilities = ["text","tools","reasoning"]
`,
      "utf8",
    );
    const models = loadModelsCatalog(dir);
    const withEffort = models.find((m) => m.id === "with-effort")! as unknown as Record<string, unknown>;
    const without = models.find((m) => m.id === "without-effort")!;
    assert.equal(withEffort.reasoning_effort, "high");
    assert.equal("reasoning_effort" in without, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("bk1b [backup] schedule: empty is daily 03:00, 'off' (any case, or false) turns it off, a time stays as written", () => {
  const read = (body: string): TailConfigBackup => {
    const dir = makeTempDir();
    try {
      fs.writeFileSync(path.join(dir, "aux.toml"), body, "utf8");
      return loadTailConfig(dir).backup;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  assert.equal(read("").schedule, "daily 03:00");
  assert.equal(read(`[backup]\nschedule = ""\n`).schedule, "daily 03:00");
  assert.equal(read(`[backup]\nschedule = "off"\n`).schedule, "off");
  assert.equal(read(`[backup]\nschedule = " OFF "\n`).schedule, "off");
  assert.equal(read(`[backup]\nschedule = false\n`).schedule, "off");
  assert.equal(read(`[backup]\nschedule = "daily 04:30"\ntarget = "/mnt/usb/t"\nkeep = 3\n`).schedule, "daily 04:30");
});

type TailConfigBackup = ReturnType<typeof loadTailConfig>["backup"];

/** What `use` gives for a settings folder that holds these files. */
function withConfig<T>(files: Record<string, string>, use: (dir: string) => T): T {
  const dir = makeTempDir();
  try {
    for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body);
    return use(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("ax6: auxiliary.toml is read, aux.toml alone still is, and with both the new one wins", () => {
  const now = `[backup]\ntarget = "/new"\n`;
  const old = `[backup]\ntarget = "/old"\nkeep = 3\n`;
  const backup = (files: Record<string, string>) => withConfig(files, (dir) => loadTailConfig(dir).backup);
  assert.equal(backup({ "aux.toml": old }).target, "/old", "only the old one");
  assert.equal(backup({ "auxiliary.toml": now }).target, "/new", "only the new one");
  assert.deepEqual(backup({ "auxiliary.toml": now, "aux.toml": old }), { target: "/new", schedule: "daily 03:00", keep: 7 }, "both: nothing of the old one");
});

test("ax6: an error names the settings file that was read", () => {
  const bad: [key: string, body: string][] = [
    ["memory.embedder", `[memory]\nembedder = "gpt"\n`],
    ["lanes.search.model", `[lanes.search]\nmodel = 5\n`],
    ["lanes.search.fallback", `[lanes.search]\nfallback = "m1"\n`],
  ];
  for (const [key, body] of bad) {
    for (const [file, files] of [
      ["aux.toml", { "aux.toml": body }],
      ["auxiliary.toml", { "auxiliary.toml": body }],
      ["auxiliary.toml", { "auxiliary.toml": body, "aux.toml": "" }],
    ] as [string, Record<string, string>][]) {
      withConfig(files, (dir) =>
        assert.throws(
          () => loadAuxConfig(dir, { modelPresent: () => false }),
          (err: unknown) => {
            assert.ok(err instanceof CoreError);
            assert.ok(err.message.startsWith(`${file}: ${key} `), err.message);
            return true;
          },
          `${key} in ${Object.keys(files).join(" and ")}`,
        ),
      );
    }
  }
});
