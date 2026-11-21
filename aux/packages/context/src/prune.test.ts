import { test } from "node:test";
import assert from "node:assert/strict";
import { PREFIX, Seq, assistantEv, blobStore, toolEv, turn, userEv } from "./fixtures.ts";
import { HEAD_TOKENS, TAIL_TOKENS, blobMarker, digestOldToolResults, ledgerMarker, pruneToolResultText } from "./prune.ts";
import { estimateTokens, sha256Hex } from "./tokens.ts";
import { ContextCompiler } from "./view.ts";

function bigOutput(lines: number): string {
  return Array.from({ length: lines }, (_, i) => `line ${String(i).padStart(5, "0")} of the build log`).join("\n");
}

test("T0: a tool result at or under the threshold is unchanged", async () => {
  const r = await pruneToolResultText("small", { blobTokens: 10, countTokens: estimateTokens, eventId: "ev-1" });
  assert.deepEqual(r, { text: "small", pruned: false });
});

test("T0: a big tool result keeps head 600 + tail 300 tokens and gets a blob marker from putBlob", async () => {
  const full = bigOutput(2_000); // about 17k tokens
  const store = blobStore();
  const r = await pruneToolResultText(full, { blobTokens: 8_000, countTokens: estimateTokens, eventId: "ev-1", putBlob: store.putBlob });
  assert.equal(r.pruned, true);
  const sha = sha256Hex(full);
  assert.equal(r.blob, sha);
  assert.equal(new TextDecoder().decode(store.blobs.get(sha)), full, "full bytes stored");
  assert.ok(r.text.startsWith(full.slice(0, HEAD_TOKENS * 4)));
  assert.ok(!r.text.startsWith(full.slice(0, HEAD_TOKENS * 4 + 1)));
  const lines = r.text.split("\n");
  assert.equal(lines[lines.length - 1], blobMarker(sha));
  assert.equal(blobMarker(sha), `[blob:${sha}, use history_expand]`);
  const tailPart = lines.slice(0, -1).join("\n");
  assert.ok(tailPart.endsWith(full.slice(full.length - TAIL_TOKENS * 4)));
  assert.ok(estimateTokens(r.text) < HEAD_TOKENS + TAIL_TOKENS + 40);
});

test("T0 without putBlob: the marker points to the ledger event", async () => {
  const r = await pruneToolResultText(bigOutput(1_000), { blobTokens: 100, countTokens: estimateTokens, eventId: "ev-42" });
  assert.ok(r.text.endsWith(ledgerMarker("ev-42")));
  assert.equal(ledgerMarker("ev-42"), "[full output in ledger event ev-42, use history_expand]");
  assert.equal(r.blob, undefined);
});

test("ingest applies T0 to tool results and keeps the full text as source", async () => {
  const store = blobStore();
  const c = new ContextCompiler({ budget: 50_000, tool_result_blob_tokens: 800, putBlob: store.putBlob });
  const st = c.createState({ session_id: "s1", prefix: PREFIX });
  const seq = new Seq();
  const full = bigOutput(600);
  await c.ingest(st, userEv(seq, "t1", "build it"));
  await c.ingest(st, assistantEv(seq, "t1", "building", { id: "c1", name: "shell" }));
  const it = await c.ingest(st, toolEv(seq, "t1", "c1", "shell", full));
  assert.ok(it);
  assert.equal(it.toolName, "shell");
  assert.equal(it.sourceText, full);
  assert.equal(it.blob, sha256Hex(full));
  assert.ok(it.tokens < 1_000);
  assert.equal(store.blobs.size, 1);
});

test("before a summary, old tool outputs outside the tail are reduced to one line each", async () => {
  const c = new ContextCompiler({ budget: 50_000 });
  const st = c.createState({ session_id: "s1", prefix: PREFIX });
  const seq = new Seq();
  for (let i = 1; i <= 4; i++) await turn(c, st, seq, i, `step ${i}`, `result ${i} first line\n${"detail ".repeat(200)}`);
  const tailStart = 8; // turns 3 and 4 stay verbatim
  const before = st.items.slice(tailStart).map((i) => i.message);
  const reclaimed = digestOldToolResults(st.items, tailStart, estimateTokens);
  assert.ok(reclaimed > 0);
  for (const it of st.items.slice(0, tailStart).filter((i) => i.kind === "tool_result")) {
    assert.equal(it.digested, true);
    const t = (it.message as { content: Array<{ text: string }> }).content[0].text;
    assert.equal(t.split("\n").length, 1);
    assert.match(t, /^\[tool read_file: result \d first line \(\d+ tokens\) \[full output in ledger event ev-\d+, use history_expand\]\]$/);
  }
  assert.deepEqual(st.items.slice(tailStart).map((i) => i.message), before, "tail untouched");
  assert.equal(digestOldToolResults(st.items, tailStart, estimateTokens), 0, "idempotent");
});
