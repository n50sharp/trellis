import { test } from "node:test";
import assert from "node:assert/strict";
import { HashEmbedder } from "./embed.ts";
import {
  BuiltinProvider,
  ProviderRegistry,
  type ExportFilter,
  type MemCtx,
  type MemoryInput,
  type MemoryItem,
  type MemoryItemRef,
  type MemoryProvider,
  type ProviderRecallQuery,
} from "./providers.ts";
import type { RecallHit } from "./recall.ts";
import { fixture, NOW } from "./testdata/helpers.ts";

/** A second provider at the process edge (stands in for an outside adapter): a fixed list, word-overlap ranking. */
class ListProvider implements MemoryProvider {
  readonly id: string;
  items: { text: string; ref: string }[];
  fail = false;

  constructor(id: string, items: { text: string; ref: string }[]) {
    this.id = id;
    this.items = items;
  }

  async retain(items: MemoryInput[]): Promise<MemoryItemRef[]> {
    return items.map((it, i) => {
      const ref = `${this.id}-${this.items.length + i}`;
      this.items.push({ text: it.text, ref });
      return { item_id: ref, provider: this.id };
    });
  }

  async recall(q: ProviderRecallQuery): Promise<RecallHit[]> {
    if (this.fail) throw new Error("adapter down");
    const words = new Set(q.text.toLowerCase().split(/\W+/).filter(Boolean));
    return this.items
      .map((it) => ({ it, n: it.text.toLowerCase().split(/\W+/).filter((w) => words.has(w)).length }))
      .filter((x) => x.n > 0)
      .sort((a, b) => b.n - a.n)
      .slice(0, q.k ?? 5)
      .map(({ it, n }) => ({
        ref: it.ref,
        text: it.text,
        source: "item" as const,
        provider: this.id,
        score: n,
        scope: "node" as const,
        sensitivity: "internal" as const,
        valid_from: "2026-11-01T00:00:00.000Z",
        valid_to: null,
        source_event_ids: [`ext:${it.ref}`],
        tokens: Math.ceil(it.text.length / 4),
      }));
  }

  async forget(): Promise<void> {}

  async *export(_f: ExportFilter, _c: MemCtx): AsyncIterable<MemoryItem> {}
}

test("two providers active: recall fans out, merges by RRF with provenance, drops duplicate text", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: true });
  db.embeddings.setEmbedder(new HashEmbedder());
  await db.embeddings.whenIdle();
  const builtin = new BuiltinProvider({ db, append: ledger.append, now: () => NOW });
  const ext = new ListProvider("ext", [
    { ref: "x1", text: "The office printer is on floor three" },
    { ref: "x2", text: "Printer toner is ordered from Acme" },
    { ref: "x3", text: "the backup window is 02:00 UTC!" },
  ]);
  const errors: string[] = [];
  const reg = new ProviderRegistry({ onError: (id) => errors.push(id) });
  reg.register(builtin);
  reg.register(ext);
  assert.deepEqual(reg.list(), ["builtin", "ext"]);

  const ctx = { agent_id: "a1", session_id: "s1" };
  const src = ledger.userMsg("facts");
  const refs = await reg.retain(
    [
      { text: "The backup window is 02:00 UTC", source_event_ids: [src.event_id] },
      { text: "The printer driver is version 7.2", source_event_ids: [src.event_id] },
    ],
    ctx,
  );
  assert.equal(refs.length, 2);
  assert.ok(refs.every((r) => r.provider === "builtin" && r.event_id !== undefined));

  const hits = await reg.recall({ text: "printer backup window", k: 10 }, ctx);
  const providers = new Set(hits.map((h) => h.provider));
  assert.deepEqual(providers, new Set(["builtin", "ext"]));
  // provenance kept per hit
  for (const h of hits) {
    assert.ok(h.source_event_ids.length > 0);
    if (h.provider === "ext") assert.match(h.source_event_ids[0]!, /^ext:/);
    else assert.equal(h.source_event_ids[0], src.event_id);
  }
  // "the backup window is 02:00 UTC!" duplicates the builtin item after normalisation: kept once
  const backup = hits.filter((h) => /backup window/i.test(h.text));
  assert.equal(backup.length, 1);
  // a hit both providers return ranks first (two RRF contributions)
  assert.match(hits[0]!.text, /backup window/i);
  assert.ok(hits.every((h, i) => i === 0 || hits[i - 1]!.score >= h.score));
  assert.ok(hits.every((h) => typeof h.provider_score === "number"));

  // one provider failing does not fail recall
  ext.fail = true;
  const partial = await reg.recall({ text: "printer", k: 5 }, ctx);
  assert.ok(partial.length > 0 && partial.every((h) => h.provider === "builtin"));
  assert.deepEqual(errors, ["ext"]);

  // max_tokens applies once to the merged list
  ext.fail = false;
  const cut = await reg.recall({ text: "printer backup window", k: 10, max_tokens: 10 }, ctx);
  assert.ok(cut.reduce((n, h) => n + h.tokens, 0) <= 10);
});

test("BuiltinProvider: forget closes with a reason (ledger first), export lists own items", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  const p = new BuiltinProvider({ db, append: ledger.append });
  const reg = new ProviderRegistry();
  reg.register(p);
  const ctx = { agent_id: "a1" };
  const [ref] = await reg.retain([{ text: "temporary fact about lunch", source_event_ids: ["e1"] }], ctx);
  await reg.retain([{ text: "a2 fact", source_event_ids: ["e1"] }], { agent_id: "a2" });
  assert.equal((await reg.recall({ text: "lunch", k: 5 }, ctx)).length, 1);
  await reg.forget({ item_id: ref!.item_id, provider: "builtin" }, "user asked", ctx);
  const last = ledger.events.at(-1)!;
  assert.equal(last.kind, "memory_write");
  assert.deepEqual([(last.payload as { op: string }).op, (last.payload as { reason: string }).reason], ["close", "user asked"]);
  assert.equal((await reg.recall({ text: "lunch", k: 5 }, ctx)).length, 0);
  assert.equal((await reg.recall({ text: "lunch", k: 5, include_closed: true }, ctx)).length, 1);
  const row = db.db.prepare("SELECT close_reason FROM memory_items WHERE item_id = ?").get(ref!.item_id) as { close_reason: string };
  assert.equal(row.close_reason, "user asked");

  const all: MemoryItem[] = [];
  for await (const it of reg.export({ include_closed: true }, ctx)) all.push(it);
  assert.deepEqual(all.map((i) => [i.item_id, i.provider, i.agent_id]), [[ref!.item_id, "builtin", "a1"]]);
  const open: MemoryItem[] = [];
  for await (const it of reg.export({}, ctx)) open.push(it);
  assert.equal(open.length, 0);
  assert.throws(() => reg.register(p), /already registered/);
});
