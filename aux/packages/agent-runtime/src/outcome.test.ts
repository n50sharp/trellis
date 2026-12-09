// C4 (Kheira v1.1.0, M2, docs/78-v110-design.md sections 1 M2, 2 C4, 6.1): the outcome record of every turn.
// Pure functions first (result mapping, usage sum, owner signal, review gate, skills_used), then the real runtime with a
// fake core/upstream: one turn_outcome per turn, appended after turn_end and never before it.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import type { TurnOutcomePayload } from "../../aux-sdk/src/types.ts";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import {
  BACKGROUND_AGENT_ID,
  GOAL_MAX_CHARS,
  buildTurnOutcome,
  goalOf,
  ownerSignalOf,
  ownerSignalUpdate,
  replyIsUndelivered,
  resultOf,
  skillsUsed,
  sumUsage,
  textSkillRuns,
  type OutcomeInput,
} from "./outcome.ts";
import { startFakeCoreAndUpstream } from "./test-harness.ts";
import type { AgentProfile, CatalogModel, TurnStopReason } from "./types.ts";
import type { UsageEventPayload } from "./usage.ts";

function usage(input: number, output: number, cacheRead: number, cacheWrite: number, cost: number, lane: UsageEventPayload["lane"] = "main"): UsageEventPayload {
  return { provider: "anthropic", model: "m", lane, input, output, cache_read: cacheRead, cache_write: cacheWrite, cost, billed: true };
}

function input(over: Partial<OutcomeInput> = {}): OutcomeInput {
  return {
    turnId: "t-1",
    sessionId: "s-1",
    agentId: "overlord",
    userText: "please tidy the notes folder",
    stopReason: "end",
    tools: [],
    steers: [],
    assistantText: "Done.",
    usage: [],
    recallIds: [],
    toolCalls: [],
    scheduled: false,
    ms: 12,
    ...over,
  };
}

