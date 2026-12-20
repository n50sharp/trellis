// v1.2.0 N11 (research/v1.2/03-thermo-nuclear.md item 18): why a turn stopped is one TurnStop value (turn_stop.ts).
// These cases pin what the old code did with its eight flags: for every pair of stop causes in one turn, in either order,
// the stop reason, the closing text, the guard notice and the error event are those of the stronger cause, in the order
// budget > cap > denial > vision > error > cancelled > clarify. Real runtime, fake core; finalizeTurn is driven directly.
// The table below passed on the old code first (commit aca04a54, the causes set through the old flags), unchanged since.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test, type TestContext } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import { ToolError, type PaneActView, type PaneToolHost, type PaneView } from "@trellis/tools";
import { connectBus } from "./bus.ts";
import { keepGoingLine } from "./carry_on.ts";
import { DenialBreaker, denialBreakerMessage } from "./denial.ts";
import { AgentRuntime } from "./loop.ts";
import { RPC_UNHANDLED, startFakeCoreAndUpstream } from "./test-harness.ts";
import { STALL_STOP_TEXT, stopPlan, stopTurn, type TurnStop } from "./turn_stop.ts";
import { exploreMark, type AgentProfile, type CatalogModel, type TurnRunResult } from "./types.ts";
import { emptyTurnUsage } from "./usage.ts";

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

const BUDGET_LINE = "The daily budget is used up. Raise it with trellis budget set.";
const CAP_DETAIL = "input_tokens cap (10) reached (used 12)";
const CLARIFY = "Which one?\n1. a\n2. b";
const VISION_STOP_TEXT =
  "I stopped looking at the screen because no model is set up to look at pictures, or the model refused the picture (its own error is above). Check the model on the Welcome page / models list if you want me to look at pages.";

type Cause = "budget" | "cap" | "denial" | "vision" | "error" | "cancelled" | "clarify";
const CAUSES: Cause[] = ["budget", "cap", "denial", "vision", "error", "cancelled", "clarify"];

interface Seen {
  stop_reason: string;
  texts: string[];
  guards: string[];
  errors: string[];
}

/** What the old finalizeTurn did for a turn whose strongest cause is `c`. */
const EXPECTED: Record<Cause | "none", Seen> = {
  budget: { stop_reason: "error", texts: [BUDGET_LINE], guards: ["budget"], errors: ["E_CAP_REACHED"] },
  cap: {
    stop_reason: "token_cap",
    texts: [`Stopped: reached token_cap (${CAP_DETAIL}). Send a follow-up message to continue or raise the cap in the agent profile.`],
    guards: ["cap"],
    errors: [],
  },
  denial: { stop_reason: "end", texts: [denialBreakerMessage(3)], guards: [], errors: [] },
  vision: { stop_reason: "end", texts: [VISION_STOP_TEXT], guards: [], errors: [] },
  error: { stop_reason: "error", texts: [], guards: [], errors: ["E_UPSTREAM"] },
  cancelled: { stop_reason: "cancelled", texts: [], guards: [], errors: [] },
  clarify: { stop_reason: "clarify", texts: [CLARIFY], guards: [], errors: [] },
  none: { stop_reason: "end", texts: [], guards: [], errors: [] },
};

type Turn = Record<string, unknown>;

/** One cause, as the code that notices it records it. */
function apply(turn: Turn, c: Cause, o: { fresh?: boolean; reason?: "token_cap" | "tool_cap" } = {}): void {
  const stop: TurnStop =
    c === "budget"
      ? { kind: "budget", period: "day", budget: { spent_usd: 5, limit_usd: 5 }, line: BUDGET_LINE, fresh: o.fresh ?? true }
      : c === "cap"
        ? { kind: "cap", reason: o.reason ?? "token_cap", detail: CAP_DETAIL }
        : c === "denial"
          ? { kind: "denial", limit: 3 }
          : c === "error"
            ? { kind: "error", error: { code: "E_UPSTREAM", class: "retry", message: "boom", hint: "try later" } }
            : c === "clarify"
              ? { kind: "clarify", text: CLARIFY }
              : { kind: c };
  stopTurn(turn as { stop?: TurnStop }, stop);
}

let rt: AgentRuntime;
let cleanup: () => Promise<void>;
const sent: Array<{ type: string; data: Record<string, unknown> }> = [];
let n = 0;

before(async () => {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-n11-ws-"));
  const stateDir = mkdtempSync(join(tmpdir(), "trellis-n11-state-"));
  const fake = await startFakeCoreAndUpstream({ injectedApiKey: "sk-test-secret" });
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("test-agent", "launch-1"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile: PROFILE, catalog: CATALOG }));
  await bus.request("bus.hello", { agent: "test-agent", launch_id: "launch-1", version: "0.0.0" });
  const notify = bus.notify.bind(bus);
  bus.notify = ((method: string, params: Record<string, unknown>) => {
    if (method === "event") sent.push({ type: String(params.type), data: params.data as Record<string, unknown> });
    return notify(method, params);
  }) as typeof bus.notify;
  rt = new AgentRuntime({ agentId: "test-agent", workspace, home: stateDir, stateDir, coreEndpoint: fake.coreEndpoint, core, bus, profile: PROFILE, catalog: CATALOG });
  await rt.warmSession({ session_id: "s-n11" });
  cleanup = async () => {
    await rt.close();
    await bus.close();
    await auxBus.close();
    core.close();
    await fake.close();
    rmSync(workspace, { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true });
  };
});
after(async () => cleanup());

/** A turn as runTurn builds it, with nothing set yet that says why it stops. */
function bareTurn(over: Turn = {}): Turn {
  n++;
  return {
    turnId: `t-n11-${n}`,
    sessionId: "s-n11",
    startedAt: Date.now(),
    effectiveModel: CATALOG[0],
    turnUsage: emptyTurnUsage(),
    ownerChat: false,
    ask: "",
    toolCallsStarted: 0,
    unattended: false,
    userText: "do it",
    digestTools: [],
    steers: [],
    recallIds: [],
    skillViews: [],
    denials: new DenialBreaker(3),
    ...over,
  };
}

