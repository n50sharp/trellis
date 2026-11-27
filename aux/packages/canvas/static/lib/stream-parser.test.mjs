import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeFrameMessage, FrameStreamParser, parseFrameStream } from "./stream-parser.mjs";

test("parses single frame and empty-body overlay message", () => {
  const parser = new FrameStreamParser();
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
  const frameBytes = encodeFrameMessage({ kind: "live.frame", pane_id: "p-1", seq: 1, t_ms: 100 }, jpeg);
  const overlayBytes = encodeFrameMessage({ kind: "live.overlay", item: "nav", t_ms: 110, origin: "http://shop", path: "/" });

  const combined = new Uint8Array(frameBytes.byteLength + overlayBytes.byteLength);
  combined.set(frameBytes, 0);
  combined.set(overlayBytes, frameBytes.byteLength);

  const msgs = parser.push(combined);
  parser.finish();

  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].header.kind, "live.frame");
  assert.equal(msgs[0].header.body_len, jpeg.byteLength);
  assert.deepEqual(msgs[0].body, jpeg);
  assert.equal(msgs[1].header.kind, "live.overlay");
  assert.equal(msgs[1].header.item, "nav");
  assert.equal(msgs[1].body.byteLength, 0);
  assert.equal(parser.pendingBytes, 0);
});

test("handles arbitrary 1-byte and split-boundary chunks", () => {
  const m1 = encodeFrameMessage(
    { kind: "live.frame", pane_id: "p-1", seq: 1, t_ms: 10, w: 1280, h: 720 },
    new Uint8Array([10, 20, 30, 40, 50])
  );
  const m2 = encodeFrameMessage(
    { kind: "live.overlay", item: "action", event_id: "ev-1", step: 1, t_ms: 20, label: "Search" },
    new Uint8Array(0)
  );
  const m3 = encodeFrameMessage(
    { kind: "live.frame", pane_id: "p-1", seq: 2, t_ms: 30 },
    new Uint8Array([99, 98, 97])
  );

  const wire = new Uint8Array(m1.byteLength + m2.byteLength + m3.byteLength);
  wire.set(m1, 0);
  wire.set(m2, m1.byteLength);
  wire.set(m3, m1.byteLength + m2.byteLength);

  // Feed 1 byte at a time (including empty chunks)
  const parser1 = new FrameStreamParser();
  const out1 = [];
  for (let i = 0; i < wire.byteLength; i++) {
    out1.push(...parser1.push(new Uint8Array(0)));
    out1.push(...parser1.push(wire.subarray(i, i + 1)));
  }
  parser1.finish();
  assert.equal(out1.length, 3);
  assert.deepEqual(out1[0].body, new Uint8Array([10, 20, 30, 40, 50]));
  assert.equal(out1[1].header.event_id, "ev-1");
  assert.deepEqual(out1[2].body, new Uint8Array([99, 98, 97]));

  // Feed arbitrary multi-byte split points (2, 7, 13, rest)
  const parser2 = new FrameStreamParser();
  const splits = [2, 9, 22, 55, wire.byteLength];
  const out2 = [];
  let prev = 0;
  for (const end of splits) {
    if (end > prev) {
      out2.push(...parser2.push(wire.subarray(prev, Math.min(end, wire.byteLength))));
      prev = end;
    }
  }
  if (prev < wire.byteLength) {
    out2.push(...parser2.push(wire.subarray(prev)));
  }
  parser2.finish();
  assert.equal(out2.length, 3);
  assert.equal(out2[0].header.seq, 1);
  assert.equal(out2[2].header.seq, 2);
});

test("parseFrameStream reads from ReadableStream with split chunks", async () => {
  const m1 = encodeFrameMessage({ kind: "live.frame", seq: 1, t_ms: 1 }, new Uint8Array([1, 2, 3]));
  const m2 = encodeFrameMessage({ kind: "live.overlay", item: "lease", t_ms: 2, state: "human", holder: "alice" });
  const all = new Uint8Array(m1.byteLength + m2.byteLength);
  all.set(m1, 0);
  all.set(m2, m1.byteLength);

  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(all.subarray(0, 3));
      controller.enqueue(all.subarray(3, 19));
      controller.enqueue(all.subarray(19));
      controller.close();
    },
  });

  const received = [];
  for await (const msg of parseFrameStream(stream)) {
    received.push(msg);
  }
  assert.equal(received.length, 2);
  assert.deepEqual(received[0].body, new Uint8Array([1, 2, 3]));
  assert.equal(received[1].header.holder, "alice");
});

test("rejects truncated stream, invalid header length, and oversized body_len", () => {
  const parser = new FrameStreamParser({ maxHeaderBytes: 128, maxBodyBytes: 16 });
  const msg = encodeFrameMessage({ kind: "live.frame", seq: 1 }, new Uint8Array([1, 2, 3, 4]));
  parser.push(msg.subarray(0, msg.byteLength - 1));
  assert.throws(() => parser.finish(), /truncated/);

  const zeroLen = new Uint8Array([0, 0, 0, 0]);
  assert.throws(() => new FrameStreamParser().push(zeroLen), /invalid frame header length/);

  const bigBody = encodeFrameMessage({ kind: "live.frame", body_len: 32 }, new Uint8Array(32));
  assert.throws(() => new FrameStreamParser({ maxBodyBytes: 16 }).push(bigBody), /invalid frame body_len/);
});
