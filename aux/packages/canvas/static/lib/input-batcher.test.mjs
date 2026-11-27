import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canvasToCss,
  CDP_MODS,
  cdpMods,
  InputBatcher,
  MAX_BATCH_BYTES,
  MAX_BATCH_EVENTS,
  mouseButton,
  splitTextByUtf8Bytes,
} from "./input-batcher.mjs";

test("maps clicks at the 16:9 stage corners and centre onto the right CSS pixel", () => {
  assert.deepEqual(canvasToCss(0, 0, 1280, 720, 1280, 720), { x: 0, y: 0 });
  assert.deepEqual(canvasToCss(1280, 0, 1280, 720, 1280, 720), { x: 1280, y: 0 });
  assert.deepEqual(canvasToCss(0, 720, 1280, 720, 1280, 720), { x: 0, y: 720 });
  assert.deepEqual(canvasToCss(1280, 720, 1280, 720, 1280, 720), { x: 1280, y: 720 });
  assert.deepEqual(canvasToCss(640, 360, 1280, 720, 1280, 720), { x: 640, y: 360 });
  // a 16:9 canvas backing store of another size still hits the corners
  assert.deepEqual(canvasToCss(1920, 1080, 1920, 1080, 1280, 720), { x: 1280, y: 720 });
});

test("maps canvas px to CSS px and computes CDP mods bitmask", () => {
  // High-DPI canvas (2560x1440) mapped to 1280x720 CSS px
  assert.deepEqual(canvasToCss(640, 360, 2560, 1440, 1280, 720), { x: 320, y: 180 });
  // Clamps out-of-bounds values
  assert.deepEqual(canvasToCss(-20, 9999, 1280, 720, 1280, 720), { x: 0, y: 720 });
  // Scaled canvas (e.g. 640x360 canvas displaying 1280x720 CSS)
  assert.deepEqual(canvasToCss(320, 180, 640, 360, 1280, 720), { x: 640, y: 360 });

  assert.equal(cdpMods({}), 0);
  assert.equal(cdpMods({ altKey: true }), CDP_MODS.ALT);
  assert.equal(cdpMods({ ctrlKey: true }), CDP_MODS.CTRL);
  assert.equal(cdpMods({ metaKey: true }), CDP_MODS.META);
  assert.equal(cdpMods({ shiftKey: true }), CDP_MODS.SHIFT);
  assert.equal(cdpMods({ altKey: true, ctrlKey: true, metaKey: true, shiftKey: true }), 15);
  assert.equal(cdpMods({ ctrlKey: true, shiftKey: true }), 10);

  assert.equal(mouseButton(0), "left");
  assert.equal(mouseButton(1), "middle");
  assert.equal(mouseButton(2), "right");
});

test("coalesces mouse moves to at most 30/s and flushes every 50 ms", () => {
  let nowMs = 1000;
  let scheduled = [];
  let nextTimerId = 1;
  const batches = [];

  const batcher = new InputBatcher({
    paneId: "p-1",
    leaseId: "lease-1",
    login: "alice",
    onBatch: (b) => batches.push(b),
    now: () => nowMs,
    setTimer: (fn, ms) => {
      const id = nextTimerId++;
      scheduled.push({ id, fn, fireAt: nowMs + ms });
      return id;
    },
    clearTimer: (id) => {
      scheduled = scheduled.filter((t) => t.id !== id);
    },
  });

  // Push 50 moves over 50 ms (1 ms apart)
  for (let i = 0; i < 50; i++) {
    batcher.push({ type: "move", x: i * 10, y: i * 5, mods: 0 });
    nowMs += 1;
  }

  // Trigger the 50 ms timer
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].fireAt, 1050);
  scheduled.shift().fn();

  assert.equal(batches.length, 1);
  assert.equal(batches[0].events.length, 1);
  assert.deepEqual(batches[0].events[0], { type: "move", x: 490, y: 245, mods: 0 });
  assert.equal(batches[0].seq, 1);

  // Interleave down + moves within 33ms window over 200ms -> <= 30 moves/sec
  batches.length = 0;
  nowMs = 2000;
  for (let ms = 0; ms < 200; ms += 5) {
    nowMs = 2000 + ms;
    if (ms % 50 === 0) {
      batcher.push({ type: "down", x: ms, y: ms, button: "left", clicks: 1, mods: 0 });
    }
    batcher.push({ type: "move", x: ms + 1, y: ms + 1, mods: 0 });
    for (const t of [...scheduled]) {
      if (nowMs >= t.fireAt) {
        scheduled = scheduled.filter((x) => x.id !== t.id);
        t.fn();
      }
    }
  }
  nowMs = 2250;
  batcher.flush();

  const moveCount = batches.flatMap((b) => b.events).filter((e) => e.type === "move").length;
  // Over 200ms at 30/s max, at most 7 move events can be emitted (far fewer than the 40 pushed)
  assert.ok(moveCount >= 4 && moveCount <= 7, `expected 4..7 coalesced moves, got ${moveCount}`);
});

