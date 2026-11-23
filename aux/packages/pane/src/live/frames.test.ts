import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { FRAME_CAP_BYTES, FrameLoop, jpegSize, SCREENCAST_PARAMS } from "./frames.ts";
import { SerialPublisher } from "./publish.ts";
import { FakeCdp, FakeClock, FakeCore, fakeJpeg, flush } from "./testkit.ts";
import { WatchTracker } from "./watch.ts";

const META = { deviceWidth: 1280, deviceHeight: 800, scrollOffsetX: 0, scrollOffsetY: 340, timestamp: 1763892723.5,
  pageScaleFactor: 1, offsetTop: 0 };

function frame(sessionId: number, jpeg = fakeJpeg(1280, 800)) {
  return { data: Buffer.from(jpeg).toString("base64"), metadata: META, sessionId };
}

function setup() {
  const clock = new FakeClock();
  const core = new FakeCore();
  const cdp = new FakeCdp();
  const log: string[] = [];
  core.log = log;
  cdp.log = log;
  let tMs = 1000;
  const loop = new FrameLoop({
    cdp, publisher: new SerialPublisher(core, () => clock.now()), paneId: "p-1", clock,
    paneClock: () => tMs, state: () => ({ step: 3, lease: { state: "agent", holder: "agent:a1" } }),
  });
  const watch = new WatchTracker({ paneId: "p-1", clock, onChange: (a) => void loop.setActive(a) });
  watch.attach(core);
  const watchMsg = () => core.deliver("live.watch", { viewer_id: "v1", pane_id: "p-1", profile: "full" });
  return { clock, core, cdp, loop, watch, log, watchMsg, setT: (t: number) => (tMs = t) };
}

async function settle(loop: FrameLoop) {
  for (let i = 0; i < 5; i++) {
    await flush();
    await loop.idle();
  }
}

