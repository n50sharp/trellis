// C18 (docs/78-v110-design.md 6.1, 6.4, 6.9 C18): the bus methods the background agent uses to act for another agent
// (core ledger.read lets an agent read only its own events). Writes carry payload.by = "background"; only the background
// agent may name another agent. Real node.db, real projection, the fake in-memory ledger (memory/src/testdata/helpers.ts).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import type { LedgerEvent } from "@trellis/aux-sdk";

import { fixture, type FakeLedger } from "../../memory/src/testdata/helpers.ts";
import { resetNodeBackground, nodeBackground } from "./background.ts";
import { actingFor, BACKGROUND_WRITER, MemoryService } from "./memory.ts";

async function open(t: Parameters<typeof fixture>[0]) {
  const { ledger, dir } = await fixture(t, { vectors: false });
  ledger.clock = Date.parse("2026-12-09T10:00:00.000Z");
  const homes = path.join(dir, "homes");
  const mem = await MemoryService.open({
    stateDir: path.join(dir, "state"),
    embedder: "off",
    read: ledger.read,
    append: ledger.append,
    agentHome: (a) => path.join(homes, a),
    now: () => ledger.clock,
  });
  t.after(async () => {
    await mem.close();
    resetNodeBackground();
  });
  return { ledger, mem, homes };
}

/** One finished turn of `agent` in `session` (FakeLedger.push leaves turn_id null: set it here). */
function turn(ledger: FakeLedger, agent: string, session: string, turnId: string, text: string): LedgerEvent[] {
  const evs = [
    ledger.userMsg(text, { agent_id: agent, session_id: session }),
    ledger.push({ kind: "tool_call", agent_id: agent, session_id: session, payload: { tool_call_id: "c1", tool: "shell", args: {} } }),
    ledger.assistantMsg("Done.", { agent_id: agent, session_id: session }),
    ledger.push({ kind: "turn_outcome", agent_id: agent, session_id: session, payload: { turn_id: turnId, session_id: session, agent_id: agent, goal: text, result: "done", steps: 1, tools_failed: 0, owner_signal: "none", ms: 1 } }),
  ];
  for (const e of evs) (e as { turn_id: string | null }).turn_id = turnId;
  return evs;
}

test("only the background agent may act for another agent; its writes carry by = background", async (t) => {
  assert.deepEqual(actingFor("overlord", {}, "m"), { agent: "overlord" });
  assert.deepEqual(actingFor("overlord", { agent: "overlord" }, "m"), { agent: "overlord" });
  assert.throws(() => actingFor("overlord", { agent: "worker" }, "m"), (e: Error & { code?: string }) => e.code === "E_FORBIDDEN");
  assert.deepEqual(actingFor(BACKGROUND_WRITER, { agent: "overlord" }, "m"), { agent: "overlord", by: "background" });
  assert.throws(() => actingFor(BACKGROUND_WRITER, { agent: "" }, "m"), (e: Error & { code?: string }) => e.code === "E_BAD_REQUEST");

  const { ledger, mem } = await open(t);
  const src = ledger.userMsg("I deploy with pnpm", { agent_id: "overlord", session_id: "s1" });
  await assert.rejects(() => mem.remember("worker", { agent: "overlord", text: "x", session_id: "s1", source_event_ids: [src.event_id] }), (e: Error & { code?: string }) => e.code === "E_FORBIDDEN");
  const r = await mem.remember(BACKGROUND_WRITER, { agent: "overlord", text: "Owner deploys with pnpm.", session_id: "s1", source_event_ids: [src.event_id] });
  const ev = ledger.events.find((e) => e.event_id === r.event_id)!;
  assert.equal(ev.agent_id, "overlord", "the fact is the agent's own");
  assert.equal((ev.payload as { by?: string }).by, "background");
  // the background-only methods refuse a chat agent
  for (const [m, call] of [
    ["history.turn", () => mem.historyTurn("overlord", { turn_id: "t" })],
    ["capsule.list", () => mem.capsuleList("overlord", {})],
    ["outcome.update", () => mem.outcomeUpdate("overlord", { payload: { update: true, turn_id: "t" } })],
    ["notes.write", () => mem.notesWrite("overlord", { agent: "overlord", action: "add", file: "memory", text: "x" })],
  ] as const) {
    await assert.rejects(call as () => Promise<unknown>, (e: Error & { code?: string }) => e.code === "E_FORBIDDEN", m);
  }
  assert.throws(() => mem.skillInUse("overlord", { skill: "x" }), (e: Error & { code?: string }) => e.code === "E_FORBIDDEN");
});

test("history.turn gives one turn's events (session from its outcome) and the owner's next message", async (t) => {
  const { ledger, mem } = await open(t);
  turn(ledger, "overlord", "s1", "t1", "fix the login");
  turn(ledger, "worker", "s9", "t9", "other agent");
  const next = turn(ledger, "overlord", "s1", "t2", "thanks, that works");
  const r = await mem.historyTurn(BACKGROUND_WRITER, { agent: "overlord", turn_id: "t1" });
  assert.deepEqual(r.events.map((e) => e.kind), ["user_msg", "tool_call", "assistant_msg", "turn_outcome"]);
  assert.ok(r.events.every((e) => e.turn_id === "t1" && e.agent_id === "overlord"));
  assert.equal(r.next_user_text, "thanks, that works");
  const last = await mem.historyTurn(BACKGROUND_WRITER, { agent: "overlord", turn_id: "t2" });
  assert.equal(last.next_user_text, undefined, "no later message yet");
  assert.equal(last.events[0]!.event_id, next[0]!.event_id);
  assert.deepEqual((await mem.historyTurn(BACKGROUND_WRITER, { agent: "overlord", turn_id: "nope" })).events, []);
});

