// Recall latency bench (E03-S01 target: p95 <= 200 ms at 1M chunks; this seeds 50k). Not run in CI:
// TRELLIS_BENCH=1 node --test src/bench.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import type { LedgerEvent } from "@trellis/aux-sdk";
import { HashEmbedder } from "./embed.ts";
import { applyEvents } from "./projection.ts";
import { recall } from "./recall.ts";
import { fixture } from "./testdata/helpers.ts";

const N = Number(process.env.TRELLIS_BENCH_CHUNKS ?? 50_000);
const BASE = "deploy backup router printer invoice staging vault budget kernel cluster lease token rotate archive pipeline schema index network policy agent".split(" ");
// 2,000-word vocabulary drawn Zipf-like (rank r with weight 1/r), closer to real text than a flat small vocabulary.
const WORDS = Array.from({ length: 2000 }, (_, i) => `${BASE[i % BASE.length]}${i < BASE.length ? "" : Math.floor(i / BASE.length)}`);
const CUM: number[] = [];
WORDS.reduce((acc, _w, i) => (CUM.push(acc + 1 / (i + 1)), acc + 1 / (i + 1)), 0);
function zipf(u: number): string {
  const x = (u / 0xffffffff) * CUM[CUM.length - 1]!;
  let lo = 0;
  let hi = CUM.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (CUM[mid]! < x) lo = mid + 1;
    else hi = mid;
  }
  return WORDS[lo]!;
}

test("bench: p95 recall over a 50k-chunk node.db", { skip: process.env.TRELLIS_BENCH !== "1" }, async (t) => {
  const { db } = await fixture(t, { vectors: true });
  db.embeddings.setEmbedder(new HashEmbedder());
  await db.embeddings.whenIdle();
  db.embeddings.batchSize = 512;
  let rnd = 42;
  const next = () => (rnd = (Math.imul(rnd, 1103515245) + 12345) >>> 0);
  const events: LedgerEvent[] = [];
  for (let i = 1; i <= N; i++) {
    const words = Array.from({ length: 12 }, () => zipf(next())).join(" ");
    events.push({
      seq: i, event_id: `ev-${i}`, node_id: "n", ts: new Date(Date.UTC(2026, 9, 1) + i * 1000).toISOString(),
      agent_id: "a1", session_id: `s${i % 50}`, kind: "memory_write", principal: "agent:a1", sensitivity: "internal",
      payload: { item_id: `it-${i}`, op: "add", scope: "node", sensitivity: "internal", text: `${words} id-${i}`, source_event_ids: [`ev-${i}`] },
      payload_hash: "", prev_hash: "", hash: "",
    });
  }
  let t0 = performance.now();
  for (let i = 0; i < events.length; i += 5000) applyEvents(db, events.slice(i, i + 5000));
  const indexMs = performance.now() - t0;
  t0 = performance.now();
  await db.embeddings.catchUp();
  const embedMs = performance.now() - t0;
  assert.equal(db.status().chunks, N);
  const times: number[] = [];
  for (let i = 0; i < 100; i++) {
    const q = `${zipf(next())} ${WORDS[next() % WORDS.length]} id-${(next() % N) + 1}`;
    const s = performance.now();
    const hits = await recall(db, { text: q, agent_id: "a1", k: 5 });
    times.push(performance.now() - s);
    assert.ok(hits.length > 0);
  }
  times.sort((a, b) => a - b);
  const p95 = times[Math.floor(times.length * 0.95)]!;
  console.log(`BENCH chunks=${N} index_ms=${indexMs.toFixed(0)} embed_ms=${embedMs.toFixed(0)} recall_p50_ms=${times[50]!.toFixed(2)} recall_p95_ms=${p95.toFixed(2)}`);
});