describe("FrameLoop", () => {
  test("no watch: no screencast, frames never published nor acked", async () => {
    const { cdp, core, loop } = setup();
    cdp.emit("Page.screencastFrame", frame(1));
    await settle(loop);
    assert.equal(cdp.callsOf("Page.startScreencast").length, 0);
    assert.equal(core.published.length, 0);
    assert.equal(cdp.callsOf("Page.screencastFrameAck").length, 0);
    assert.equal(loop.stats.ignored, 1);
  });

  test("watch starts the screencast with the slice params; frame stamped and acked only after publish", async () => {
    const { cdp, core, loop, log, watchMsg } = setup();
    watchMsg();
    await settle(loop);
    assert.deepEqual(cdp.callsOf("Page.startScreencast")[0]!.params,
      { format: "jpeg", quality: 70, maxWidth: 1280, maxHeight: 800 });
    assert.deepEqual(SCREENCAST_PARAMS.quality, 70);
    let open!: () => void;
    core.gate = new Promise((r) => (open = r));
    cdp.emit("Page.screencastFrame", frame(7));
    await settle({ idle: () => Promise.resolve() } as never);
    assert.equal(cdp.callsOf("Page.screencastFrameAck").length, 0, "no ack while publish is pending");
    open();
    await settle(loop);
    const acks = cdp.callsOf("Page.screencastFrameAck");
    assert.equal(acks.length, 1);
    assert.deepEqual(acks[0]!.params, { sessionId: 7 });
    assert.ok(log.indexOf("published:live.frame") < log.indexOf("cdp:Page.screencastFrameAck"), log.join(","));
    const h = core.published[0]!.header;
    assert.equal(h.kind, "live.frame");
    assert.equal(h.pane_id, "p-1");
    assert.equal(h.body_type, "image/jpeg");
    assert.equal(h.t_ms, 1000);
    assert.equal(h.step, 3);
    assert.deepEqual(h.lease, { state: "agent", holder: "agent:a1" });
    assert.equal(h.w, 1280);
    assert.equal(h.h, 800);
    assert.equal(h.css_w, 1280);
    assert.equal(h.scale, 1);
    assert.equal(h.scroll_y, 340);
    assert.equal(h.cdp_ts, META.timestamp);
    assert.equal(h.profile, "full");
    assert.equal(h.source, "cdp");
    assert.equal(h.quality, 70);
    assert.equal(h.masked, 0);
  });

  test("watch expiry stops the screencast; later frames are not published", async () => {
    const { cdp, core, loop, clock, watchMsg } = setup();
    watchMsg();
    await settle(loop);
    clock.advance(4_000);
    await settle(loop);
    watchMsg(); // renewal
    clock.advance(14_000);
    await settle(loop);
    assert.equal(cdp.callsOf("Page.stopScreencast").length, 0);
    clock.advance(1_000);
    await settle(loop);
    assert.equal(cdp.callsOf("Page.stopScreencast").length, 1);
    assert.equal(loop.isRunning, false);
    const before = core.published.length;
    cdp.emit("Page.screencastFrame", frame(9));
    clock.advance(20_000);
    await settle(loop);
    assert.equal(core.published.length, before, "20 s after the stream closes, no frames");
    assert.equal(cdp.callsOf("Page.screencastFrameAck").length, 0);
  });

  test("keep-alive frame every 5 s while watched and idle", async () => {
    const { cdp, core, loop, clock, watchMsg } = setup();
    cdp.responses.set("Page.captureScreenshot", () => ({ data: Buffer.from(fakeJpeg(1280, 800)).toString("base64") }));
    cdp.responses.set("Page.getLayoutMetrics", () => ({ cssVisualViewport: { clientWidth: 1280, clientHeight: 800, pageX: 0, pageY: 0 } }));
    watchMsg();
    await settle(loop);
    clock.advance(4_999);
    await settle(loop);
    assert.equal(core.published.length, 0);
    clock.advance(1);
    await settle(loop);
    assert.equal(core.published.length, 1);
    assert.equal(loop.stats.keepalive, 1);
    watchMsg();
    clock.advance(5_000);
    await settle(loop);
    assert.equal(core.published.length, 2);
    assert.equal(core.published[1]!.header.cdp_ts, undefined);
  });

  test("a frame over 512 KB is re-encoded at a lower quality", async () => {
    const { cdp, core, loop, watchMsg } = setup();
    cdp.responses.set("Page.captureScreenshot", (p) =>
      ({ data: Buffer.from(fakeJpeg(1280, 800, p.quality === 50 ? FRAME_CAP_BYTES + 10 : 200_000)).toString("base64") }));
    watchMsg();
    await settle(loop);
    cdp.emit("Page.screencastFrame", frame(2, fakeJpeg(1280, 800, FRAME_CAP_BYTES + 1)));
    await settle(loop);
    const shots = cdp.callsOf("Page.captureScreenshot").map((c) => c.params.quality);
    assert.deepEqual(shots, [50, 35]);
    assert.equal(core.published.length, 1);
    assert.equal(core.published[0]!.header.quality, 35);
    assert.ok(core.published[0]!.body.byteLength <= FRAME_CAP_BYTES);
    assert.equal(cdp.callsOf("Page.screencastFrameAck").length, 1);
    assert.equal(loop.stats.reencoded, 1);
  });

  test("a failed re-encode capture is counted and never stalls later frames or the keep-alive", async () => {
    const { cdp, core, loop, clock, watchMsg } = setup();
    let calls = 0;
    cdp.responses.set("Page.captureScreenshot", () => {
      if (calls++ === 0) throw new Error("E_CDP");
      return { data: Buffer.from(fakeJpeg(1280, 800, 200_000)).toString("base64") };
    });
    watchMsg();
    await settle(loop);
    cdp.emit("Page.screencastFrame", frame(5, fakeJpeg(1280, 800, FRAME_CAP_BYTES + 1)));
    await settle(loop);
    cdp.emit("Page.screencastFrame", frame(6, fakeJpeg(1280, 800, FRAME_CAP_BYTES + 1)));
    await settle(loop);
    assert.equal(loop.stats.errors, 1);
    assert.equal(core.published.length, 2);
    assert.deepEqual(core.published.map((p) => p.header.quality), [35, 50]);
    assert.deepEqual(cdp.callsOf("Page.screencastFrameAck").map((c) => c.params.sessionId), [5, 6]);
    watchMsg();
    clock.advance(5_000);
    await settle(loop);
    assert.equal(loop.stats.keepalive, 1, "keep-alive still runs after the failure");
    assert.equal(core.published.length, 3);
  });

  test("an unexpected throw in frame handling never poisons the frame chain", async () => {
    const clock = new FakeClock();
    const core = new FakeCore();
    const cdp = new FakeCdp();
    let boom = true;
    const loop = new FrameLoop({
      cdp, publisher: new SerialPublisher(core, () => clock.now()), paneId: "p-1", clock, paneClock: () => 0,
      state: () => {
        if (boom) { boom = false; throw new Error("state boom"); }
        return { step: 1, lease: { state: "agent", holder: "agent:a1" } };
      },
    });
    await loop.setActive(true);
    cdp.emit("Page.screencastFrame", frame(8));
    await settle(loop);
    cdp.emit("Page.screencastFrame", frame(9));
    await settle(loop);
    assert.equal(loop.stats.errors, 1);
    assert.equal(core.published.length, 1);
    assert.deepEqual(cdp.callsOf("Page.screencastFrameAck").map((c) => c.params.sessionId), [8, 9]);
  });

  test("publish failure still acks (the source must not stall)", async () => {
    const { cdp } = setup();
    const failing = new FrameLoop({
      cdp, publisher: new SerialPublisher({ publish: async () => { throw new Error("E_UNAVAILABLE"); } }),
      paneId: "p-1", paneClock: () => 0, state: () => ({ step: 0, lease: { state: "agent", holder: "agent:a1" } }),
      clock: new FakeClock(),
    });
    await failing.setActive(true);
    cdp.emit("Page.screencastFrame", frame(4));
    await settle(failing);
    assert.equal(failing.stats.errors, 1);
    assert.ok(cdp.callsOf("Page.screencastFrameAck").some((c) => c.params.sessionId === 4));
  });

  test("jpegSize reads SOF", () => {
    assert.deepEqual(jpegSize(fakeJpeg(640, 400)), { w: 640, h: 400 });
    assert.equal(jpegSize(new Uint8Array([1, 2, 3, 4])), undefined);
  });
});
