// The shared reply style: a built-in rule (default_rules.ts withBuiltInRules) in the system prompt of every session that
// answers the owner, and in none that answers JSON (watch checks `work:...`, the planner `overlord-plan`).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { ensureRulesFile, loadRules, withBuiltInRules } from "./default_rules.ts";
import { AgentRuntime } from "./loop.ts";
import { REPLY_STYLE } from "./reply_style.ts";
import { startFakeCoreAndUpstream } from "./test-harness.ts";
import type { AgentProfile, CatalogModel } from "./types.ts";

const MARK = "Reply style (the chat shows Markdown)";
const times = (text: string, part: string) => text.split(part).length - 1;

function withStateDir<T>(f: (dir: string) => T): T {
  const d = mkdtempSync(join(tmpdir(), "trellis-style-rules-"));
  try {
    return f(d);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
}

test("REPLY_STYLE says how a reply looks", () => {
  for (const part of [
    MARK,
    "first person",
    "at most one more sentence",
    "###",
    "Markdown table",
    "three or more",
    "numbered steps",
    'Never end with "Nothing needed from you."',
    "Do not start with your name",
  ]) {
    assert.ok(REPLY_STYLE.includes(part), `missing: ${part}`);
  }
  assert.ok(REPLY_STYLE.length >= 700 && REPLY_STYLE.length <= 1300, `length ${REPLY_STYLE.length}`);
});

test("withBuiltInRules adds the reply style once", () => {
  assert.equal(times(withBuiltInRules("x"), REPLY_STYLE), 1);
  assert.ok(withBuiltInRules("x").startsWith("x\n"));
});

test("withBuiltInRules is idempotent", () => {
  assert.equal(withBuiltInRules(withBuiltInRules("x")), withBuiltInRules("x"));
  assert.equal(times(withBuiltInRules(withBuiltInRules("x")), REPLY_STYLE), 1);
});

test("a text that already holds the reply style does not get it twice", () => {
  assert.equal(times(withBuiltInRules(`Own rule.\n${REPLY_STYLE}`), REPLY_STYLE), 1);
  assert.equal(times(withBuiltInRules(`Own rule.\n${REPLY_STYLE}`), MARK), 1);
});

test("loadRules: a missing rules.md has the reply style once", () => {
  withStateDir((d) => assert.equal(times(loadRules(d), REPLY_STYLE), 1));
});

test("loadRules: an edited rules.md has the reply style once", () => {
  withStateDir((d) => {
    writeFileSync(join(d, "rules.md"), "Owner rule.");
    const rules = loadRules(d);
    assert.ok(rules.startsWith("Owner rule.\n"));
    assert.equal(times(rules, REPLY_STYLE), 1);
  });
});

test("loadRules: an empty rules.md has the reply style once", () => {
  withStateDir((d) => {
    writeFileSync(join(d, "rules.md"), "");
    assert.equal(times(loadRules(d), REPLY_STYLE), 1);
  });
});

const CATALOG: CatalogModel[] = [
  {
    id: "claude-test",
    provider: "anthropic",
    api: "anthropic-messages",
    egress_profile: "anthropic",
    context_window: 200_000,
    max_output: 4096,
    cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 },
    capabilities: ["tools"],
  },
];

/** The system prompt the upstream gets for one turn of `sessionId` on agent `agentId` (harness as in rules_prompt.test.ts). `has` counts a text in it, JSON-escaped when the prompt came as blocks. */
async function systemPromptFor(agentId: string, role: string, sessionId: string, profileRules?: string): Promise<{ has: (part: string) => number }> {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-style-ws-"));
  const home = mkdtempSync(join(tmpdir(), "trellis-style-home-"));
  const stateDir = mkdtempSync(join(tmpdir(), "trellis-style-state-"));
  ensureRulesFile(stateDir);
  const profile: AgentProfile = {
    persona: "You are a test agent.",
    ...(profileRules !== undefined ? { rules: profileRules } : {}),
    role,
    model: "claude-test",
    toolsets: ["files"],
    learning: { review: false },
    caps: { turns: 20, tool_calls: 40, input_tokens: 5_000_000, wall_s: 60 },
  };
  const fake = await startFakeCoreAndUpstream();
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus(agentId, "launch-1"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile, catalog: CATALOG }));
  await bus.request("bus.hello", { agent: agentId, launch_id: "launch-1", version: "0.0.0" });
  const runtime = new AgentRuntime({ agentId, workspace, home, stateDir, coreEndpoint: fake.coreEndpoint, core, bus, profile, catalog: CATALOG, retryBackoffsMs: [10] });
  try {
    fake.enqueueStep({ type: "anthropic_text", chunks: ["ok"] });
    await auxBus.call("turn.run", { session_id: sessionId, turn_id: "t1", text: "hi" });
    const sys = fake.upstreamRequests[0]!.parsedBody!.system as unknown;
    const raw = typeof sys === "string";
    const text = raw ? sys : JSON.stringify(sys);
    return { has: (part) => times(text, raw ? part : JSON.stringify(part).slice(1, -1)) };
  } finally {
    await runtime.close();
    bus.close();
    auxBus.close();
    await core.close();
    await fake.close();
    for (const d of [workspace, home, stateDir]) rmSync(d, { recursive: true, force: true });
  }
}

/** Rules as the node delivers them: profile.rules = loadRules(), which already holds the reply style. */
function nodeRules(): string {
  const rules = withStateDir((d) => loadRules(d));
  assert.equal(times(rules, REPLY_STYLE), 1, "the delivered rules hold the reply style");
  return rules;
}

for (const [kind, agentId, role, sessionId] of [
  ["a page chat", "overlord-assist", "assistant", "s-page"],
  ["an Agent Chat on the overlord", "overlord", "overlord", "s-agent"],
  ["an Agent Chat on a minion", "effibit01", "worker", "s-minion"],
  ["a mission agent", "missioner", "missioner", "m-task-1"],
] as const) {
  for (const from of ["state dir", "profile"] as const) {
    test(`${kind}: the system prompt has the reply style once (rules from the ${from})`, async () => {
      const sys = await systemPromptFor(agentId, role, sessionId, from === "profile" ? nodeRules() : undefined);
      assert.equal(sys.has(REPLY_STYLE), 1);
      assert.equal(sys.has(MARK), 1);
      assert.equal(sys.has("Never fabricate"), 1);
    });
  }
}

for (const [kind, agentId, role, sessionId] of [
  ["a watch check on the overlord", "overlord", "overlord", "work:w_1"],
  ["a watch check on a minion", "effibit01", "worker", "work:w_1"],
  ["the planner", "overlord-plan", "assistant", "s-plan"],
] as const) {
  for (const from of ["state dir", "profile"] as const) {
    test(`${kind}: no reply style in the system prompt (rules from the ${from})`, async () => {
      const sys = await systemPromptFor(agentId, role, sessionId, from === "profile" ? nodeRules() : undefined);
      assert.equal(sys.has(REPLY_STYLE), 0);
      assert.equal(sys.has(MARK), 0);
      assert.equal(sys.has("Never fabricate"), 1);
    });
  }
}
