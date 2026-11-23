import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { SerialPublisher } from "./publish.ts";
import { FakeClock, FakeCore, flush } from "./testkit.ts";
import { WatchTracker } from "./watch.ts";

describe("WatchTracker", () => {
  test("no watch, not active; full watch starts, expires 15 s after the last renewal", () => {
    const clock = new FakeClock();
    const changes: boolean[] = [];
    const w = new WatchTracker({ paneId: "p-1", clock, onChange: (a) => changes.push(a) });
    assert.equal(w.active, false);
    w.handle({ viewer_id: "v1", pane_id: "p-1", profile: "full" });
    assert.equal(w.active, true);
    clock.advance(5_000);
    w.handle({ viewer_id: "v1", pane_id: "p-1", profile: "full" }); // renewal
    clock.advance(14_999);
    assert.equal(w.active, true, "still within 15 s of the renewal");
    clock.advance(1);
    assert.equal(w.active, false);
    assert.deepEqual(changes, [true, false]);
    assert.equal(clock.pending, 0, "no timer left behind");
  });

  test("until earlier than 15 s wins; ttl caps a far until", () => {
    const clock = new FakeClock();
    const w = new WatchTracker({ paneId: "p-1", clock, onChange: () => {} });
    w.handle({ viewer_id: "v1", pane_id: "p-1", profile: "full", until: new Date(clock.now() + 3_000).toISOString() });
    clock.advance(3_000);
    assert.equal(w.active, false);
    w.handle({ viewer_id: "v1", pane_id: "p-1", profile: "full", until: clock.now() + 60_000 });
    clock.advance(15_000);
    assert.equal(w.active, false, "until is capped at 15 s");
  });

  test("two viewers: active until the last one expires", () => {
    const clock = new FakeClock();
    const w = new WatchTracker({ paneId: "p-1", clock, onChange: () => {} });
    w.handle({ viewer_id: "v1", pane_id: "p-1", profile: "full" });
    clock.advance(10_000);
    w.handle({ viewer_id: "v2", pane_id: "*", profile: "full" });
    clock.advance(5_000);
    assert.equal(w.active, true);
    clock.advance(10_000);
    assert.equal(w.active, false);
  });

  test("other pane, thumb, phone and junk are ignored", () => {
    const clock = new FakeClock();
    const w = new WatchTracker({ paneId: "p-1", clock, onChange: () => {} });
    w.handle({ viewer_id: "v1", pane_id: "p-2", profile: "full" });
    w.handle({ viewer_id: "v1", pane_id: "*", profile: "thumb" });
    w.handle({ viewer_id: "v1", pane_id: "p-1", profile: "phone" });
    w.handle(null as never);
    assert.equal(w.active, false);
    assert.equal(w.ignored, 4);
  });

  test("attach subscribes to live.watch and decodes base64 bodies", () => {
    const clock = new FakeClock();
    const core = new FakeCore();
    const w = new WatchTracker({ paneId: "p-1", clock, onChange: () => {} });
    const off = w.attach(core);
    core.deliver("live.watch", { viewer_id: "v1", pane_id: "p-1", profile: "full" });
    assert.equal(w.active, true);
    off();
    assert.equal(core.subscriptions, 0);
    w.close();
    assert.equal(w.active, false);
  });
});

describe("SerialPublisher", () => {
  test("one call at a time per (pane, kind), in call order", async () => {
    const core = new FakeCore();
    let open!: () => void;
    core.gate = new Promise((r) => (open = r));
    const pub = new SerialPublisher(core);
    const body = new Uint8Array([1]);
    const a = pub.publish({ kind: "live.overlay", pane_id: "p-1", body_type: "application/json", n: 1 }, Buffer.from("{}"));
    const b = pub.publish({ kind: "live.overlay", pane_id: "p-1", body_type: "application/json", n: 2 }, Buffer.from("{}"));
    const c = pub.publish({ kind: "live.frame", pane_id: "p-1", body_type: "image/jpeg", n: 3 }, body);
    await flush();
    assert.equal(core.inFlight, 2, "overlay #2 waits; the frame kind runs independently");
    open();
    await Promise.all([a, b, c]);
    const overlays = core.published.filter((p) => p.header.kind === "live.overlay").map((p) => p.header.n);
    assert.deepEqual(overlays, [1, 2]);
    const h = core.published[0]!.header;
    assert.equal(h.v, 1);
    assert.equal(h.origin, "aux");
    assert.equal(h.corr_id, null);
    assert.match(h.body_sha256, /^sha256:[0-9a-f]{64}$/);
    assert.equal(h.body_len, 2);
  });

  test("a failed publish does not block the next", async () => {
    let n = 0;
    const pub = new SerialPublisher({
      publish: async () => {
        if (n++ === 0) throw new Error("E_UNAVAILABLE");
        return { dropped: false };
      },
    });
    const f = { kind: "live.overlay" as const, pane_id: "p-1", body_type: "application/json" as const };
    await assert.rejects(pub.publish(f, new Uint8Array()));
    assert.deepEqual(await pub.publish(f, new Uint8Array()), { dropped: false });
  });
});
