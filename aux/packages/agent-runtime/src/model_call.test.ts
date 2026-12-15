// K35 (K34): a model reply cut at 120 s gets its own retries. The retry budget (MAX_PROVIDER_RETRIES) is per model request,
// not per turn: once the model answered in between, a later cut starts counting again. Real executeWithRetryAndFallback and
// classifyProviderError; only the agent (the model stream) is a fake that fails or answers on a script.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { MAX_PROVIDER_RETRIES } from "./errors.ts";
import type { AgentRuntime } from "./loop.ts";
import { executeWithRetryAndFallback } from "./model_call.ts";
import type { ActiveTurnState, SessionEntry } from "./session_store.ts";

const assistant = (stopReason: string, errorMessage?: string) =>
  ({ role: "assistant", content: [], api: "anthropic-messages", provider: "p", model: "m1", stopReason, ...(errorMessage ? { errorMessage } : {}), timestamp: 0 }) as unknown as AssistantMessage;

/** One model call of the fake agent: what the transcript gains, and the last assistant message the turn sees. */
type Step = "cut" | "answer" | "answer-then-cut";

function rig(steps: Step[]) {
  const messages: AssistantMessage[] = [assistant("stop")]; // an answer from an earlier turn
  const calls: string[] = [];
  const turn = {
    turnId: "t1",
    sessionId: "s1",
    effectiveModel: { id: "m1", provider: "p", context_window: 100_000 },
    abortController: new AbortController(),
    lastResponseMeta: { status: 503, headers: new Headers() },
  } as unknown as ActiveTurnState;
  const run = (kind: string) => {
    calls.push(kind);
    const step = steps.shift();
    assert.ok(step, "the turn made a model call the script did not plan");
    if (step !== "cut") messages.push(assistant(step === "answer" ? "stop" : "toolUse"));
    if (step !== "answer") messages.push(assistant("error", "503 service unavailable"));
    turn.lastAssistantMsg = messages.at(-1);
  };
  const session = {
    agent: {
      state: {
        get messages() {
          return messages;
        },
        set messages(next: AssistantMessage[]) {
          messages.splice(0, messages.length, ...next);
        },
      },
      prompt: async () => run("prompt"),
      continue: async () => run("continue"),
    },
  } as unknown as SessionEntry;
  const rt = { profile: { model: "m1" }, catalog: [], retryBackoffsMs: [1, 1, 1], appendLedger: async () => {} } as unknown as AgentRuntime;
  return { rt, session, turn, calls };
}

test("K35 (a): a cut after the model answered in between starts a new retry count; the turn survives", async () => {
  // cut, cut (2 retries), then the model answers a step and is cut again (count restarts), cut, cut (2 more), then it finishes
  const r = rig(["cut", "cut", "answer-then-cut", "cut", "cut", "answer"]);
  await executeWithRetryAndFallback(r.rt, r.session, r.turn, "click e32");
  assert.equal(r.turn.stop, undefined, "the turn was not ended");
  assert.deepEqual(r.calls, ["prompt", "continue", "continue", "continue", "continue", "continue"]);
});

test("K35 (a): more cuts than the budget with no answer between still end the turn in error (positive control)", async () => {
  const r = rig(Array.from({ length: MAX_PROVIDER_RETRIES + 1 }, () => "cut" as Step));
  await executeWithRetryAndFallback(r.rt, r.session, r.turn, "click e32");
  assert.equal(r.turn.stop?.kind, "error");
  assert.equal(r.calls.length, MAX_PROVIDER_RETRIES + 1);
});

test("K35 (a): an answer long before does not give a fresh budget: the count restarts only when the model answered since the last failure", async () => {
  // answer-then-cut resets once; then three cuts in a row use the budget and the fourth ends the turn
  const r = rig(["cut", "answer-then-cut", "cut", "cut", "cut"]);
  await executeWithRetryAndFallback(r.rt, r.session, r.turn, "click e32");
  assert.equal(r.turn.stop?.kind, "error");
  assert.equal(r.calls.length, 5);
});
