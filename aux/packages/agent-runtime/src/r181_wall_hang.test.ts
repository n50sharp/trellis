// The wall time cap always ends a turn, and one reply's identical look-only calls run once.
// A turn of a minion chat once hung 12.5 min on stalled calls and its 600 s cap never ended it; every message
// the owner sent meanwhile was refused ("turn already running"). Now wall_s + a short grace finishes the turn (cap notice +
// turn_end) even when a call has not returned, and the session's next turn runs. Real runtime, fake core/upstream.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import type { PaneToolHost, PaneView } from "@trellis/tools";
import { connectBus } from "./bus.ts";
import { AgentRuntime, duplicateCallReason, sameCallEarlier } from "./loop.ts";
import { startFakeCoreAndUpstream } from "./test-harness.ts";
import type { AgentProfile, CatalogModel, TurnRunResult } from "./types.ts";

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

async function createHarness(wallGraceMs: number, paneHost?: PaneToolHost) {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-r181-ws-"));
  const stateDir = mkdtempSync(join(tmpdir(), "trellis-r181-state-"));
  writeFileSync(join(workspace, "f.txt"), "hello", "utf8");
  const fake = await startFakeCoreAndUpstream({ injectedApiKey: "***" });
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("test-agent", "launch-1"), connectBus(fake.coreEndpoint)]);
  const profile: AgentProfile = paneHost ? { ...PROFILE, toolsets: ["files", "pane"] } : PROFILE;
  auxBus.onHello(() => ({ profile, catalog: CATALOG }));
  const hello = await bus.request<{ profile: AgentProfile; catalog: CatalogModel[] }>("bus.hello", { agent: "test-agent", launch_id: "launch-1", version: "0.0.0" });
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
    wallGraceMs,
    ...(paneHost ? { paneHost } : {}),
  });
  return {
    fake,
    auxBus,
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

describe("R181: the wall time cap always ends the turn", () => {
  test("a call that never returns (it ignores the cap's abort): the turn ends at wall_s + grace with the cap notice and turn_end", async () => {
    const h = await createHarness(150);
    cleanups.push(() => h.cleanup());
    // memory.recall is asked before the model call and never answers (the aux side is stuck); busCall would wait its 10 s
    let recallCalls = 0;
    h.auxBus.onRequest((method) => {
      if (method === "memory.recall") {
        recallCalls++;
        return recallCalls === 1 ? new Promise(() => undefined) : { hits: [] };
      }
      throw Object.assign(new Error(`method not found: ${method}`), { code: "E_NOT_FOUND" });
    });
    // no model step is queued for this turn: it never reaches its model call
    const t0 = Date.now();
    const res = (await h.auxBus.call("turn.run", { session_id: "s-hang", turn_id: "t-1", text: "what is on the map right now?", wall_s: 0.2 })) as TurnRunResult;
    const took = Date.now() - t0;
    assert.equal(res.stop_reason, "wall_cap");
    assert.ok(took < 3000, `the turn ended at the cap, not when the stuck call gave up (took ${took} ms)`);
    const cap = h.fake.ledgerEvents.filter((e) => e.kind === "guard_notice" && e.turn_id === "t-1" && (e.payload as { kind?: string }).kind === "cap");
    assert.equal(cap.length, 1, "one cap notice");
    assert.match(String((cap[0]!.payload as { detail?: string }).detail), /wall time cap \(0\.2s\) reached/);
    assert.ok(
      h.auxBus.notifications.some((n) => n.method === "event" && n.params.turn_id === "t-1" && n.params.type === "turn_end" && (n.params.data as { stop_reason?: string }).stop_reason === "wall_cap"),
      "turn_end went out",
    );

    // the next message of the same chat runs (a fresh agent; the stuck call is left behind)
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["fine now"] });
    const next = (await h.auxBus.call("turn.run", { session_id: "s-hang", turn_id: "t-2", text: "and now? tell me again", wall_s: 30 })) as TurnRunResult;
    assert.equal(next.stop_reason, "end");
    assert.ok(
      h.auxBus.notifications.some((n) => n.method === "event" && n.params.turn_id === "t-2" && n.params.type === "message_end" && JSON.stringify(n.params.data).includes("fine now")),
      "the second turn answered",
    );
  });

  test("a stalled model call: the cap ends the turn (the call is aborted)", async () => {
    const h = await createHarness(150);
    cleanups.push(() => h.cleanup());
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["a", "b"], delayMs: 5000 });
    const t0 = Date.now();
    const res = (await h.auxBus.call("turn.run", { session_id: "s-stall", turn_id: "t-1", text: "slow model please", wall_s: 0.2 })) as TurnRunResult;
    assert.equal(res.stop_reason, "wall_cap");
    assert.ok(Date.now() - t0 < 3000, "ended at the cap");
  });
});