test("capsule.append writes the agent's capsule (by = background) and capsule.list reads it back; only capsule_created", async (t) => {
  const { ledger, mem } = await open(t);
  ledger.push({ kind: "capsule_created", agent_id: "overlord", session_id: "s1", payload: { capsule_id: "c0", level: "segment" } });
  ledger.push({ kind: "capsule_created", agent_id: "worker", session_id: "s2", payload: { capsule_id: "w0", level: "segment" } });
  const r = await mem.capsuleAppend(BACKGROUND_WRITER, { agent: "overlord", events: [{ kind: "capsule_created", session_id: "s1", payload: { capsule_id: "c1", level: "day" } }] });
  assert.equal(r.event_ids.length, 1);
  const ev = ledger.events.find((e) => e.event_id === r.event_ids[0])!;
  assert.equal(ev.agent_id, "overlord");
  assert.equal((ev.payload as { by?: string }).by, "background");
  const list = await mem.capsuleList(BACKGROUND_WRITER, { agent: "overlord" });
  assert.deepEqual(list.events.map((e) => (e.payload as { capsule_id: string }).capsule_id), ["c0", "c1"]);
  await assert.rejects(() => mem.capsuleAppend(BACKGROUND_WRITER, { agent: "overlord", events: [{ kind: "memory_item", payload: {} }] }), (e: Error & { code?: string }) => e.code === "E_BAD_REQUEST");
  await assert.rejects(() => mem.capsuleAppend(BACKGROUND_WRITER, { agent: "overlord", events: [] }), (e: Error & { code?: string }) => e.code === "E_BAD_REQUEST");
});

test("outcome.update appends only an update turn_outcome (no review) as the agent's", async (t) => {
  const { ledger, mem } = await open(t);
  const ok = await mem.outcomeUpdate(BACKGROUND_WRITER, { agent: "overlord", payload: { turn_id: "t1", session_id: "s1", agent_id: "overlord", owner_signal: "thanks", update: true } });
  const ev = ledger.events.find((e) => e.event_id === ok.event_id)!;
  assert.equal(ev.kind, "turn_outcome");
  assert.equal(ev.agent_id, "overlord");
  assert.equal((ev.payload as { owner_signal: string; by: string }).owner_signal, "thanks");
  assert.equal((ev.payload as { by: string }).by, "background");
  for (const payload of [{ turn_id: "t1" }, { update: true }, { update: true, turn_id: "t1", review: "3 tool calls" }]) {
    await assert.rejects(() => mem.outcomeUpdate(BACKGROUND_WRITER, { agent: "overlord", payload }), (e: Error & { code?: string }) => e.code === "E_BAD_REQUEST");
  }
});

test("notes.write edits the agent's own notes file (ledgered as the agent's first) and waits while the agent is in a turn", async (t) => {
  const { ledger, mem, homes } = await open(t);
  const r = await mem.notesWrite(BACKGROUND_WRITER, { agent: "overlord", action: "add", file: "memory", text: "Deploys go through pnpm." });
  assert.equal(r.changed, true);
  const dir = path.join(homes, "overlord");
  const written = fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith(".md"));
  assert.ok(written.length >= 1, "a notes file in the agent's home");
  assert.ok(written.some((f) => fs.readFileSync(path.join(dir, f), "utf8").includes("Deploys go through pnpm.")));
  const ev = ledger.events.at(-1)!;
  assert.equal(ev.agent_id, "overlord");
  assert.equal((ev.payload as { by?: string }).by, "background");
  await assert.rejects(() => mem.notesWrite(BACKGROUND_WRITER, { action: "add", file: "memory", text: "x" }), (e: Error & { code?: string }) => e.code === "E_BAD_REQUEST", "the agent must be named");

  // design 6.4: the agent's notes are in use while it has a turn running
  nodeBackground().gate.onBusEvent({ agent: "overlord", turn_id: "x", session_id: "s", type: "turn_start" });
  await assert.rejects(() => mem.notesWrite(BACKGROUND_WRITER, { agent: "overlord", action: "add", file: "memory", text: "later" }), (e: Error & { code?: string }) => e.code === "E_CONFLICT");
  nodeBackground().gate.onBusEvent({ agent: "overlord", turn_id: "x", session_id: "s", type: "turn_end" });
  assert.equal((await mem.notesWrite(BACKGROUND_WRITER, { agent: "overlord", action: "add", file: "memory", text: "later" })).changed, true);
});

test("skill.in_use answers from the node's gate", async (t) => {
  const { mem } = await open(t);
  assert.deepEqual(mem.skillInUse(BACKGROUND_WRITER, { skill: "ship-it" }), { in_use: false });
  const off = nodeBackground().gate.addInUse((ref) => ref === "skill:ship-it");
  assert.deepEqual(mem.skillInUse(BACKGROUND_WRITER, { skill: "ship-it" }), { in_use: true });
  off();
});
