// B2 (card t_e2ac88e6): the post-turn review. Fake model, real skill tools.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { SkillStore, skillTools } from "@trellis/skills";
import {
  ReviewScheduler,
  buildReviewPrompt,
  failedThenFixed,
  looksLikeCorrection,
  reviewReason,
  runReview,
  type ReviewTool,
  type TurnDigest,
} from "./review.ts";
import type { LaneChatFn } from "./lane.ts";
import { resolveProfile } from "./profile.ts";

const digest = (o: Partial<TurnDigest> = {}): TurnDigest => ({
  userText: "deploy the thing",
  assistantText: "done",
  tools: [],
  steers: [],
  stopReason: "end",
  ...o,
});
const calls = (n: number, ok = true) => Array.from({ length: n }, (_, i) => ({ name: `t${i}`, ok, args: "" }));

test("reviewReason: qualifying turns and trivial ones", () => {
  assert.equal(reviewReason(digest()), null, "no tools, no correction");
  assert.equal(reviewReason(digest({ tools: calls(2) })), null, "two tool calls is trivial");
  assert.match(reviewReason(digest({ tools: calls(3) }))!, /3 tool calls/);
  assert.equal(reviewReason(digest({ tools: calls(3) }), 5), null, "profile threshold");
  const fixed = [{ name: "terminal", ok: false, args: "" }, { name: "terminal", ok: true, args: "" }];
  assert.ok(failedThenFixed(fixed));
  assert.match(reviewReason(digest({ tools: fixed }))!, /fixed/);
  assert.equal(reviewReason(digest({ tools: [{ name: "terminal", ok: false, args: "" }] })), null, "a failure nobody fixed");
  assert.match(reviewReason(digest({ steers: ["no, use pnpm not npm"] }))!, /correction/);
  assert.match(reviewReason(digest({ userText: "Actually, tabs not spaces" }))!, /correction/);
  assert.equal(reviewReason(digest({ tools: calls(9), stopReason: "cancelled" })), null);
  assert.ok(!looksLikeCorrection("notes on the deploy"));
});

function fakeChat(script: Array<AssistantMessage["content"]>, seen: unknown[] = []): LaneChatFn {
  let i = 0;
  return async (req) => {
    seen.push(req.messages.length);
    const content = script[Math.min(i++, script.length - 1)]!;
    return {
      model: "fake",
      message: { role: "assistant", content, api: "anthropic-messages", provider: "x", model: "fake", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: 0 } as AssistantMessage,
    };
  };
}
const tc = (id: string, name: string, args: Record<string, unknown>) => ({ type: "toolCall" as const, id, name, arguments: args });

function realTools(store: SkillStore, memory: string[]): Map<string, ReviewTool> {
  const m = new Map<string, ReviewTool>();
  for (const t of skillTools(store)) {
    m.set(t.name, {
      declaration: { name: t.name, description: t.description, parameters: t.schema as never },
      run: async (a) => {
        try {
          return { text: (await t.run(a as never, { sessionId: "s", agentId: "a" } as never)).text, isError: false };
        } catch (e) {
          return { text: (e as Error).message, isError: true };
        }
      },
    });
  }
  m.set("remember", {
    declaration: { name: "remember", description: "", parameters: {} as never },
    run: async (a) => (memory.push(String(a.text)), { text: "remembered as m1", isError: false }),
  });
  return m;
}

test("runReview writes a memory and a skill through the tools; the skill lands in the shared folder and is audited", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "rv-home-"));
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), "rv-shared-"));
  try {
    const ledger: Array<{ kind: string; payload: Record<string, unknown> }> = [];
    const store = new SkillStore({ home, sharedDir: shared, append: async (e) => (ledger.push(...(e as never)), []) });
    const memory: string[] = [];
    const skillMd = "---\nname: deploy-thing\ndescription: Deploy the thing safely\n---\n1. build\n2. push\n";
    const chat = fakeChat([
      [tc("1", "remember", { text: "The owner deploys with pnpm, never npm." }), tc("2", "skill_manage", { action: "create", name: "deploy-thing", content: skillMd })],
      [{ type: "text", text: "saved" }],
    ]);
    const r = await runReview({ chat, tools: realTools(store, memory), digest: digest({ tools: calls(4) }), reason: "4 tool calls", signal: new AbortController().signal });
    assert.equal(r.error, undefined);
    assert.equal(r.rounds, 2);
    assert.deepEqual(memory, ["The owner deploys with pnpm, never npm."]);
    assert.deepEqual(r.writes.map((w) => `${w.tool}:${w.ok}`), ["remember:true", "skill_manage:true"]);
    assert.ok(fs.existsSync(path.join(shared, "deploy-thing", "SKILL.md")), "skill in the shared folder");
    assert.ok(ledger.some((e) => e.kind === "skill_write" && e.payload.skill === "deploy-thing"), "every write is ledgered");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(shared, { recursive: true, force: true });
  }
});