describe("R181: identical look-only calls in one reply run once", () => {
  test("two identical read_file calls in one reply: the second does not run and says so; different arguments both run", async () => {
    const h = await createHarness(150);
    cleanups.push(() => h.cleanup());
    h.fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [
        { id: "tc-a", name: "read_file", input: { path: "f.txt" } },
        { id: "tc-b", name: "read_file", input: { path: "f.txt" } },
        { id: "tc-c", name: "list_dir", input: { path: "." } },
      ],
    });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["read"] });
    const res = (await h.auxBus.call("turn.run", { session_id: "s-dup", turn_id: "t-1", text: "read f.txt" })) as TurnRunResult;
    assert.equal(res.stop_reason, "end");
    const results = h.fake.ledgerEvents.filter((e) => e.kind === "tool_result" && e.turn_id === "t-1").map((e) => e.payload as { tool_call_id: string; ok: boolean; content: unknown });
    const a = results.find((r) => r.tool_call_id === "tc-a")!;
    const b = results.find((r) => r.tool_call_id === "tc-b")!;
    const c = results.find((r) => r.tool_call_id === "tc-c")!;
    assert.equal(a.ok, true);
    assert.equal(c.ok, true);
    assert.equal(b.ok, false);
    assert.match(JSON.stringify(b.content), /Not run: the same read_file call with the same arguments is already in this reply \(call tc-a\)/);
  });

  test("sameCallEarlier: key order does not matter; acts (pane_act) are never folded; the first call is never a duplicate", () => {
    const reply = {
      content: [
        { type: "text", text: "looking" },
        { type: "toolCall", id: "1", name: "pane_snapshot", arguments: { pane_id: "x-1", full: true } },
        { type: "toolCall", id: "2", name: "pane_snapshot", arguments: { full: true, pane_id: "x-1" } },
        { type: "toolCall", id: "3", name: "pane_act", arguments: { pane_id: "x-1", kind: "click", ref: "e1" } },
        { type: "toolCall", id: "4", name: "pane_act", arguments: { pane_id: "x-1", kind: "click", ref: "e1" } },
        { type: "toolCall", id: "5", name: "pane_snapshot", arguments: { pane_id: "x-2" } },
      ],
    };
    assert.equal(sameCallEarlier(reply, { id: "1", name: "pane_snapshot", arguments: { pane_id: "x-1", full: true } }), undefined);
    assert.deepEqual(sameCallEarlier(reply, { id: "2", name: "pane_snapshot", arguments: { full: true, pane_id: "x-1" } }), { id: "1", name: "pane_snapshot" });
    assert.equal(sameCallEarlier(reply, { id: "4", name: "pane_act", arguments: { pane_id: "x-1", kind: "click", ref: "e1" } }), undefined);
    assert.equal(sameCallEarlier(reply, { id: "5", name: "pane_snapshot", arguments: { pane_id: "x-2" } }), undefined);
    assert.match(duplicateCallReason({ id: "1", name: "pane_snapshot" }), /^Not run: /);
  });

  // v1.3.6 k62q: the real Opus fault. Pane tools run one after another, so the first read has its result before the copy is asked.
  const pane = { pane_id: "p-1", app: "Test", url: "http://example.test", title: "Test", kind: "browser", lease: { state: "agent" as const, holder: "test-agent" } } as unknown as PaneView;
  const PAGE = "Colour\n- option Blue\n- option Red";
  const paneHost = (): PaneToolHost => ({
    open: async () => ({ pane }),
    snapshot: async () => ({ text: PAGE, url: "http://example.test", title: "Test" }),
    act: async () => ({ ok: true, step: 1, kind: "click", summary: "ok" }),
    yieldLease: async () => ({ state: "paused", holder: "test-agent" }),
    canvasShow: async (pane_id, _agentId, canvas) => ({ pane_id, canvas }),
    list: async () => [pane],
  });
  const lookCall = (id: string) => ({ id, name: "pane_snapshot", input: { pane_id: "p-1" } });
  const finalText = (h: Awaited<ReturnType<typeof createHarness>>, turnId: string): string => {
    const ev = h.fake.ledgerEvents.filter((e) => e.kind === "assistant_msg" && e.turn_id === turnId).at(-1);
    return ((ev?.payload as { content?: Array<{ text?: string }> } | undefined)?.content ?? []).map((b) => b.text ?? "").join("");
  };

  test("k62q: three identical pane_snapshot calls in one reply all return the first call's result text, and the turn goes on", async () => {
    const h = await createHarness(150, paneHost());
    cleanups.push(() => h.cleanup());
    h.fake.enqueueStep({ type: "anthropic_tool_calls", calls: [lookCall("tc-a"), lookCall("tc-b"), lookCall("tc-c")] });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["page read"] });
    const res = (await h.auxBus.call("turn.run", { session_id: "s-k62q", turn_id: "t-1", text: "read the page" })) as TurnRunResult;
    assert.equal(res.stop_reason, "end");
    assert.ok(finalText(h, "t-1").includes("page read"), finalText(h, "t-1"));
    const results = h.fake.ledgerEvents.filter((e) => e.kind === "tool_result" && e.turn_id === "t-1").map((e) => e.payload as { tool_call_id: string; content: unknown });
    const text = (id: string) => JSON.stringify(results.find((r) => r.tool_call_id === id)?.content);
    assert.match(text("tc-a"), /Blue/);
    assert.equal(text("tc-b"), text("tc-a"));
    assert.equal(text("tc-c"), text("tc-a"));
  });

  test("k62q: the same pane_snapshot over and over across replies still ends the turn with the repeat message", async () => {
    const h = await createHarness(150, paneHost());
    cleanups.push(() => h.cleanup());
    for (let i = 1; i <= 7; i++) h.fake.enqueueStep({ type: "anthropic_tool_calls", calls: [lookCall(`tc-${i}`)] });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["must not reach"] });
    const res = (await h.auxBus.call("turn.run", { session_id: "s-k62q-loop", turn_id: "t-1", text: "read the page" })) as TurnRunResult;
    assert.equal(res.stop_reason, "end");
    assert.equal(h.fake.upstreamRequests.length, 7);
    assert.ok(finalText(h, "t-1").includes("I could not read the page six times"), finalText(h, "t-1"));
  });
});