describe("C4 outcome.ts pure functions", () => {
  test("each stop reason maps to a result", () => {
    const want: Record<TurnStopReason, string> = {
      end: "done",
      error: "failed",
      cancelled: "stopped",
      tool_cap: "capped",
      turn_cap: "capped",
      token_cap: "capped",
      wall_cap: "capped",
      clarify: "asked",
    };
    for (const [stop, result] of Object.entries(want)) assert.equal(resultOf(stop as TurnStopReason), result, stop);
    assert.equal(buildTurnOutcome(input({ stopReason: "wall_cap" })).result, "capped");
  });

  test("cost and tokens equal the sum of the turn's usage events (main and compaction lanes)", () => {
    const calls = [usage(1200, 40, 300, 50, 0.0123), usage(900, 10, 2100, 0, 0.0042), usage(400, 90, 0, 0, 0.0007, "compaction")];
    const s = sumUsage(calls);
    assert.equal(s.tokens_in, 1200 + 900 + 400);
    assert.equal(s.tokens_out, 40 + 10 + 90);
    assert.equal(s.cache_read, 300 + 2100);
    assert.equal(s.cache_write, 50);
    assert.equal(s.cost_usd, 0.0123 + 0.0042 + 0.0007);
    assert.equal(s.cache_hit, (300 + 2100) / (1200 + 900 + 400 + 300 + 2100));
    const o = buildTurnOutcome(input({ usage: calls }));
    assert.equal(o.cost_usd, s.cost_usd);
    assert.equal(o.tokens_in, s.tokens_in);
    assert.equal(o.tokens_out, s.tokens_out);
    assert.equal(sumUsage([]).cache_hit, 0, "no tokens: cache_hit 0, never NaN");
  });

  test("steps and tools_failed come from the turn's tool calls", () => {
    const o = buildTurnOutcome(
      input({ tools: [{ name: "read_file", ok: false, args: "" }, { name: "read_file", ok: true, args: "" }, { name: "list_dir", ok: false, args: "" }] }),
    );
    assert.equal(o.steps, 3);
    assert.equal(o.tools_failed, 2);
    assert.equal(o.review, "3 tool calls", "review = reviewReason(digest)");
  });

  test("a correction or thanks in the next owner message gives the late owner_signal through the pure function", () => {
    assert.equal(ownerSignalOf("no, that's the wrong folder"), "correction");
    assert.equal(ownerSignalOf("Actually, use the other one"), "correction");
    assert.equal(ownerSignalOf("thanks!"), "thanks");
    assert.equal(ownerSignalOf("Thank you, perfect"), "thanks");
    assert.equal(ownerSignalOf("now do the photos folder"), "none");

    const prev = buildTurnOutcome(input({ tools: [{ name: "a", ok: true, args: "" }, { name: "b", ok: true, args: "" }, { name: "c", ok: true, args: "" }] }));
    assert.equal(prev.owner_signal, "none");
    const up = ownerSignalUpdate(prev, "no, I said the notes folder");
    assert.ok(up);
    assert.equal(up.update, true);
    assert.equal(up.owner_signal, "correction");
    assert.equal(up.turn_id, prev.turn_id);
    assert.equal(up.cost_usd, prev.cost_usd);
    assert.equal(up.review, undefined, "an update never asks for a second review");
    assert.equal(ownerSignalUpdate(prev, "ok what next"), null, "a plain next message adds no record");
    assert.equal(ownerSignalUpdate({ ...up }, "thanks"), null, "a turn already signalled is not signalled again");
  });

  test("a background turn and a silent scheduled run have review unset (they never feed memory)", () => {
    const busy = { tools: [{ name: "a", ok: true, args: "" }, { name: "b", ok: true, args: "" }, { name: "c", ok: true, args: "" }] };
    assert.equal(buildTurnOutcome(input(busy)).review, "3 tool calls");
    assert.equal(buildTurnOutcome(input({ ...busy, agentId: BACKGROUND_AGENT_ID })).review, undefined);
    for (const reply of ["", "   ", "[SILENT]", "`[SILENT]`", "[SILENT] No changes detected", "(No response generated)"]) {
      assert.equal(replyIsUndelivered(reply), true, JSON.stringify(reply));
      assert.equal(buildTurnOutcome(input({ ...busy, scheduled: true, assistantText: reply })).review, undefined, JSON.stringify(reply));
    }
    assert.equal(replyIsUndelivered("Backups ran: 3 new files"), false);
    assert.equal(replyIsUndelivered("the word [SILENT] inside a longer sentence is still a reply"), false);
    assert.equal(buildTurnOutcome(input({ ...busy, scheduled: true, assistantText: "Backups ran: 3 new files" })).review, "3 tool calls");
    // an owner chat turn with an empty reply is not a scheduled run: review stays as the digest says
    assert.equal(buildTurnOutcome(input({ ...busy, assistantText: "" })).review, "3 tool calls");
  });

  test("an index-only skill is not in skills_used; skill_view that worked and /skill are", () => {
    // the skill index in the prompt offered "deploy", "backup" and "tidy": only what was really opened counts
    const calls = [
      { tool: "skills_list", args: {}, ok: true },
      { tool: "skill_view", args: { name: "backup" }, ok: true },
      { tool: "skill_view", args: { name: "deploy" }, ok: false },
      { tool: "skill_view", args: { name: "backup", file: "references/x.md" }, ok: true },
      { tool: "read_file", args: { name: "tidy" }, ok: true },
    ];
    assert.deepEqual(skillsUsed(undefined, calls), ["backup"]);
    assert.deepEqual(skillsUsed("tidy", calls), ["tidy", "backup"]);
    assert.deepEqual(buildTurnOutcome(input({ slashSkill: "tidy", toolCalls: calls })).skills_used, ["tidy", "backup"]);
  });

  test("goal is the masked head of the owner text (300 chars) and recall_ids, mission and ms are kept", () => {
    const key = "sk-ant-api03-" + "A".repeat(40);
    const g = goalOf(`use key ${key} to call the api`);
    assert.ok(!g.includes(key), g);
    assert.ok(g.includes("[REDACTED]"), g);
    assert.equal(goalOf("x".repeat(1000)).length, GOAL_MAX_CHARS);
    const o = buildTurnOutcome(input({ recallIds: ["item:1", "event:2"], mission: { mission_id: "m-1", task_id: "t-9" }, ms: 345 }));
    assert.deepEqual(o.recall_ids, ["item:1", "event:2"]);
    assert.equal(o.mission_id, "m-1");
    assert.equal(o.task_id, "t-9");
    assert.equal(o.ms, 345);
    assert.equal(o.agent_id, "overlord");
    assert.equal(o.session_id, "s-1");
    assert.equal(o.turn_id, "t-1");
    const plain = buildTurnOutcome(input());
    assert.equal("mission_id" in plain, false, "no mission: no mission_id key");
    assert.equal("update" in plain, false);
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

const PROFILE: AgentProfile = {
  persona: "You are a helpful test agent.",
  role: "worker",
  model: "claude-test",
  toolsets: ["files"],
  caps: { turns: 10, tool_calls: 20, input_tokens: 1_000_000, wall_s: 600 },
};

async function createHarness() {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-c4-ws-"));
  const stateDir = mkdtempSync(join(tmpdir(), "trellis-c4-state-"));
  writeFileSync(join(workspace, "f.txt"), "hello", "utf8");
  const fake = await startFakeCoreAndUpstream({ injectedApiKey: "***" });
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("test-agent", "launch-1"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile: PROFILE, catalog: CATALOG }));
  const hello = await bus.request<{ profile: AgentProfile; catalog: CatalogModel[] }>("bus.hello", { agent: "test-agent", launch_id: "launch-1", version: "0.0.0" });
  // the order things leave the runtime: its bus notify (turn_end) and its ledger append (turn_outcome)
  const sent: string[] = [];
  const notify = bus.notify.bind(bus);
  bus.notify = (method: string, params: unknown) => {
    const p = params as { type?: string; turn_id?: string };
    if (method === "event" && p.type === "turn_end") sent.push(`turn_end:${p.turn_id}`);
    notify(method, params);
  };
  const append = core.ledgerAppend.bind(core);
  core.ledgerAppend = ((...args: Parameters<typeof append>) => {
    type Ev = { kind: string; turn_id?: string | null };
    const first = args[0] as unknown as readonly Ev[] | { events: readonly Ev[] };
    for (const e of Array.isArray(first) ? (first as readonly Ev[]) : (first as { events: readonly Ev[] }).events) {
      if (e.kind === "turn_outcome") sent.push(`turn_outcome:${e.turn_id}`);
    }
    return append(...args);
  }) as typeof core.ledgerAppend;
  auxBus.onRequest((method) => {
    if (method === "memory.recall") return { hits: [{ ref: "item:42", text: "the notes live in ./notes", provider: "builtin" }] };
    throw Object.assign(new Error(`method not found: ${method}`), { code: "E_NOT_FOUND" });
  });
  const runtime = new AgentRuntime({
    agentId: "test-agent",
    workspace,
    home: stateDir,
    stateDir,
    coreEndpoint: fake.coreEndpoint,
    core,
    bus,
    profile: hello.profile,
    catalog: hello.catalog,
  });
  return {
    fake,
    auxBus,
    sent,
    async cleanup() {
      await runtime.close();
      await bus.close();
      await auxBus.close();
      core.close();
      await fake.close();
      rmSync(workspace, { recursive: true, force: true });
      rmSync(stateDir, { recursive: true, force: true });
    },
  };
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function waitFor(pred: () => boolean, ms = 3000): Promise<void> {
  const until = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > until) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("C4 turn_outcome in the real runtime", () => {
  test("every turn gets one turn_outcome after turn_end; its cost and tokens equal the turn's usage events", async () => {
    const h = await createHarness();
    cleanups.push(() => h.cleanup());
    const turns = [
      { id: "t-1", text: "what files are in the workspace folder right now?" },
      { id: "t-2", text: "read f.txt and tell me what it says please" },
      { id: "t-3", text: "thanks, that is all for now about the files here" },
    ];
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["Only f.txt."], usage: { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 40, cache_creation_input_tokens: 0 } });
    h.fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [{ id: "tc-1", name: "read_file", input: { path: "f.txt" } }],
      usage: { input_tokens: 200, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 10 },
    });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["It says hello."], usage: { input_tokens: 250, output_tokens: 6, cache_read_input_tokens: 150, cache_creation_input_tokens: 0 } });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["You are welcome."], usage: { input_tokens: 90, output_tokens: 4 } });

    for (const t of turns) await h.auxBus.call("turn.run", { session_id: "s-c4", turn_id: t.id, text: t.text });

    const outcomes = () => h.fake.ledgerEvents.filter((e) => e.kind === "turn_outcome");
    await waitFor(() => outcomes().length >= turns.length);
    let covered = 0;
    let exact = 0;
    for (const t of turns) {
      const mine = outcomes().filter((e) => (e.payload as TurnOutcomePayload).turn_id === t.id);
      assert.equal(mine.length, 1, `one turn_outcome for ${t.id}`);
      const ev = mine[0]!;
      const p = ev.payload as TurnOutcomePayload;
      covered++;
      assert.equal(ev.turn_id, t.id);
      assert.equal(ev.session_id, "s-c4");
      assert.equal(p.session_id, "s-c4");
      assert.equal(p.agent_id, "test-agent");
      assert.equal(p.result, "done");
      assert.deepEqual(p.recall_ids, ["item:42"]);
      assert.equal(p.owner_signal, "none");
      assert.ok(p.ms >= 0);
      // the turn's usage events, read back from the ledger
      const used = h.fake.ledgerEvents.filter((e) => e.kind === "usage" && e.turn_id === t.id).map((e) => e.payload as UsageEventPayload);
      assert.ok(used.length > 0);
      const s = sumUsage(used);
      assert.equal(p.cost_usd, s.cost_usd);
      assert.equal(p.tokens_in, s.tokens_in);
      assert.equal(p.tokens_out, s.tokens_out);
      assert.equal(p.cache_read, s.cache_read);
      assert.equal(p.cache_write, s.cache_write);
      if (p.cost_usd === s.cost_usd) exact++;
      // appended after turn_end was sent (the order the runtime sent them; the two travel on different sockets) and the
      // last record of the turn in the ledger
      const endIdx = h.sent.indexOf(`turn_end:${t.id}`);
      const outIdx = h.sent.indexOf(`turn_outcome:${t.id}`);
      assert.ok(endIdx >= 0 && outIdx > endIdx, `turn_outcome of ${t.id} sent after turn_end: ${h.sent.join(", ")}`);
      const lastOfTurn = Math.max(...h.fake.ledgerEvents.filter((e) => e.turn_id === t.id && e.kind !== "turn_outcome").map((e) => e.seq));
      assert.ok(ev.seq > lastOfTurn, `turn_outcome of ${t.id} is the turn's last ledger record`);
    }
    const two = outcomes().find((e) => (e.payload as TurnOutcomePayload).turn_id === "t-2")!.payload as TurnOutcomePayload;
    assert.equal(two.steps, 1);
    assert.equal(two.tools_failed, 0);
    assert.equal(two.tokens_in, 450);
    assert.equal(two.cache_read, 150);
    console.log(`MEMEVAL m2_outcome_coverage=${(covered / turns.length).toFixed(2)} m2_outcome_cost_exact=${(exact / turns.length).toFixed(2)} turns=${turns.length}`);
  });
});

