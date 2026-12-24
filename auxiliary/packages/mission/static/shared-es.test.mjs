import test from "node:test";
import assert from "node:assert/strict";
import { makeSharedEventSource } from "./shared-es.mjs";

class FakeES {
  static made = [];
  constructor(url) { this.url = url; this.l = new Map(); this.closed = false; this.readyState = 1; FakeES.made.push(this); }
  addEventListener(t, f) { (this.l.get(t) ?? this.l.set(t, []).get(t)).push(f); }
  close() { this.closed = true; }
  emit(t, data) { for (const f of this.l.get(t) ?? []) f({ type: t, data }); }
}

test("six components share one connection per URL", () => {
  FakeES.made = [];
  const ES = makeSharedEventSource(FakeES);
  const got = [];
  const sources = Array.from({ length: 6 }, (_, i) => { const s = new ES("/mission/api/stream"); s.addEventListener("terminal", (e) => got.push([i, e.data])); return s; });
  assert.equal(FakeES.made.length, 1);
  FakeES.made[0].emit("terminal", "x");
  assert.equal(got.length, 6);
  new ES("/other").close();
  assert.equal(FakeES.made.length, 2);
  assert.equal(FakeES.made[1].closed, true);
  for (const s of sources.slice(0, 5)) s.close();
  assert.equal(FakeES.made[0].closed, false);
  got.length = 0;
  FakeES.made[0].emit("terminal", "y");
  assert.deepEqual(got, [[5, "y"]]);
  sources[5].close();
  assert.equal(FakeES.made[0].closed, true);
  const again = new ES("/mission/api/stream");
  assert.equal(FakeES.made.length, 3);
  assert.equal(again.readyState, 1);
});

test("D66: the shared class is one per real class, and pageEventSource joins it", async () => {
  const { pageEventSource } = await import("./shared-es.mjs");
  class Real {
    static made = [];
    constructor(url) { this.url = url; this.readyState = 1; Real.made.push(this); }
    addEventListener() {}
    close() { this.closed = true; }
  }
  const A = makeSharedEventSource(Real);
  assert.equal(makeSharedEventSource(Real), A);
  assert.equal(makeSharedEventSource(A), A);
  assert.equal(pageEventSource(Real), A);
  assert.equal(pageEventSource(A), A);
  new (pageEventSource(Real))("/mission/api/stream");
  new A("/mission/api/stream");
  assert.equal(Real.made.length, 1);
  assert.equal(pageEventSource(null, { keepNull: true }), null);
});
