import { test } from "node:test";
import assert from "node:assert/strict";
import { PREFIX, Seq, assistantEv, blobStore, toolEv, turn, userEv } from "./fixtures.ts";
import { HEAD_TOKENS, TAIL_TOKENS, blobMarker, digestOldToolResults, dropOlderPictures, ledgerMarker, pictureDroppedLine, pruneToolResultText } from "./prune.ts";
import type { Message, ViewItem } from "./types.ts";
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

// ---- v1.4.0 cu4: only the newest picture of each window stays (docs/v1.4.0/cu0-computer-use-design.md 5 "Cost of pictures") ----

function picItem(seq: number, window: string, at: string, data: string): ViewItem {
  const message = {
    role: "toolResult",
    toolCallId: `c${seq}`,
    toolName: "desktop_snapshot",
    content: [{ type: "text", text: `snapshot of ${window}` }, { type: "image", data, mimeType: "image/jpeg" }],
    details: { tool: "desktop_snapshot", isError: false, picture: { window, at, sha256: sha256Hex(data), mediaType: "image/jpeg", shown: true } },
    isError: false,
    timestamp: seq,
  } as unknown as Message;
  return { event_id: `ev-${seq}`, seq, kind: "tool_result", message, tokens: 5, toolName: "desktop_snapshot", sourceText: `snapshot of ${window}` };
}

const images = (items: ViewItem[]) => items.flatMap((it) => ((it.message as { content: unknown }).content as Array<{ type: string; data?: string }>).filter((b) => b.type === "image"));

test("cu4: only the newest picture of each window stays; older ones become one text line", () => {
  const items: ViewItem[] = [
    picItem(1, "Notepad", "10:42:05", "AAAA1111"),
    picItem(2, "Calculator", "10:42:07", "BBBB2222"),
    { event_id: "ev-3", seq: 3, kind: "user_msg", message: { role: "user", content: [{ type: "text", text: "again" }], timestamp: 3 }, tokens: 1, sourceText: "again" },
    picItem(4, "Notepad", "10:43:00", "CCCC3333"),
  ];
  const dropped = dropOlderPictures(items, estimateTokens);
  assert.equal(dropped, 1);
  assert.deepEqual(images(items).map((b) => b.data), ["BBBB2222", "CCCC3333"], "the newest of each window stays");
  const old = items[0]!.message as { content: Array<{ type: string; text?: string }>; details: { picture: { sha256: string } } };
  assert.deepEqual(old.content, [{ type: "text", text: "snapshot of Notepad" }, { type: "text", text: "[picture of Notepad at 10:42:05 dropped]" }]);
  assert.equal(old.details.picture.sha256, sha256Hex("AAAA1111"), "the sha256 is kept");
  assert.ok(!JSON.stringify(items[0]).includes("AAAA1111"), "the bytes are not");
  assert.equal(items[0]!.tokens, estimateTokens("snapshot of Notepad\n[picture of Notepad at 10:42:05 dropped]"));
  assert.equal(pictureDroppedLine("Notepad", "10:42:05"), "[picture of Notepad at 10:42:05 dropped]");
  assert.equal(dropOlderPictures(items, estimateTokens), 0, "idempotent");
  items.push(picItem(5, "Calculator", "10:44:00", "DDDD4444"));
  assert.equal(dropOlderPictures(items, estimateTokens), 1);
  assert.deepEqual(images(items).map((b) => b.data), ["CCCC3333", "DDDD4444"]);
});

test("cu4: a picture in a tool result reaches the next model request, one per window (real ingest + build path)", async () => {
  const c = new ContextCompiler({ budget: 50_000 });
  const st = c.createState({ session_id: "s1", prefix: PREFIX });
  const seq = new Seq();
  await c.ingest(st, userEv(seq, "t1", "look at notepad and the calculator"));
  const shots = [
    ["c1", "Notepad", "10:42:05", "AAAA1111"],
    ["c2", "Calculator", "10:42:30", "BBBB2222"],
    ["c3", "Notepad", "10:43:00", "CCCC3333"],
  ] as const;
  for (const [id, window, at, data] of shots) {
    await c.ingest(st, assistantEv(seq, "t1", "looking", { id, name: "desktop_snapshot" }));
    // the payload agent-runtime session_store sends at message_end: the in-memory content (with the picture) and its details
    const ev = toolEv(seq, "t1", id, "desktop_snapshot", "");
    const picture = { window, at, sha256: sha256Hex(data), mediaType: "image/jpeg", shown: true };
    await c.ingest(st, { ...ev, payload: { ...ev.payload, content: [{ type: "text", text: `snapshot of ${window}` }, { type: "image", data, mimeType: "image/jpeg" }], picture } });
  }
  const req = c.build(st, { turn_id: "t1" });
  const blocks = req.flatMap((m) => (Array.isArray((m as { content: unknown }).content) ? (m as { content: Array<{ type: string; data?: string; text?: string }> }).content : []));
  assert.deepEqual(blocks.filter((b) => b.type === "image").map((b) => b.data), ["BBBB2222", "CCCC3333"], "the newest picture of each window, nothing older");
  assert.ok(blocks.some((b) => b.text === "[picture of Notepad at 10:42:05 dropped]"));
  assert.ok(!JSON.stringify(req).includes("AAAA1111"), "the older picture's bytes are gone from the request");

  // a rebuild from the ledger (content without bytes) brings no picture back
  const st2 = c.createState({ session_id: "s2", prefix: PREFIX });
  await c.ingest(st2, userEv(seq, "t2", "again"));
  await c.ingest(st2, assistantEv(seq, "t2", "looking", { id: "c9", name: "desktop_snapshot" }));
  await c.ingest(st2, toolEv(seq, "t2", "c9", "desktop_snapshot", "snapshot of Notepad"));
  assert.ok(!JSON.stringify(c.build(st2, { turn_id: "t2" })).includes('"image"'));
});