async function finalize(turn: Turn): Promise<Seen> {
  sent.length = 0;
  const priv = rt as unknown as { sessions: Map<string, unknown>; finalizeTurn(s: unknown, t: unknown): Promise<TurnRunResult> };
  const res = await priv.finalizeTurn(priv.sessions.get("s-n11"), turn);
  const ofType = (t: string) => sent.filter((e) => e.type === t).map((e) => e.data);
  const end = ofType("turn_end");
  assert.equal(end.length, 1, "one turn_end");
  assert.equal(end[0]!.stop_reason, res.stop_reason);
  return {
    stop_reason: res.stop_reason,
    texts: ofType("message_end").map((d) => String((d.content as Array<{ text?: string }>)[0]?.text)),
    guards: ofType("guard_notice").map((d) => String(d.kind)),
    errors: ofType("error").map((d) => String(d.code)),
  };
}

const RANK = (c: Cause) => CAUSES.indexOf(c);

describe("N11 turn stop: the stronger cause decides, as before", () => {
  test("no cause: end, nothing said", async () => {
    assert.deepEqual(await finalize(bareTurn()), EXPECTED.none);
  });

  for (const c of CAUSES) {
    test(`one cause: ${c}`, async () => {
      const turn = bareTurn();
      apply(turn, c);
      assert.deepEqual(await finalize(turn), EXPECTED[c]);
    });
  }

  for (const a of CAUSES) {
    for (const b of CAUSES) {
      if (a === b) continue;
      test(`${a} then ${b}: ${RANK(a) < RANK(b) ? a : b} wins`, async () => {
        const turn = bareTurn();
        apply(turn, a);
        apply(turn, b);
        assert.deepEqual(await finalize(turn), EXPECTED[RANK(a) < RANK(b) ? a : b]);
      });
    }
  }

  test("a budget stop seen at turn start (not fresh) gives no second guard notice", async () => {
    const turn = bareTurn();
    apply(turn, "budget", { fresh: false });
    assert.deepEqual(await finalize(turn), { ...EXPECTED.budget, guards: [] });
  });

  test("an owner chat at the tool_calls cap gets the keep-going line, not the cap line", async () => {
    const turn = bareTurn({ ownerChat: true, toolCallsStarted: 60, ask: "sort the inbox" });
    apply(turn, "cap", { reason: "tool_cap" });
    assert.deepEqual(await finalize(turn), { stop_reason: "tool_cap", texts: [keepGoingLine(60, "sort the inbox")], guards: ["cap"], errors: [] });
  });

  test("a mission or cron turn at the tool_calls cap gets the cap line", async () => {
    const turn = bareTurn();
    apply(turn, "cap", { reason: "tool_cap" });
    const seen = await finalize(turn);
    assert.equal(seen.stop_reason, "tool_cap");
    assert.deepEqual(seen.texts, [`Stopped: reached tool_cap (${CAP_DETAIL}). Send a follow-up message to continue or raise the cap in the agent profile.`]);
  });
});

describe("N11 stopTurn and stopPlan", () => {
  test("of two stops of the same kind the first stays (two caps in one tool batch: the first cap's words)", () => {
    const turn: { stop?: TurnStop } = {};
    stopTurn(turn, { kind: "cap", reason: "tool_cap", detail: "tool_calls cap (20) reached before pane_click" });
    stopTurn(turn, { kind: "cap", reason: "wall_cap", detail: "wall time cap (600s) reached" });
    assert.deepEqual(turn.stop, { kind: "cap", reason: "tool_cap", detail: "tool_calls cap (20) reached before pane_click" });
  });

  test("a stronger stop replaces a weaker one, a weaker one never replaces a stronger one", () => {
    const turn: { stop?: TurnStop } = {};
    stopTurn(turn, { kind: "cancelled" });
    stopTurn(turn, { kind: "cap", reason: "wall_cap", detail: "wall time cap (600s) reached" });
    assert.equal(turn.stop?.kind, "cap");
    stopTurn(turn, { kind: "cancelled" });
    assert.equal(turn.stop?.kind, "cap");
  });

  test("no stop: the model finished, nothing is said", () => {
    assert.deepEqual(stopPlan(undefined, { ownerChat: true, toolCallsStarted: 0, ask: "" }), { reason: "end" });
  });
});

describe("N11 size", () => {
  test("loop.ts is under 1,000 lines (it was 3,025)", () => {
    const lines = (readFileSync(new URL("./loop.ts", import.meta.url), "utf8").match(/\n/g) ?? []).length;
    assert.ok(lines < 1000, `loop.ts has ${lines} lines`);
  });
});

