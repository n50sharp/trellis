// C6 (M3a): the memory.recall bus handler passes the rule-based plan on (queries, sources, max_capsules, date_hint)
// and the wire hit carries source, confidence and importance. docs/78-v110-design.md section 1 M3 points 1-3.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";

import { CoreClient, CoreError } from "@trellis/aux-sdk";

import { coreAppendFn, coreReadFn, MemoryService } from "./memory.ts";
import { startFakeCore, tempDir } from "./testutil.ts";

const NOW = Date.parse("2026-11-22T12:00:00.000Z");

test("memory.recall: queries fused, capsules capped, date_hint boosts the day; hits carry source, confidence, importance", async (t) => {
  const dir = tempDir(t);
  const core = await startFakeCore(dir);
  const client = new CoreClient({ endpoint: core.endpoint });
  let svc: MemoryService | null = null;
  try {
    const src = core.push({ kind: "user_msg", agent_id: "coder", session_id: "s1", ts: "2026-11-10T09:00:00.000Z", payload: { content: [{ type: "text", text: "set up the gateway" }] } });
    const item = (item_id: string, text: string, extra: Record<string, unknown> = {}) =>
      core.push({
        kind: "memory_write",
        agent_id: "coder",
        session_id: "s1",
        ts: "2026-11-10T10:00:00.000Z",
        payload: { item_id, op: "add", scope: "node", sensitivity: "internal", text, source_event_ids: [src.event_id], ...extra },
      });
    item("it-wg", "WireGuard gateway gw-fra uses MTU 1420 and listen port 51820", { confidence: 0.8, importance: 0.6 });
    item("it-other", "The office printer is on floor three");
    const cap = (capsule_id: string, ts: string, text: string) =>
      core.push({
        kind: "capsule_created",
        agent_id: "coder",
        session_id: "s1",
        ts,
        payload: { capsule_id, level: "day", covers: [1, 2], text, fields: { summary: text }, model: "m", prompt_version: 1 },
      });
    cap("cap-a", "2026-11-11T08:50:00.000Z", "Day summary 2026-11-10: set up the WireGuard gateway in Frankfurt");
    cap("cap-b", "2026-11-18T08:50:00.000Z", "Day summary 2026-11-17: WireGuard gateway review and printer move");

    svc = await MemoryService.open({
      stateDir: path.join(dir, "state"),
      embedder: "off",
      read: coreReadFn(client),
      append: coreAppendFn(client),
      now: () => NOW,
    });

    // follow-up: the raw prompt alone misses the item, the expanded query finds it
    const raw = "What MTU is configured?";
    const expanded = "Check the WireGuard gateway in Frankfurt. What MTU is configured?";
    const r1 = await svc.recall("coder", { query: raw, queries: [raw, expanded], sources: ["item"], session_id: "s1" });
    const wg = r1.hits.find((h) => h.ref === "it-wg");
    assert.ok(wg, JSON.stringify(r1.hits.map((h) => h.ref)));
    assert.equal(wg.source, "item");
    assert.equal(wg.confidence, 0.8);
    assert.equal(wg.importance, 0.6);
    const printer = await svc.recall("coder", { query: "office printer floor" });
    assert.equal(printer.hits[0]?.ref, "it-other");
    assert.equal(printer.hits[0]?.confidence, undefined, "no confidence on the item: none on the wire");
    assert.equal(printer.hits[0]?.importance, 0.5);

    // past episodes: at most max_capsules, the date window wins
    const r2 = await svc.recall("coder", {
      query: "WireGuard gateway day summary",
      sources: ["item", "capsule"],
      max_capsules: 1,
      date_hint: { from: "2026-11-17", to: "2026-11-17" },
    });
    const caps = r2.hits.filter((h) => h.source === "capsule");
    assert.equal(caps.length, 1, JSON.stringify(r2.hits.map((h) => h.ref)));
    assert.equal(caps[0]!.ref, "cap-b");

    // bad params are refused with E_BAD_REQUEST
    for (const bad of [
      { query: "x", queries: "not an array" },
      { query: "x", sources: ["item", "nope"] },
      { query: "x", max_capsules: -1 },
      { query: "x", date_hint: { from: "yesterday", to: "2026-11-17" } },
    ]) {
      await assert.rejects(
        () => svc!.recall("coder", bad),
        (err: unknown) => err instanceof CoreError && err.code === "E_BAD_REQUEST",
        JSON.stringify(bad),
      );
    }
  } finally {
    await svc?.close();
    await client.close();
    await core.close();
  }
});
