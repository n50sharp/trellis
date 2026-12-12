// v1.2.0 N11 (research/v1.2/03-thermo-nuclear.md item 18): why a turn stopped is one TurnStop value (turn_stop.ts).
// These cases pin what the old code did with its eight flags: for every pair of stop causes in one turn, in either order,
// the stop reason, the closing text, the guard notice and the error event are those of the stronger cause, in the order
// budget > cap > denial > vision > error > cancelled > clarify. Real runtime, fake core; finalizeTurn is driven directly.
// The table below passed on the old code first (commit aca04a54, the causes set through the old flags), unchanged since.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { keepGoingLine } from "./carry_on.ts";
import { DenialBreaker, denialBreakerMessage } from "./denial.ts";
import { AgentRuntime } from "./loop.ts";
import { startFakeCoreAndUpstream } from "./test-harness.ts";
import { stopPlan, stopTurn, type TurnStop } from "./turn_stop.ts";
import type { AgentProfile, CatalogModel, TurnRunResult } from "./types.ts";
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
  "No model on this machine can read images, so I stopped looking at the screen. Add an image model (Welcome page / models list) if you want me to look at pages.";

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