test("coalesced moves never go backwards: the newest sample wins over a parked one", () => {
  let nowMs = 1000;
  let scheduled = [];
  let nextTimerId = 1;
  const batches = [];
  const batcher = new InputBatcher({
    onBatch: (b) => batches.push(b),
    now: () => nowMs,
    setTimer: (fn, ms) => {
      const id = nextTimerId++;
      scheduled.push({ id, fn, fireAt: nowMs + ms });
      return id;
    },
    clearTimer: (id) => {
      scheduled = scheduled.filter((t) => t.id !== id);
    },
  });
  const runDue = () => {
    for (const t of [...scheduled]) {
      if (nowMs >= t.fireAt) {
        scheduled = scheduled.filter((x) => x.id !== t.id);
        t.fn();
      }
    }
  };

  batcher.push({ type: "down", x: 0, y: 0, button: "left", clicks: 1, mods: 0 });
  for (let x = 1; x <= 40; x++) {
    nowMs += 5;
    batcher.push({ type: "move", x, y: 0, mods: 0 });
    runDue();
  }
  batcher.push({ type: "up", x: 40, y: 0, button: "left", clicks: 1, mods: 0 });
  nowMs += 100;
  batcher.flush();

  const events = batches.flatMap((b) => b.events);
  const xs = events.filter((e) => e.type === "move").map((e) => e.x);
  for (let i = 1; i < xs.length; i++) {
    assert.ok(xs[i] > xs[i - 1], `move x went backwards: ${xs.join(",")}`);
  }
  assert.equal(xs[xs.length - 1], 40);
  assert.equal(events[events.length - 1].type, "up");
  assert.equal(batcher.pendingCount, 0);
});

test("enforces 64 events max and 8 KB max per batch", () => {
  let nowMs = 5000;
  const batches = [];
  const batcher = new InputBatcher({
    paneId: "p-1",
    leaseId: "lease-1",
    login: "alice",
    onBatch: (b) => batches.push(b),
    now: () => nowMs,
    setTimer: () => 1,
    clearTimer: () => {},
  });

  // Push 130 key_down events -> must split into batches of at most 64
  for (let i = 0; i < 130; i++) {
    batcher.push({ type: "key_down", key: "a", code: "KeyA", mods: 0 });
  }
  batcher.flush();

  assert.equal(batches.length, 3);
  assert.equal(batches[0].events.length, MAX_BATCH_EVENTS);
  assert.equal(batches[1].events.length, MAX_BATCH_EVENTS);
  assert.equal(batches[2].events.length, 2);
  assert.deepEqual(
    batches.map((b) => b.seq),
    [1, 2, 3]
  );

  // Push large text events (> 4 KB triggers 4 KB split, > 8 KB triggers batch split)
  batches.length = 0;
  const threeKb = "x".repeat(3000);
  batcher.push({ type: "text", text: threeKb });
  batcher.push({ type: "text", text: threeKb });
  batcher.push({ type: "text", text: threeKb });
  batcher.flush();

  assert.equal(batches.length, 2);
  for (const b of batches) {
    assert.ok(Buffer.byteLength(JSON.stringify(b), "utf8") <= MAX_BATCH_BYTES);
  }

  // Surrogate pair preservation when splitting > 4 KB text
  const emojiText = "😀".repeat(1500); // 6000 UTF-8 bytes
  const parts = splitTextByUtf8Bytes(emojiText, 4096);
  assert.equal(parts.join(""), emojiText);
  for (const part of parts) {
    assert.ok(Buffer.byteLength(part, "utf8") <= 4096);
  }
});
