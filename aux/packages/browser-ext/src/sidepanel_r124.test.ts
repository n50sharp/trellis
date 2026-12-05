// R124 (Kheira v1.0.7): the add-on side panel's step lines: live under Thinking, folded into "N steps", /verbose on|off.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyChatPoll,
  type AssistChatMessage,
  buildChatItems,
  type ChatStepLine,
  getVerbose,
  parseChatCommand,
  setVerbose,
  type StorageLike,
  verboseAnswer,
} from "./sidepanel_api.ts";

const STEPS: ChatStepLine[] = [
  { kind: "skill", text: "opened skill: Turn on live flight" },
  { kind: "action", text: "clicked Live Flights" },
  { kind: "result", text: "failed: no field e7", ok: false },
  { kind: "approval", text: "waiting for your approval: Book the flight" },
];

test("R124: the poll's steps show in order under Thinking; none with verbose off", () => {
  const r = applyChatPoll({ messages: [], seen: null }, { working: true, steps: STEPS });
  assert.deepEqual(r.steps, STEPS);
  const items = buildChatItems([], { thinking: true, liveSteps: r.steps });
  assert.deepEqual(items.map((i) => i.key), ["thinking", "steps-live"]);
  assert.deepEqual(items[1]!.steps!.lines.map((l) => l.text), STEPS.map((s) => s.text));
  assert.equal(items[1]!.steps!.lines[2]!.failed, true);
  assert.deepEqual(buildChatItems([], { thinking: true, liveSteps: r.steps, verbose: false }).map((i) => i.key), ["thinking"]);
  assert.deepEqual(applyChatPoll({ messages: [], seen: null }, { working: false }).steps, []);
});

test("R124: a finished answer folds its steps into 'N steps' and opens again", () => {
  const msg: AssistChatMessage = { msg_id: "a1", role: "agent", text: "All set.", at: "2026-12-05T10:00:00Z", steps: STEPS };
  const folded = buildChatItems([msg], { thinking: false })[0]!;
  assert.equal(folded.steps!.label, "▸ 4 steps");
  assert.deepEqual(folded.steps!.lines, []);
  const open = buildChatItems([msg], { thinking: false, openFolds: new Set(["a1"]) })[0]!;
  assert.equal(open.steps!.open, true);
  assert.equal(open.steps!.lines.length, 4);
  assert.equal(buildChatItems([msg], { thinking: false, verbose: false })[0]!.steps, undefined);
});

test("R124: verbose is on by default, remembered per mission, and /verbose answers in plain words", () => {
  const m = new Map<string, string>();
  const storage: StorageLike = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
  assert.equal(getVerbose(storage, "m1"), true);
  setVerbose(storage, "m1", false);
  assert.equal(getVerbose(storage, "m1"), false);
  assert.equal(getVerbose(storage, "m2"), true);
  assert.deepEqual(parseChatCommand("/verbose off"), { name: "verbose", arg: "off" });
  assert.equal(verboseAnswer("off", true).next, false);
  assert.equal(verboseAnswer("ON", false).next, true);
  const ask = verboseAnswer("", true);
  assert.equal(ask.next, undefined);
  assert.match(ask.say, /^Steps are on\. Type \/verbose on or \/verbose off/);
});
