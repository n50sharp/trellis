// C7 (Kheira v1.1.0, M3, docs/78-v110-design.md section 1 M3 point 4 and section 2 C7):
// Guard test in the real AgentRuntime:
// 1. Same prompt prefix over 5 turns with different recalls, a notes edit, and a skill create.
// 2. cache_hit is present in turn_outcome (C4).
// 3. A forced change prints the first piece that differs (tools / system / user) via prefix_divergence.ts.
// C8 (docs/78-v110-design.md 2 C8): 4. a profile edit (`notes user add` = one owner.profile bus call) keeps the prefix hash.
// Also runs the migrate_profile job tests (agent-runtime runs src/*.test.ts only; the job test lives in background/jobs/).
import "./background/jobs/migrate_profile.test.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { CoreClient } from "@trellis/aux-sdk";
import type { TurnOutcomePayload } from "../../aux-sdk/src/types.ts";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import { divergedAt, requestPieces, type Pieces } from "./prefix_divergence.ts";
import { startFakeCoreAndUpstream } from "./test-harness.ts";
import type { AgentProfile, CatalogModel } from "./types.ts";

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

const PROFILE: AgentProfile = {
  persona: "You are a helpful test agent.",
  role: "worker",
  model: "claude-test",
  toolsets: ["files", "skills", "notes", "memory"],
  caps: { turns: 20, tool_calls: 40, input_tokens: 5_000_000, wall_s: 60 },
  learning: { review: false },
};