async function createK16Harness(opts: { toolsets?: string[]; paneHost?: PaneToolHost } = {}) {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-k16-ws-"));
  const stateDir = mkdtempSync(join(tmpdir(), "trellis-k16-state-"));
  writeFileSync(join(workspace, "f.txt"), "hello", "utf8");
  const profile: AgentProfile = {
    persona: "You are a helpful test agent.",
    role: "worker",
    model: "claude-test",
    toolsets: opts.toolsets ?? ["files"],
    learning: { review: false, curator: false },
    caps: { turns: 20, tool_calls: 20, input_tokens: 1_000_000, wall_s: 600 },
  };
  const fake = await startFakeCoreAndUpstream({ injectedApiKey: "sk-test-secret" });
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("test-agent", "launch-1"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile, catalog: CATALOG }));
  const hello = await bus.request<{ profile: AgentProfile; catalog: CatalogModel[] }>("bus.hello", {
    agent: "test-agent",
    launch_id: "launch-1",
    version: "0.0.0",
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
    retryBackoffsMs: [10, 20],
    ...(opts.paneHost ? { paneHost: opts.paneHost } : {}),
  });
  return {
    workspace,
    fake,
    auxBus,
    runtime,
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

function lastAssistantLedgerText(fake: Awaited<ReturnType<typeof startFakeCoreAndUpstream>>, turnId: string): string {
  const ev = fake.ledgerEvents.filter((e) => e.kind === "assistant_msg" && e.turn_id === turnId).at(-1);
  assert.ok(ev, `expected assistant_msg ledger event for ${turnId}`);
  const content = (ev.payload as { content?: Array<{ text?: string }> }).content ?? [];
  return content.map((b) => b.text ?? "").join("");
}

function lastMessageEndBusText(
  notifications: Array<{ method: string; params: Record<string, unknown> }>,
  turnId: string,
): string {
  const note = notifications
    .filter((n) => n.method === "event" && n.params.type === "message_end" && n.params.turn_id === turnId)
    .at(-1);
  assert.ok(note, `expected message_end bus event for ${turnId}`);
  const content = (note.params.data as { content?: Array<{ text?: string }> } | undefined)?.content ?? [];
  return content.map((b) => b.text ?? "").join("");
}

async function flushImmediate(ticks = 10): Promise<void> {
  for (let i = 0; i < ticks; i++) await new Promise<void>((r) => setImmediate(r));
}

async function pumpUntil(cond: () => boolean, realTimeoutMs = 5000): Promise<void> {
  const deadline = process.hrtime.bigint() + BigInt(realTimeoutMs) * 1_000_000n;
  while (!cond()) {
    if (process.hrtime.bigint() >= deadline) throw new Error("pumpUntil timed out");
    await new Promise<void>((r) => setImmediate(r));
  }
}

function failingPaneHost(): PaneToolHost {
  return {
    open: async () => {
      throw new ToolError("E_NOT_FOUND", "no open pane p-missing");
    },
    snapshot: async () => {
      throw new ToolError("E_NOT_FOUND", "no open pane p-missing");
    },
    act: async () => {
      throw new ToolError("E_NOT_FOUND", "no open pane p-missing");
    },
    yieldLease: async () => ({ state: "paused", holder: "test-agent" }),
    canvasShow: async (pane_id, _agentId, canvas) => ({ pane_id, canvas }),
    list: async () => [],
  };
}

describe("K16: stuck-turn guards (duplicate looks, identical tool failures, and model stall limit)", () => {
  test("1. (k62q) four identical look-only calls in one reply no longer end the turn: the model gets the first call's answer and goes on", async () => {
    const pane = {
      pane_id: "p-1",
      app: "Test",
      url: "http://example.test",
      title: "Test",
      kind: "browser",
      lease: { state: "agent" as const, holder: "test-agent" },
    } as unknown as PaneView;
    const paneHost: PaneToolHost = {
      open: async () => ({ pane }),
      snapshot: async () => ({ text: "", url: "http://example.test", title: "Test" }),
      act: async () => ({ ok: true, step: 1, kind: "click", summary: "ok" }),
      yieldLease: async () => ({ state: "paused", holder: "test-agent" }),
      canvasShow: async (pane_id, _agentId, canvas) => ({ pane_id, canvas }),
      list: async () => [pane],
    };
    const h = await createK16Harness({ toolsets: ["files", "pane"], paneHost });
    try {
      h.fake.enqueueStep({
        type: "anthropic_tool_calls",
        calls: [
          { id: "tc-1", name: "pane_list", input: {} },
          { id: "tc-2", name: "pane_list", input: {} },
          { id: "tc-3", name: "pane_list", input: {} },
          { id: "tc-4", name: "pane_list", input: {} },
        ],
      });
      h.fake.enqueueStep({ type: "anthropic_text", chunks: ["saw the open apps"] });
      const res = (await h.auxBus.call("turn.run", { session_id: "s-k16-1", turn_id: "t-k16-1", text: "hi" })) as TurnRunResult;
      assert.equal(res.stop_reason, "end");
      assert.equal(h.fake.upstreamRequests.length, 2);
      assert.ok(lastAssistantLedgerText(h.fake, "t-k16-1").includes("saw the open apps"));
      assert.ok(!lastAssistantLedgerText(h.fake, "t-k16-1").includes("I could not read"));
    } finally {
      await h.cleanup();
    }
  });

  test("2a. three identical tool failures in a row end the turn with a plain closing line", async () => {
    const h = await createK16Harness({ toolsets: ["files", "pane"], paneHost: failingPaneHost() });
    try {
      const failAct = (id: string) => ({
        type: "anthropic_tool_calls" as const,
        calls: [{ id, name: "pane_act", input: { pane_id: "p-missing", kind: "click", ref: "e1" } }],
      });
      h.fake.enqueueStep(failAct("tc-1"));
      h.fake.enqueueStep(failAct("tc-2"));
      h.fake.enqueueStep(failAct("tc-3"));
      h.fake.enqueueStep({ type: "anthropic_text", chunks: ["must not reach"] });
      const res = (await h.auxBus.call("turn.run", { session_id: "s-k16-2a", turn_id: "t-k16-2a", text: "hi" })) as TurnRunResult;
      assert.equal(res.stop_reason, "end");
      assert.equal(h.fake.upstreamRequests.length, 3);
      const expectedRe = /I could not act on the page three times.*Tell me what to do next\./;
      assert.match(lastAssistantLedgerText(h.fake, "t-k16-2a"), expectedRe);
      assert.match(lastMessageEndBusText(h.auxBus.notifications, "t-k16-2a"), expectedRe);
    } finally {
      await h.cleanup();
    }
  });

  test("2b. a successful tool call resets the identical failure streak", async () => {
    const h = await createK16Harness({ toolsets: ["files", "pane"], paneHost: failingPaneHost() });
    try {
      const failAct = (id: string) => ({
        type: "anthropic_tool_calls" as const,
        calls: [{ id, name: "pane_act", input: { pane_id: "p-missing", kind: "click", ref: "e1" } }],
      });
      h.fake.enqueueStep(failAct("tc-1"));
      h.fake.enqueueStep(failAct("tc-2"));
      h.fake.enqueueStep({ type: "anthropic_tool_calls", calls: [{ id: "tc-3", name: "read_file", input: { path: "f.txt" } }] });
      h.fake.enqueueStep(failAct("tc-4"));
      h.fake.enqueueStep({ type: "anthropic_text", chunks: ["recovered"] });
      const res = (await h.auxBus.call("turn.run", { session_id: "s-k16-2b", turn_id: "t-k16-2b", text: "hi" })) as TurnRunResult;
      assert.equal(res.stop_reason, "end");
      assert.equal(h.fake.upstreamRequests.length, 5);
      assert.ok(lastAssistantLedgerText(h.fake, "t-k16-2b").includes("recovered"));
    } finally {
      await h.cleanup();
    }
  });

  test("2c. three consecutive failures with the same error text from different tools do NOT trip the repeat stop", async () => {
    const paneHost: PaneToolHost = {
      ...failingPaneHost(),
      open: async () => {
        throw new ToolError("E_NOT_FOUND", "no open pane p-missing; see pane_list");
      },
    };
    const h = await createK16Harness({ toolsets: ["files", "pane"], paneHost });
    try {
      h.fake.enqueueStep({
        type: "anthropic_tool_calls",
        calls: [{ id: "tc-1", name: "pane_snapshot", input: { pane_id: "p-missing" } }],
      });
      h.fake.enqueueStep({
        type: "anthropic_tool_calls",
        calls: [{ id: "tc-2", name: "pane_open", input: { url: "http://example.test" } }],
      });
      h.fake.enqueueStep({
        type: "anthropic_tool_calls",
        calls: [{ id: "tc-3", name: "pane_act", input: { pane_id: "p-missing", kind: "click", ref: "e1" } }],
      });
      h.fake.enqueueStep({ type: "anthropic_text", chunks: ["recovered across tools"] });
      const res = (await h.auxBus.call("turn.run", { session_id: "s-k16-2c", turn_id: "t-k16-2c", text: "hi" })) as TurnRunResult;
      assert.equal(res.stop_reason, "end");
      assert.equal(h.fake.upstreamRequests.length, 4);
      assert.ok(lastAssistantLedgerText(h.fake, "t-k16-2c").includes("recovered across tools"));
    } finally {
      await h.cleanup();
    }
  });

  // v1.2.0 K26: pane results carry text that is new on every call (step N, the clock, view ids); a repeat must still count.
  const k26Host = (messages: string[]): PaneToolHost => {
    let step = 3;
    return {
      ...failingPaneHost(),
      snapshot: async () => ({ text: "Colour\n- option Blue\n- option Red", url: "http://example.test", title: "Test" }),
      act: async () => ({
        ok: false,
        step: ++step,
        kind: "click",
        summary: "click failed",
        error: { code: "E_UPSTREAM", message: messages[step - 4] ?? messages.at(-1)! },
        snapshot: { text: "Colour\n- option Blue\n- option Red", url: "http://example.test", title: "Test" },
      }),
    };
  };
  const k26Act = (id: string) => ({ type: "anthropic_tool_calls" as const, calls: [{ id, name: "pane_act", input: { pane_id: "p-1", kind: "click", ref: "e1" } }] });
  const k26Look = (id: string) => ({ type: "anthropic_tool_calls" as const, calls: [{ id, name: "pane_snapshot", input: { pane_id: "p-1" } }] });

  test("K26-1. a pane_act failing the same way with new step numbers and view ids is ONE repeated failure: the turn ends at the 3rd", async () => {
    const h = await createK16Harness({ toolsets: ["files", "pane"], paneHost: k26Host(["Could not compute box model"]) });
    try {
      h.fake.enqueueStep(k26Look("tc-0")); // the first look gives the full page view; later answers say "no change"
      for (const id of ["tc-1", "tc-2", "tc-3"]) h.fake.enqueueStep(k26Act(id));
      h.fake.enqueueStep({ type: "anthropic_text", chunks: ["must not reach"] });
      const res = (await h.auxBus.call("turn.run", { session_id: "s-k26-1", turn_id: "t-k26-1", text: "hi" })) as TurnRunResult;
      assert.equal(res.stop_reason, "end");
      assert.equal(h.fake.upstreamRequests.length, 4);
      assert.match(lastAssistantLedgerText(h.fake, "t-k26-1"), /I could not act on the page three times.*Tell me what to do next\./);
    } finally {
      await h.cleanup();
    }
  });

  test("K26-2. positive control: the 3rd failure says something else, so it is not a repeat and the turn goes on", async () => {
    const h = await createK16Harness({ toolsets: ["files", "pane"], paneHost: k26Host(["Could not compute box model", "Could not compute box model", "Node is detached"]) });
    try {
      h.fake.enqueueStep(k26Look("tc-0"));
      for (const id of ["tc-1", "tc-2", "tc-3"]) h.fake.enqueueStep(k26Act(id));
      h.fake.enqueueStep({ type: "anthropic_text", chunks: ["recovered"] });
      const res = (await h.auxBus.call("turn.run", { session_id: "s-k26-2", turn_id: "t-k26-2", text: "hi" })) as TurnRunResult;
      assert.equal(res.stop_reason, "end");
      assert.equal(h.fake.upstreamRequests.length, 5);
      assert.ok(lastAssistantLedgerText(h.fake, "t-k26-2").includes("recovered"));
    } finally {
      await h.cleanup();
    }
  });

  test("K26-3. a page read that gave the same answer, steered by the guard, then 3 more times: the turn ends with the plain 'six times' line", async () => {
    const h = await createK16Harness({ toolsets: ["files", "pane"], paneHost: k26Host(["x"]) });
    try {
      for (let i = 1; i <= 7; i++) h.fake.enqueueStep(k26Look(`tc-${i}`));
      h.fake.enqueueStep({ type: "anthropic_text", chunks: ["must not reach"] });
      const res = (await h.auxBus.call("turn.run", { session_id: "s-k26-3", turn_id: "t-k26-3", text: "hi" })) as TurnRunResult;
      assert.equal(res.stop_reason, "end");
      assert.equal(h.fake.upstreamRequests.length, 7);
      assert.ok(lastAssistantLedgerText(h.fake, "t-k26-3").includes("I could not read the page six times; nothing changed on the page. Tell me what to do next."));
    } finally {
      await h.cleanup();
    }
  });

  test("K26-4. an exploring turn is not cut by the repeated page read", async () => {
    const h = await createK16Harness({ toolsets: ["files", "pane"], paneHost: k26Host(["x"]) });
    try {
      for (let i = 1; i <= 7; i++) h.fake.enqueueStep(k26Look(`tc-${i}`));
      h.fake.enqueueStep({ type: "anthropic_text", chunks: ["still exploring"] });
      const res = (await h.auxBus.call("turn.run", {
        session_id: "s-k26-4",
        turn_id: "t-k26-4",
        text: `${exploreMark("s-exp", Date.now() + 600_000)}\nexplore`,
        recall_text: "hi",
      })) as TurnRunResult;
      assert.equal(res.stop_reason, "end");
      assert.equal(h.fake.upstreamRequests.length, 8);
      assert.ok(lastAssistantLedgerText(h.fake, "t-k26-4").includes("still exploring"));
    } finally {
      await h.cleanup();
    }
  });

  test("3. a model call that never answers is ended at 120_000 ms, clears working, and allows the next turn", async (t: TestContext) => {
    const h = await createK16Harness();
    await h.auxBus.call("session.warm", { session_id: "s-k16-3" });
    let turnPromise: Promise<TurnRunResult> | undefined;
    try {
      t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
      h.fake.enqueueStep({ type: "anthropic_tool_calls", calls: [], delayMs: 500_000 });
      let settled = false;
      turnPromise = h.auxBus
        .call<TurnRunResult>("turn.run", { session_id: "s-k16-3", turn_id: "t-k16-3a", text: "hi" })
        .finally(() => {
          settled = true;
        });

      await pumpUntil(() => h.fake.upstreamRequests.length === 1);
      await flushImmediate();

      t.mock.timers.tick(119_999);
      await flushImmediate();
      assert.equal(settled, false);

      t.mock.timers.tick(1);
      for (let i = 0; i < 20 && !settled; i++) {
        await Promise.race([turnPromise, new Promise<void>((r) => setImmediate(r))]);
      }
      assert.equal(settled, true);
      const res = await turnPromise;
      assert.equal(res.stop_reason, "end");

      const cancel = await h.auxBus.call<{ ok: boolean }>("turn.cancel", { session_id: "s-k16-3" });
      assert.equal(cancel.ok, false);
      assert.ok(
        h.auxBus.notifications.some(
          (n) => n.method === "event" && n.params.turn_id === "t-k16-3a" && n.params.type === "turn_end",
        ),
        "turn_end was emitted",
      );
      const expected = "The agent stopped answering and was ended; your last message was not done. Send it again.";
      assert.equal(lastAssistantLedgerText(h.fake, "t-k16-3a"), expected);
      assert.equal(lastMessageEndBusText(h.auxBus.notifications, "t-k16-3a"), expected);

      t.mock.timers.reset();
      h.fake.enqueueStep({ type: "anthropic_text", chunks: ["back again"] });
      const next = (await h.auxBus.call("turn.run", {
        session_id: "s-k16-3",
        turn_id: "t-k16-3b",
        text: "hi",
      })) as TurnRunResult;
      assert.equal(next.stop_reason, "end");
      assert.equal(lastAssistantLedgerText(h.fake, "t-k16-3b"), "back again");
    } finally {
      t.mock.timers.reset();
      await h.auxBus.call("turn.cancel", { session_id: "s-k16-3" }).catch(() => undefined);
      if (turnPromise) await Promise.race([turnPromise.catch(() => undefined), new Promise<void>((r) => setTimeout(r, 1000))]);
      await h.cleanup();
    }
  });

  test("4a. an exploring turn is NOT cut by 3 duplicate-refused calls or 3 identical tool failures", async () => {
    const h = await createK16Harness({ toolsets: ["files", "pane"], paneHost: failingPaneHost() });
    try {
      h.fake.enqueueStep({
        type: "anthropic_tool_calls",
        calls: [
          { id: "tc-r1", name: "read_file", input: { path: "f.txt" } },
          { id: "tc-r2", name: "read_file", input: { path: "f.txt" } },
          { id: "tc-r3", name: "read_file", input: { path: "f.txt" } },
          { id: "tc-r4", name: "read_file", input: { path: "f.txt" } },
        ],
      });
      const failAct = (id: string) => ({
        type: "anthropic_tool_calls" as const,
        calls: [{ id, name: "pane_act", input: { pane_id: "p-missing", kind: "click", ref: "e1" } }],
      });
      h.fake.enqueueStep(failAct("tc-p1"));
      h.fake.enqueueStep(failAct("tc-p2"));
      h.fake.enqueueStep(failAct("tc-p3"));
      h.fake.enqueueStep({ type: "anthropic_text", chunks: ["still exploring"] });
      const res = (await h.auxBus.call("turn.run", {
        session_id: "s-k16-4a",
        turn_id: "t-k16-4a",
        text: `${exploreMark("s-exp", Date.now() + 600_000)}\nexplore`,
        recall_text: "hi",
      })) as TurnRunResult;
      assert.equal(res.stop_reason, "end");
      assert.equal(h.fake.upstreamRequests.length, 5);
      assert.ok(lastAssistantLedgerText(h.fake, "t-k16-4a").includes("still exploring"));
    } finally {
      await h.cleanup();
    }
  });

  test("4b. an exploring turn is NOT cut at the 120_000 ms stall limit", async (t: TestContext) => {
    const h = await createK16Harness();
    await h.auxBus.call("session.warm", { session_id: "s-k16-4b" });
    let turnPromise: Promise<TurnRunResult> | undefined;
    try {
      t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
      h.fake.enqueueStep({ type: "anthropic_text", chunks: ["explored"], delayMs: 130_000 });
      let settled = false;
      turnPromise = h.auxBus
        .call<TurnRunResult>("turn.run", {
          session_id: "s-k16-4b",
          turn_id: "t-k16-4b",
          text: `${exploreMark("s-exp", Date.now() + 600_000)}\nexplore`,
          recall_text: "hi",
        })
        .finally(() => {
          settled = true;
        });

      await pumpUntil(() => h.fake.upstreamRequests.length === 1);
      await flushImmediate();

      t.mock.timers.tick(120_000);
      await flushImmediate();
      assert.equal(settled, false);

      t.mock.timers.tick(10_000);
      for (let i = 0; i < 40 && !settled; i++) {
        await Promise.race([turnPromise, new Promise<void>((r) => setImmediate(r))]);
      }
      assert.equal(settled, true);
      const res = await turnPromise;
      assert.equal(res.stop_reason, "end");
      assert.equal(lastAssistantLedgerText(h.fake, "t-k16-4b"), "explored");
    } finally {
      t.mock.timers.reset();
      await h.auxBus.call("turn.cancel", { session_id: "s-k16-4b" }).catch(() => undefined);
      if (turnPromise) await Promise.race([turnPromise.catch(() => undefined), new Promise<void>((r) => setTimeout(r, 1000))]);
      await h.cleanup();
    }
  });

  test("5a. a turn waiting on owner approval is NOT cut at the stall limit", async (t: TestContext) => {
    const h = await createK16Harness({ toolsets: ["files", "terminal"] });
    await h.auxBus.call("session.warm", { session_id: "s-k16-5a" });
    let turnPromise: Promise<TurnRunResult> | undefined;
    const statusResolvers: Array<(v: { state: string }) => void> = [];
    try {
      let noticeArrived = false;
      let resolveWatch: ((v: { decision: "approve" | "deny" }) => void) | undefined;
      h.auxBus.onRequest((method) => {
        if (method === "memory.recall") return { hits: [] };
        if (method === "exec_approval.notice") {
          noticeArrived = true;
          return { ok: true };
        }
        if (method === "exec_approval.watch") {
          return new Promise<{ decision: "approve" | "deny" }>((resolve) => {
            resolveWatch = resolve;
          });
        }
        if (method === "exec_approval.unwatch") return { ok: true };
        throw Object.assign(new Error(`method not found: ${method}`), { code: "E_NOT_FOUND" });
      });
      h.fake.setRpcHandler((method) => {
        if (method === "policy.decide") return { decision: "ask", policy_ids: ["ask-exec"], bundle_version: "test" };
        if (method === "escalate") return { escalation_id: "esc-1", request_id: "req-1", state: "pending" };
        if (method === "escalation.status") {
          return new Promise<{ state: string }>((resolve) => {
            statusResolvers.push(resolve);
          });
        }
        return RPC_UNHANDLED;
      });

      t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
      h.fake.enqueueStep({
        type: "anthropic_tool_calls",
        calls: [{ id: "tc-sh", name: "shell", input: { command: "echo ok" } }],
        delayMs: 10_000,
      });
      h.fake.enqueueStep({ type: "anthropic_text", chunks: ["approved and ran"] });

      let settled = false;
      turnPromise = h.auxBus
        .call<TurnRunResult>("turn.run", { session_id: "s-k16-5a", turn_id: "t-k16-5a", text: "hi" })
        .finally(() => {
          settled = true;
        });

      await pumpUntil(() => h.fake.upstreamRequests.length === 1);
      await flushImmediate();

      t.mock.timers.tick(10_000);
      await pumpUntil(() => noticeArrived && resolveWatch !== undefined);
      await flushImmediate();

      t.mock.timers.tick(115_000);
      await flushImmediate();
      assert.equal(settled, false);

      resolveWatch!({ decision: "approve" });
      await pumpUntil(() => h.fake.upstreamRequests.length === 2);
      await flushImmediate();

      t.mock.timers.tick(100);
      for (let i = 0; i < 40 && !settled; i++) {
        await Promise.race([turnPromise, new Promise<void>((r) => setImmediate(r))]);
      }
      assert.equal(settled, true);
      const res = await turnPromise;
      assert.equal(res.stop_reason, "end");
      assert.ok(lastAssistantLedgerText(h.fake, "t-k16-5a").includes("approved and ran"));
    } finally {
      for (const resolve of statusResolvers.splice(0)) resolve({ state: "denied" });
      t.mock.timers.reset();
      await h.auxBus.call("turn.cancel", { session_id: "s-k16-5a" }).catch(() => undefined);
      if (turnPromise) await Promise.race([turnPromise.catch(() => undefined), new Promise<void>((r) => setTimeout(r, 1000))]);
      await h.cleanup();
    }
  });

  test("5b. a turn waiting on pane_act kind=wait is NOT cut at the stall limit", async (t: TestContext) => {
    const pane: PaneView = {
      pane_id: "p-1",
      app: "Test",
      url: "http://example.test",
      title: "Test",
      lease: { state: "agent", holder: "test-agent" },
    };
    let actStarted = false;
    const paneHost: PaneToolHost = {
      open: async () => ({ pane }),
      snapshot: async () => ({ text: "", url: "http://example.test", title: "Test" }),
      act: async (_paneId, _agentId, req) => {
        actStarted = true;
        assert.equal(req.kind, "wait");
        return new Promise<PaneActView>((resolve) => {
          setTimeout(() => resolve({ ok: true, step: 1, kind: "wait", summary: "waited 150000 ms" }), 150_000);
        });
      },
      yieldLease: async () => ({ state: "paused", holder: "test-agent" }),
      canvasShow: async (pane_id, _agentId, canvas) => ({ pane_id, canvas }),
      list: async () => [pane],
    };
    const h = await createK16Harness({ toolsets: ["files", "pane"], paneHost });
    await h.auxBus.call("session.warm", { session_id: "s-k16-5b" });
    let turnPromise: Promise<TurnRunResult> | undefined;
    try {
      t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
      h.fake.enqueueStep({
        type: "anthropic_tool_calls",
        calls: [{ id: "tc-wait", name: "pane_act", input: { pane_id: "p-1", kind: "wait", ms: 30_000 } }],
      });
      h.fake.enqueueStep({ type: "anthropic_text", chunks: ["wait done"] });

      let settled = false;
      turnPromise = h.auxBus
        .call<TurnRunResult>("turn.run", { session_id: "s-k16-5b", turn_id: "t-k16-5b", text: "hi" })
        .finally(() => {
          settled = true;
        });

      await pumpUntil(() => actStarted);
      await flushImmediate();

      t.mock.timers.tick(130_000);
      await flushImmediate();
      assert.equal(settled, false);

      t.mock.timers.tick(20_000);
      await pumpUntil(() => h.fake.upstreamRequests.length === 2);
      await flushImmediate();

      t.mock.timers.tick(100);
      for (let i = 0; i < 40 && !settled; i++) {
        await Promise.race([turnPromise, new Promise<void>((r) => setImmediate(r))]);
      }
      assert.equal(settled, true);
      const res = await turnPromise;
      assert.equal(res.stop_reason, "end");
      assert.ok(lastAssistantLedgerText(h.fake, "t-k16-5b").includes("wait done"));
    } finally {
      t.mock.timers.reset();
      await h.auxBus.call("turn.cancel", { session_id: "s-k16-5b" }).catch(() => undefined);
      if (turnPromise) await Promise.race([turnPromise.catch(() => undefined), new Promise<void>((r) => setTimeout(r, 1000))]);
      await h.cleanup();
    }
  });

  test("5c. an in-flight non-wait tool (delegate_task) pauses the stall clock and resumes 120_000 ms limit after it ends", async (t: TestContext) => {
    const h = await createK16Harness({ toolsets: ["files", "delegate"] });
    await h.auxBus.call("session.warm", { session_id: "s-k16-5c" });
    let turnPromise: Promise<TurnRunResult> | undefined;
    let turnPromise2: Promise<TurnRunResult> | undefined;
    try {
      t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });

      h.fake.enqueueStep({
        type: "anthropic_tool_calls",
        calls: [{ id: "tc-del-1", name: "delegate_task", input: { goal: "slow child work" } }],
      });
      h.fake.enqueueStep({ type: "anthropic_text", chunks: ["child finished"], delayMs: 150_000 });
      h.fake.enqueueStep({ type: "anthropic_text", chunks: ["parent finished"] });

      let settled = false;
      turnPromise = h.auxBus
        .call<TurnRunResult>("turn.run", { session_id: "s-k16-5c", turn_id: "t-k16-5c-a", text: "hi" })
        .finally(() => {
          settled = true;
        });

      await pumpUntil(() => h.fake.upstreamRequests.length === 2);
      await flushImmediate();

      t.mock.timers.tick(130_000);
      await flushImmediate();
      assert.equal(settled, false);

      t.mock.timers.tick(20_000);
      await pumpUntil(() => h.fake.upstreamRequests.length === 3);
      await flushImmediate();

      t.mock.timers.tick(100);
      for (let i = 0; i < 40 && !settled; i++) {
        await Promise.race([turnPromise, new Promise<void>((r) => setImmediate(r))]);
      }
      assert.equal(settled, true);
      const res = await turnPromise;
      assert.equal(res.stop_reason, "end");
      assert.ok(lastAssistantLedgerText(h.fake, "t-k16-5c-a").includes("parent finished"));

      h.fake.enqueueStep({
        type: "anthropic_tool_calls",
        calls: [{ id: "tc-del-2", name: "delegate_task", input: { goal: "slow then silent" } }],
      });
      h.fake.enqueueStep({ type: "anthropic_text", chunks: ["child ok"], delayMs: 150_000 });
      h.fake.enqueueStep({ type: "anthropic_tool_calls", calls: [], delayMs: 500_000 });

      let settled2 = false;
      turnPromise2 = h.auxBus
        .call<TurnRunResult>("turn.run", { session_id: "s-k16-5c", turn_id: "t-k16-5c-b", text: "hi" })
        .finally(() => {
          settled2 = true;
        });

      await pumpUntil(() => h.fake.upstreamRequests.length === 5);
      await flushImmediate();

      t.mock.timers.tick(150_000);
      await pumpUntil(() => h.fake.upstreamRequests.length === 6);
      await flushImmediate();

      t.mock.timers.tick(119_999);
      await flushImmediate();
      assert.equal(settled2, false);

      t.mock.timers.tick(1);
      for (let i = 0; i < 40 && !settled2; i++) {
        await Promise.race([turnPromise2, new Promise<void>((r) => setImmediate(r))]);
      }
      assert.equal(settled2, true);
      const res2 = await turnPromise2;
      assert.equal(res2.stop_reason, "end");
      assert.equal(lastAssistantLedgerText(h.fake, "t-k16-5c-b"), STALL_STOP_TEXT);
    } finally {
      t.mock.timers.reset();
      await h.auxBus.call("turn.cancel", { session_id: "s-k16-5c" }).catch(() => undefined);
      if (turnPromise) await Promise.race([turnPromise.catch(() => undefined), new Promise<void>((r) => setTimeout(r, 1000))]);
      if (turnPromise2) await Promise.race([turnPromise2.catch(() => undefined), new Promise<void>((r) => setTimeout(r, 1000))]);
      await h.cleanup();
    }
  });

  test("6. STOP_TABLE priority: denial > repeat > stall > error > cancelled > clarify > no_answer", () => {
    const stops: TurnStop[] = [
      { kind: "denial", limit: 3 },
      { kind: "repeat", text: "repeat closing" },
      { kind: "stall" },
      { kind: "error", error: { code: "E_UPSTREAM", class: "retry", message: "boom", hint: "try later" } },
      { kind: "cancelled" },
      { kind: "clarify", text: CLARIFY },
      { kind: "no_answer" },
    ];
    const view = { ownerChat: true, toolCallsStarted: 0, ask: "" };
    assert.deepEqual(stopPlan({ kind: "no_answer" }, view), { reason: "end", text: "No answer: the model ran out of output room. Ask again, or try a shorter question." });
    assert.deepEqual(stopPlan({ kind: "repeat", text: "repeat closing" }, view), { reason: "end", text: "repeat closing" });
    assert.deepEqual(stopPlan({ kind: "stall" }, view), { reason: "end", text: STALL_STOP_TEXT });
    for (let i = 0; i < stops.length; i++) {
      for (let j = i + 1; j < stops.length; j++) {
        const stronger = stops[i]!;
        const weaker = stops[j]!;
        const t1: { stop?: TurnStop } = {};
        stopTurn(t1, stronger);
        stopTurn(t1, weaker);
        assert.equal(t1.stop?.kind, stronger.kind, `${stronger.kind} then ${weaker.kind}`);
        assert.deepEqual(stopPlan(t1.stop, view), stopPlan(stronger, view));

        const t2: { stop?: TurnStop } = {};
        stopTurn(t2, weaker);
        stopTurn(t2, stronger);
        assert.equal(t2.stop?.kind, stronger.kind, `${weaker.kind} then ${stronger.kind}`);
        assert.deepEqual(stopPlan(t2.stop, view), stopPlan(stronger, view));
      }
    }
  });

  test("7. model output resets the stall clock and stalls 120_000 ms after the last chunk", async (t: TestContext) => {
    const h = await createK16Harness();
    await h.auxBus.call("session.warm", { session_id: "s-k16-7" });
    let turn1: Promise<TurnRunResult> | undefined;
    let turn2: Promise<TurnRunResult> | undefined;
    const hasDelta = (turnId: string, delta: string) =>
      h.auxBus.notifications.some(
        (n) =>
          n.method === "event" &&
          n.params.turn_id === turnId &&
          n.params.type === "message_update" &&
          (n.params.data as { delta?: string } | undefined)?.delta === delta,
      );
    try {
      t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });

      // Two chunks spaced 80_000 ms apart: the second chunk arrives at t=80_000 and pushes the stall deadline past t=120_000.
      h.fake.enqueueStep({ type: "anthropic_text", chunks: ["first", "second"], delayMs: 80_000 });
      let settled1 = false;
      turn1 = h.auxBus
        .call<TurnRunResult>("turn.run", { session_id: "s-k16-7", turn_id: "t-k16-7a", text: "hi" })
        .finally(() => {
          settled1 = true;
        });

      await pumpUntil(() => hasDelta("t-k16-7a", "first"));
      await flushImmediate();

      t.mock.timers.tick(80_000);
      await pumpUntil(() => hasDelta("t-k16-7a", "second"));
      await flushImmediate();
      assert.equal(settled1, false);

      t.mock.timers.tick(40_000);
      await flushImmediate();
      assert.equal(settled1, false, "not stalled at 120_000 ms because second chunk arrived at 80_000 ms");

      t.mock.timers.tick(40_000);
      for (let i = 0; i < 40 && !settled1; i++) {
        await Promise.race([turn1, new Promise<void>((r) => setImmediate(r))]);
      }
      assert.equal(settled1, true);
      const res1 = await turn1;
      assert.equal(res1.stop_reason, "end");
      assert.equal(lastAssistantLedgerText(h.fake, "t-k16-7a"), "firstsecond");

      // A step that emits one chunk and then goes silent ends 120_000 ms after that chunk.
      h.fake.enqueueStep({ type: "anthropic_text", chunks: ["partial"], delayMs: 500_000 });
      let settled2 = false;
      turn2 = h.auxBus
        .call<TurnRunResult>("turn.run", { session_id: "s-k16-7", turn_id: "t-k16-7b", text: "hi" })
        .finally(() => {
          settled2 = true;
        });

      await pumpUntil(() => hasDelta("t-k16-7b", "partial"));
      await flushImmediate();

      t.mock.timers.tick(119_999);
      await flushImmediate();
      assert.equal(settled2, false);

      t.mock.timers.tick(1);
      for (let i = 0; i < 40 && !settled2; i++) {
        await Promise.race([turn2, new Promise<void>((r) => setImmediate(r))]);
      }
      assert.equal(settled2, true);
      const res2 = await turn2;
      assert.equal(res2.stop_reason, "end");
      assert.equal(lastAssistantLedgerText(h.fake, "t-k16-7b"), STALL_STOP_TEXT);
    } finally {
      t.mock.timers.reset();
      await h.auxBus.call("turn.cancel", { session_id: "s-k16-7" }).catch(() => undefined);
      if (turn1) await Promise.race([turn1.catch(() => undefined), new Promise<void>((r) => setTimeout(r, 1000))]);
      if (turn2) await Promise.race([turn2.catch(() => undefined), new Promise<void>((r) => setTimeout(r, 1000))]);
      await h.cleanup();
    }
  });
});

