// D110a (D108h review note): a command that needs longer than the 6 s default (it answered while exploring, then hit the client's 6 s in its
// test run) gets its own timeout, learned from how long it took while exploring (twice, at most 30 s). Pure: a fake fetch that answers late.
import assert from "node:assert/strict";
import { test } from "node:test";
import { toolClient, type ToolFetch } from "./tool_way.ts";
import type { ToolStep } from "./types.ts";

const step: ToolStep = { tool: "aircraft_in_area", args: {}, kind: "read" };
const slow = (ms: number): ToolFetch => async (_url, init) => {
  await new Promise((r) => setTimeout(r, ms));
  const body = JSON.parse(init?.body ?? "{}") as { method?: string };
  if (body.method === "initialize") return { status: 200, text: "{}", headers: { "mcp-session-id": "s1" } };
  if (body.method === "tools/call") return { status: 200, text: JSON.stringify({ result: { content: [{ type: "text", text: JSON.stringify({ aircraft: [1] }) }] } }) };
  return { status: 200, text: "{}" };
};

test("D110a: the default timeout cuts a slow command; its own learned timeout lets it answer, and the time it took is reported", async () => {
  const way = { via: "mcp" as const, endpoint: "/mcp" };
  const cut = await toolClient("http://app.test", slow(60), { timeoutMs: 100 }).call(way, step);
  assert.equal(cut.ok, false);
  assert.match(cut.error ?? "", /did not answer within/);
  const times: Array<[string, number, boolean]> = [];
  const learned = await toolClient("http://app.test", slow(60), { timeoutMs: 100, timeoutFor: (s) => (s.tool === "aircraft_in_area" ? 1000 : undefined), onTime: (s, ms, ok) => times.push([s.tool, ms, ok]) }).call(way, step);
  assert.equal(learned.ok, true);
  assert.equal(times.length, 1);
  assert.equal(times[0]![0], "aircraft_in_area");
  assert.ok(times[0]![1] >= 100, "three calls of 60 ms each");
  assert.equal(times[0]![2], true);
  // another command keeps the default
  const other = await toolClient("http://app.test", slow(60), { timeoutMs: 100, timeoutFor: (s) => (s.tool === "x" ? 1000 : undefined) }).call(way, step);
  assert.equal(other.ok, false);
});