async function createHarness(extra?: (method: string, params: unknown) => unknown) {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-c7-ws-"));
  const home = mkdtempSync(join(tmpdir(), "trellis-c7-home-"));
  const fake = await startFakeCoreAndUpstream({ injectedApiKey: "***" });
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([
    fake.attachBus("test-agent", "launch-1"),
    connectBus(fake.coreEndpoint),
  ]);
  auxBus.onHello(() => ({ profile: PROFILE, catalog: CATALOG }));
  const hello = await bus.request<{ profile: AgentProfile; catalog: CatalogModel[] }>("bus.hello", {
    agent: "test-agent",
    launch_id: "launch-1",
    version: "0.0.0",
  });

  let recallCount = 0;
  auxBus.onRequest((method, params) => {
    if (method === "memory.recall") {
      recallCount++;
      return {
        hits: [
          {
            ref: `item:${recallCount}`,
            text: `recalled fact number ${recallCount} for this turn`,
            provider: "builtin",
          },
        ],
      };
    }
    if (extra) {
      const r = extra(method, params);
      if (r !== undefined) return r;
    }
    throw Object.assign(new Error(`method not found: ${method}`), { code: "E_NOT_FOUND" });
  });

  const runtime = new AgentRuntime({
    agentId: "test-agent",
    workspace,
    home,
    stateDir: home,
    coreEndpoint: fake.coreEndpoint,
    core,
    bus,
    profile: hello.profile,
    catalog: hello.catalog,
  });

  return {
    fake,
    auxBus,
    runtime,
    home,
    async cleanup() {
      await runtime.close();
      await bus.close();
      await auxBus.close();
      core.close();
      await fake.close();
      rmSync(workspace, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    },
  };
}

function headPrefixHash(pieces: Pieces): string {
  const head = pieces.filter(([kind]) => kind === "model" || kind === "tools" || kind === "system");
  return createHash("sha256").update(JSON.stringify(head)).digest("hex");
}

async function waitFor(pred: () => boolean, ms = 3000): Promise<void> {
  const until = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > until) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

describe("C7 agent-runtime prefix stability and divergence", () => {
  test("same prefix hash over 5 turns with different recalls, a notes edit, and a skill create; cache_hit in turn_outcome", async () => {
    const h = await createHarness();
    cleanups.push(() => h.cleanup());

    const SKILL = "---\nname: deploy-check\ndescription: Check deploy readiness\n---\n1. Run tests\n";

    // Turn 1: plain turn
    h.fake.enqueueStep({
      type: "anthropic_text",
      chunks: ["Ready."],
      usage: { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 500 },
    });
    // Turn 2: notes edit (add) -> follow-up text
    h.fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [{ id: "tc-notes", name: "notes", input: { action: "add", file: "memory", text: "Always run tests on Ryzen." } }],
      usage: { input_tokens: 120, output_tokens: 15, cache_read_input_tokens: 500, cache_creation_input_tokens: 0 },
    });
    h.fake.enqueueStep({
      type: "anthropic_text",
      chunks: ["Noted."],
      usage: { input_tokens: 140, output_tokens: 5, cache_read_input_tokens: 500, cache_creation_input_tokens: 0 },
    });
    // Turn 3: skill create -> follow-up text
    h.fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [{ id: "tc-skill", name: "skill_manage", input: { action: "create", name: "deploy-check", content: SKILL } }],
      usage: { input_tokens: 150, output_tokens: 20, cache_read_input_tokens: 700, cache_creation_input_tokens: 0 },
    });
    h.fake.enqueueStep({
      type: "anthropic_text",
      chunks: ["Skill created."],
      usage: { input_tokens: 160, output_tokens: 5, cache_read_input_tokens: 700, cache_creation_input_tokens: 0 },
    });
    // Turn 4: plain turn after notes edit + skill create
    h.fake.enqueueStep({
      type: "anthropic_text",
      chunks: ["Continuing."],
      usage: { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 900, cache_creation_input_tokens: 0 },
    });
    // Turn 5: plain turn
    h.fake.enqueueStep({
      type: "anthropic_text",
      chunks: ["All set."],
      usage: { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 1100, cache_creation_input_tokens: 0 },
    });

    const turns = [
      { id: "t-1", text: "Let us start checking the workspace setup now." },
      { id: "t-2", text: "Please save a memory note about running tests on Ryzen." },
      { id: "t-3", text: "Please create a deploy-check skill for the release." },
      { id: "t-4", text: "What did we configure so far in this session?" },
      { id: "t-5", text: "Great, wrap up the session check please." },
    ];

    for (const t of turns) {
      const res = await h.auxBus.call<{ stop_reason: string }>("turn.run", {
        session_id: "s-c7",
        turn_id: t.id,
        text: t.text,
      });
      assert.equal(res.stop_reason, "end");
    }

    assert.equal(h.fake.upstreamRequests.length, 7);

    let prevPieces: Pieces | null = null;
    const headHashes = new Set<string>();
    for (let i = 0; i < h.fake.upstreamRequests.length; i++) {
      const body = h.fake.upstreamRequests[i]!.parsedBody;
      assert.ok(body, `request ${i} has parsedBody`);
      const pieces = requestPieces(body);
      if (prevPieces) {
        const div = divergedAt(prevPieces, pieces);
        if (div !== "none") {
          console.log(`prefix_divergence at request ${i}: ${div}`);
        }
        assert.equal(div, "none", `request ${i} diverged at ${div}`);
      }
      headHashes.add(headPrefixHash(pieces));
      prevPieces = pieces;
    }
    assert.equal(headHashes.size, 1, "model/tools/system prefix hash is identical across all 5 turns");

    const outcomes = () => h.fake.ledgerEvents.filter((e) => e.kind === "turn_outcome");
    await waitFor(() => outcomes().length >= turns.length);
    for (const t of turns) {
      const ev = outcomes().find((e) => (e.payload as TurnOutcomePayload).turn_id === t.id);
      assert.ok(ev, `turn_outcome present for ${t.id}`);
      const p = ev.payload as TurnOutcomePayload;
      assert.equal(typeof p.cache_hit, "number", `cache_hit is a number for ${t.id}`);
      const denom = p.tokens_in + p.cache_read;
      const expected = denom > 0 ? p.cache_read / denom : 0;
      assert.equal(p.cache_hit, expected, `cache_hit matches cache_read / (tokens_in + cache_read) for ${t.id}`);
    }

    console.log("MEMEVAL m3_prefix_stable=1");
  });

  test("C8: a profile edit (notes user add -> one owner.profile bus call) keeps the prefix hash; nothing written in the home", async () => {
    const profileCalls: unknown[] = [];
    const h = await createHarness((method, params) => {
      if (method !== "owner.profile") return undefined;
      profileCalls.push(params);
      return { text: "added an entry to the owner profile (30/4125 chars). The change shows in your prompt from the next session.", changed: true, chars: 30, limit: 4125 };
    });
    cleanups.push(() => h.cleanup());
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["Hi."], usage: { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 500 } });
    h.fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [{ id: "tc-user", name: "notes", input: { action: "add", file: "user", text: "Owner prefers short answers." } }],
      usage: { input_tokens: 120, output_tokens: 15, cache_read_input_tokens: 500, cache_creation_input_tokens: 0 },
    });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["Saved."], usage: { input_tokens: 140, output_tokens: 5, cache_read_input_tokens: 500, cache_creation_input_tokens: 0 } });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["Done."], usage: { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 700, cache_creation_input_tokens: 0 } });
    for (const t of [
      { id: "p-1", text: "Hello there, let us begin." },
      { id: "p-2", text: "Remember that I prefer short answers." },
      { id: "p-3", text: "Thanks, anything else to check?" },
    ]) {
      const res = await h.auxBus.call<{ stop_reason: string }>("turn.run", { session_id: "s-c8", turn_id: t.id, text: t.text });
      assert.equal(res.stop_reason, "end");
    }
    assert.deepEqual(profileCalls, [{ action: "add", text: "Owner prefers short answers." }]);
    assert.equal(existsSync(join(h.home, "notes", "USER.md")), false, "the agent writes no local USER.md");
    assert.equal(h.fake.upstreamRequests.length, 4);
    const hashes = new Set<string>();
    let prev: Pieces | null = null;
    for (const r of h.fake.upstreamRequests) {
      const pieces = requestPieces(r.parsedBody!);
      if (prev) assert.equal(divergedAt(prev, pieces), "none");
      hashes.add(headPrefixHash(pieces));
      prev = pieces;
    }
    assert.equal(hashes.size, 1, "prefix hash holds over a profile edit");
    const toolResult = JSON.stringify(h.fake.upstreamRequests[2]!.parsedBody);
    assert.match(toolResult, /added an entry to the owner profile/);
    console.log("MEMEVAL m4_profile_prefix_stable=1");
  });

  test("forced change prints the first piece that differs (tools / system / user)", () => {
    const base = {
      model: "claude-test",
      tools: [{ name: "read_file", description: "Read a file" }],
      system: [{ type: "text", text: "You are helpful.", cache_control: { type: "ephemeral" } }],
      messages: [
        { role: "user", content: "Hello" },
        { role: "assistant", content: "Hi there" },
      ],
    };
    const p0 = requestPieces(base);

    // Extending with a new user message + moving cache_control + wrapping text part is still "none".
    const extended = requestPieces({
      model: "claude-test",
      tools: [{ description: "Read a file", name: "read_file" }],
      system: [{ text: "You are helpful.", type: "text" }],
      messages: [
        { role: "user", content: [{ type: "text", text: "Hello" }], cache_control: { type: "ephemeral" } },
        { role: "assistant", content: "Hi there" },
        { role: "user", content: "Next question" },
      ],
    });
    assert.equal(divergedAt(p0, extended), "none");

    // Forced tools change
    const toolsChanged = divergedAt(
      p0,
      requestPieces({ ...base, tools: [{ name: "read_file", description: "Read a file" }, { name: "notes", description: "Notes" }] }),
    );
    console.log(`prefix_divergence forced tools change: ${toolsChanged}`);
    assert.equal(toolsChanged, "tools");

    // Forced system change
    const systemChanged = divergedAt(
      p0,
      requestPieces({ ...base, system: [{ type: "text", text: "You are a different agent." }] }),
    );
    console.log(`prefix_divergence forced system change: ${systemChanged}`);
    assert.equal(systemChanged, "system");

    // Forced user message change
    const userChanged = divergedAt(
      p0,
      requestPieces({
        ...base,
        messages: [
          { role: "user", content: "Changed first prompt" },
          { role: "assistant", content: "Hi there" },
        ],
      }),
    );
    console.log(`prefix_divergence forced user change: ${userChanged}`);
    assert.equal(userChanged, "user");

    // Truncated and unknown
    assert.equal(divergedAt(p0, requestPieces({ model: "claude-test", tools: base.tools, system: base.system, messages: [base.messages[0]!] })), "truncated");
    assert.equal(divergedAt(null, p0), "unknown");
  });
});