// v1.3.6 k62q: Claude Opus 5.5 sent many identical pane_snapshot calls in ONE reply (Ryzen run, 20 Dec, m2.jsonl). The guard answered
// each repeat "Not run" and the 3rd repeat ended the turn with "I could not read the page three times" (the guard's words, not the
// model's), after the first read had worked. A repeat of a harmless read in one reply now gets the first read's text and never
// counts toward a stop; the stop for the same read over and over across replies (K26-3) stays.
describe("k62q: identical reads in one reply give the first read's text and do not end the turn", () => {
  const PAGE = "Route planner\n- textbox From\n- textbox To\n- button Search\n- link Keppel Road 8.1 km";
  const pane = {
    pane_id: "p-1",
    app: "Test",
    url: "http://example.test",
    title: "Test",
    kind: "browser",
    lease: { state: "agent" as const, holder: "test-agent" },
  } as unknown as PaneView;
  const hostWith = (counts: { acts: number; snaps: number }): PaneToolHost => ({
    open: async () => ({ pane }),
    snapshot: async () => {
      counts.snaps++;
      return { text: PAGE, url: "http://example.test", title: "Test" };
    },
    act: async () => ({ ok: true, step: ++counts.acts, kind: "click", summary: "clicked" }),
    yieldLease: async () => ({ state: "paused", holder: "test-agent" }),
    canvasShow: async (pane_id, _agentId, canvas) => ({ pane_id, canvas }),
    list: async () => [pane],
  });
  const resultsOf = (h: Awaited<ReturnType<typeof createK16Harness>>, turnId: string) =>
    h.fake.ledgerEvents
      .filter((e) => e.kind === "tool_result" && e.turn_id === turnId)
      .map((e) => e.payload as { tool_call_id: string; ok: boolean; content: unknown });
  const textOf = (r: { content: unknown } | undefined): string => JSON.stringify(r?.content ?? null);
  const snap = (id: string) => ({ id, name: "pane_snapshot", input: { pane_id: "p-1" } });

  test("k62q-1. seven pane_snapshot calls in one reply (as Opus sent, with a pane_list between): each gets the first call's text; the turn is not cut", async () => {
    const counts = { acts: 0, snaps: 0 };
    const h = await createK16Harness({ toolsets: ["files", "pane"], paneHost: hostWith(counts) });
    try {
      h.fake.enqueueStep({
        type: "anthropic_tool_calls",
        calls: [snap("tc-1"), snap("tc-2"), snap("tc-3"), snap("tc-4"), snap("tc-5"), snap("tc-6"), { id: "tc-7", name: "pane_list", input: {} }, snap("tc-8")],
      });
      h.fake.enqueueStep({ type: "anthropic_text", chunks: ["the route is via Keppel Road"] });
      const res = (await h.auxBus.call("turn.run", { session_id: "s-k62q-1", turn_id: "t-k62q-1", text: "route please" })) as TurnRunResult;
      assert.equal(res.stop_reason, "end");
      assert.equal(h.fake.upstreamRequests.length, 2, "the model was asked again with the results, not cut after the first reply");
      const said = lastAssistantLedgerText(h.fake, "t-k62q-1");
      assert.ok(said.includes("the route is via Keppel Road"), said);
      assert.ok(!/I could not read/.test(said), said);
      const results = resultsOf(h, "t-k62q-1");
      const first = results.find((r) => r.tool_call_id === "tc-1")!;
      assert.equal(first.ok, true);
      assert.match(textOf(first), /Keppel Road/);
      for (const id of ["tc-2", "tc-3", "tc-4", "tc-5", "tc-6", "tc-8"]) {
        const r = results.find((x) => x.tool_call_id === id)!;
        assert.equal(textOf(r), textOf(first), `${id} has the same text as the first read`);
        assert.doesNotMatch(textOf(r), /Not run/);
      }
      assert.equal(counts.snaps, 1, "the page was read once; the repeats did not run");
    } finally {
      await h.cleanup();
    }
  });

  test("k62q-2. identical pane_act clicks in one reply all run: an act is never answered with an earlier result", async () => {
    const counts = { acts: 0, snaps: 0 };
    const h = await createK16Harness({ toolsets: ["files", "pane"], paneHost: hostWith(counts) });
    try {
      const click = (id: string) => ({ id, name: "pane_act", input: { pane_id: "p-1", kind: "click", ref: "e1" } });
      h.fake.enqueueStep({ type: "anthropic_tool_calls", calls: [click("tc-1"), click("tc-2"), click("tc-3"), click("tc-4")] });
      h.fake.enqueueStep({ type: "anthropic_text", chunks: ["clicked four times"] });
      const res = (await h.auxBus.call("turn.run", { session_id: "s-k62q-2", turn_id: "t-k62q-2", text: "click" })) as TurnRunResult;
      assert.equal(res.stop_reason, "end");
      assert.equal(counts.acts, 4, "every click ran");
      for (const r of resultsOf(h, "t-k62q-2")) assert.doesNotMatch(textOf(r), /Not run/);
    } finally {
      await h.cleanup();
    }
  });
});
