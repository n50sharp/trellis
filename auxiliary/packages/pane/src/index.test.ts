import assert from "node:assert/strict";
import { test } from "node:test";

import { PANE_ERROR_CODES, isPaneErrorCode, type FrameSource, type LeaseReply, type RawFrame } from "./index.ts";

test("pane error codes are unique snake_case and include the spec 008 codes", () => {
  assert.equal(new Set(PANE_ERROR_CODES).size, PANE_ERROR_CODES.length);
  for (const c of PANE_ERROR_CODES) assert.match(c, /^[a-z]+(_[a-z]+)*$/);
  for (const c of ["stale_ref", "controller_paused", "url_blocked", "action_blocked"]) assert.ok(isPaneErrorCode(c), c);
  assert.equal(isPaneErrorCode("E_FORBIDDEN"), false);
});

test("the design 10.9 interfaces can be implemented as written", async () => {
  const frame: RawFrame = { jpeg: new Uint8Array([0xff, 0xd8]), w: 2, h: 1, cssW: 2, cssH: 1, scale: 1, scrollX: 0, scrollY: 0, tMs: 5 };
  const seen: RawFrame[] = [];
  const src: FrameSource = {
    kind: "cdp",
    start: async (_profile, onFrame) => { await onFrame(frame); },
    stop: async () => {},
    thumb: async () => frame,
    input: async () => {},
    maskBoxes: async () => "unknown",
  };
  await src.start("full", async (f) => { seen.push(f); });
  assert.deepEqual(seen, [frame]);
  assert.equal(await src.maskBoxes(), "unknown");
  const reply: LeaseReply = { ok: false, error: "E_CONFLICT", holder: "human:owner" };
  assert.equal(reply.ok, false);
});
