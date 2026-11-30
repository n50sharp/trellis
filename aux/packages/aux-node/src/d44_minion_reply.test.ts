// D44 (v0.11.1): both minion outlets show the clean text when the model leaks tool-call markup or says OK twice.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createMinionChat } from "./wire_ui_minion.ts";
import { createAgentTurnMinion } from "./minion_chat.ts";

const GARBLED = "OK OK<｜tool▁calls▁begin｜><｜tool▁call▁begin｜>function<｜tool▁sep｜>read\n```json\n{}\n```<｜tool▁call▁end｜><｜tool▁calls▁end｜>OK";

test("Agent Chat on the minion page shows OK, not the leaked markup", async () => {
  const chat = createMinionChat({
    turns: async () => ({ turn: async () => ({ stop_reason: "end", text: GARBLED }) }) as never,
    agent: async () => "a1",
  });
  const said = await chat.ask("Reply with just the word OK");
  assert.equal(said, "OK");
  assert.equal(chat.history().at(-1)?.text, "OK");
  const tagged = await createMinionChat({
    turns: async () => ({ turn: async () => ({ stop_reason: "end", text: "Done.<tool_call>{\"name\":\"x\"}</tool_call>" }) }) as never,
    agent: async () => "a1",
  }).ask("hi");
  assert.equal(tagged, "Done.");
});

test("the fleet agent_turn answer is clean too", async () => {
  const out: Record<string, unknown>[] = [];
  const m = createAgentTurnMinion({ runTurn: async () => GARBLED, send: async (_k, p) => void out.push(p), onError: (e) => { throw e; } });
  await m.handle({ request_id: "r1", command: "agent_turn", agent_turn: { prompt: "Reply with just the word OK", session_id: "s" } });
  assert.deepEqual((out[0] as { agent_turn_result: unknown }).agent_turn_result, { text: "OK" });
});