// C13 (docs/78-v110-design.md 5.1 'Hooks'): a text skill (SKILL.md read with skill_view or /skill) used in a turn leaves one
// skill_run {skill_kind: text, via: turn} per skill. A weak signal: worked = done and no correction; failed = failed or a correction.
describe("C13 text skill runs", () => {
  const used = (stopReason: TurnStopReason) =>
    buildTurnOutcome(
      input({
        stopReason,
        slashSkill: "deploy-notes",
        toolCalls: [
          { tool: "skill_view", args: { name: "release-check" }, ok: true },
          { tool: "skill_view", args: { name: "never-opened" }, ok: false },
        ],
      }),
    );

  test("a text skill of a failed turn writes skill_kind text, via turn, result failed: one per skill used", () => {
    const runs = textSkillRuns(used("error"), { model: "glm-5", machine: "node-a", at: "2026-12-09T10:00:00.000Z" });
    assert.deepEqual(
      runs.map((r) => [r.skill, r.skill_kind, r.via, r.result]),
      [
        ["deploy-notes", "text", "turn", "failed"],
        ["release-check", "text", "turn", "failed"],
      ],
    );
    for (const r of runs) {
      assert.equal(r.turn_id, "t-1");
      assert.equal(r.model, "glm-5");
      assert.equal(r.machine, "node-a");
      assert.equal(r.agent_id, "overlord");
      assert.equal(r.at, "2026-12-09T10:00:00.000Z");
      assert.match(r.fp ?? "", /^[0-9a-f]{12}$/);
    }
    // one record per turn and skill: the same turn gives the same run ids (a ledger rebuild never doubles them)
    assert.deepEqual(textSkillRuns(used("error")).map((r) => r.run_id), runs.map((r) => r.run_id));
    assert.equal(new Set(runs.map((r) => r.run_id)).size, 2);
  });

  test("a done turn writes worked (no fp); a stopped or capped turn says nothing either way (untested); no skill, no record", () => {
    assert.deepEqual(textSkillRuns(used("end")).map((r) => [r.result, r.fp]), [["worked", ""], ["worked", ""]]);
    assert.deepEqual(textSkillRuns(used("cancelled")).map((r) => r.result), ["untested", "untested"]);
    assert.deepEqual(textSkillRuns(used("tool_cap")).map((r) => r.result), ["untested", "untested"]);
    assert.deepEqual(textSkillRuns(buildTurnOutcome(input())), []);
  });

  test("the owner's correction (the late update) turns a done turn's text skills into failed runs; thanks writes nothing new", () => {
    const first = used("end");
    const corrected = ownerSignalUpdate(first, "no, that is wrong, the release goes out on Friday")!;
    const runs = textSkillRuns(corrected);
    assert.deepEqual(runs.map((r) => [r.skill, r.result]), [["deploy-notes", "failed"], ["release-check", "failed"]]);
    assert.notDeepEqual(runs.map((r) => r.run_id), textSkillRuns(first).map((r) => r.run_id));
    assert.deepEqual(textSkillRuns(ownerSignalUpdate(first, "thanks!")!), []);
  });

  test("a text skill run stores no goal or reply text", () => {
    const o = buildTurnOutcome(input({ stopReason: "error", userText: "deploy with key hunter2-secret-words", slashSkill: "deploy-notes" }));
    const runs = textSkillRuns(o);
    assert.equal(runs.length, 1);
    assert.ok(!JSON.stringify(runs).includes("hunter2"));
  });
});
