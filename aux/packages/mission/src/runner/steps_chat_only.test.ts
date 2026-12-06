// v1.0.8 Changi gate: a step that only posts in the chat is confirmed by the agent's reply, not by the app page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chatOnlyStep } from "./steps.ts";

const once = (instruction: string, done_when = "", goal = "") => ({ instruction, goal, done_when, kind: "once" as const });

test("the Changi run's last step is a chat-only step", () => {
  assert.equal(chatOnlyStep(once("Post the result in the chat: the flight number, the airline, the destination and a short summary of the track, and say plainly if no departing aircraft was found or if the feed was limited.", "a result line is posted in the chat")), true);
  assert.equal(chatOnlyStep(once("Report the findings to the owner in the mission chat")), true);
  assert.equal(chatOnlyStep(once("Summarise the result for the owner", "summary posted")), true);
});

test("app steps are not chat-only", () => {
  assert.equal(chatOnlyStep(once("Turn on Live Flights", "the Live Flights switch reads ON")), false);
  assert.equal(chatOnlyStep(once("Open the AI chat panel in God's Eye View", "the AI chat panel is open")), false);
  assert.equal(chatOnlyStep(once("Search for TGW684 and follow it", "the flight card shows TGW684")), false);
  assert.equal(chatOnlyStep({ ...once("Post a line in the chat at every check"), kind: "watch" }), false);
});