test("runReview: an unknown tool and a failing tool become tool results, a failing model returns an error, nothing throws", async () => {
  const tools = new Map<string, ReviewTool>([["remember", { declaration: { name: "remember", description: "", parameters: {} as never }, run: async () => { throw new Error("bus down"); } }]]);
  const chat = fakeChat([[tc("1", "bash", {}), tc("2", "remember", { text: "x" })], [{ type: "text", text: "ok" }]]);
  const r = await runReview({ chat, tools, digest: digest(), reason: "r", signal: new AbortController().signal });
  assert.equal(r.error, undefined);
  assert.deepEqual(r.writes.map((w) => `${w.tool}:${w.ok}`), ["remember:false"]);
  const bad = await runReview({ chat: async () => { throw new Error("lane failed"); }, tools, digest: digest(), reason: "r", signal: new AbortController().signal });
  assert.match(bad.error!, /lane failed/);
});

test("runReview stops after the round limit", async () => {
  const tools = new Map<string, ReviewTool>([["recall", { declaration: { name: "recall", description: "", parameters: {} as never }, run: async () => ({ text: "none", isError: false }) }]]);
  const r = await runReview({ chat: fakeChat([[tc("1", "recall", { query: "x" })]]), tools, digest: digest(), reason: "r", signal: new AbortController().signal, maxRounds: 3 });
  assert.equal(r.rounds, 3);
});

test("scheduler: starts after a qualifying turn, skips a trivial one, skips while busy, can be switched off, never blocks", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const started: string[] = [];
  const done: string[] = [];
  let enabled = true;
  const s = new ReviewScheduler({
    enabled: () => enabled,
    minToolCalls: () => 3,
    run: async (_d, reason) => {
      started.push(reason);
      await gate;
      return { rounds: 1, writes: [] };
    },
    onDone: (_r, reason) => done.push(reason),
  });
  assert.equal(s.maybeStart(digest()), "trivial");
  assert.equal(started.length, 0);
  assert.equal(s.maybeStart(digest({ tools: calls(3) })), "started");
  assert.equal(started.length, 0, "maybeStart returned before the review began: the turn result is not delayed");
  assert.equal(s.running, true);
  assert.equal(s.maybeStart(digest({ tools: calls(5) })), "busy");
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(started, ["3 tool calls"]);
  release();
  await s.idle();
  assert.deepEqual(done, ["3 tool calls"]);
  assert.equal(s.running, false);
  enabled = false;
  assert.equal(s.maybeStart(digest({ tools: calls(9) })), "disabled");
});

test("scheduler survives a review that throws", async () => {
  const errs: unknown[] = [];
  const s = new ReviewScheduler({ enabled: () => true, minToolCalls: () => 1, run: async () => { throw new Error("boom"); }, onDone: (_r, _c, e) => e && errs.push(e) });
  assert.equal(s.maybeStart(digest({ tools: calls(1) })), "started");
  await s.idle();
  assert.equal(errs.length, 1);
  assert.equal(s.maybeStart(digest({ tools: calls(1) })), "started", "a new review can start afterwards");
  await s.idle();
});

test("profile [learning]: on by default, switchable off; the prompt carries the digest", () => {
  assert.deepEqual(resolveProfile({ model: "m" }).learning, { review: true, min_tool_calls: 3, curator: true });
  assert.equal(resolveProfile({ model: "m", learning: { review: false, min_tool_calls: 6 } }).learning.review, false);
  assert.equal(resolveProfile({ model: "m", learning: { min_tool_calls: 6 } }).learning.min_tool_calls, 6);
  const p = buildReviewPrompt(digest({ tools: [{ name: "terminal", ok: false, args: "ls" }], steers: ["no, other dir"] }), "why");
  assert.match(p, /terminal FAILED ls/);
  assert.match(p, /no, other dir/);
});
