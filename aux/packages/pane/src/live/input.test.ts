import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { InputEvent } from "../index.ts";
import { coalesceMoves, type HumanPaneAction, InputForwarder, SilenceTimer, toCdp } from "./input.ts";
import { OverlayPublisher } from "./overlay.ts";
import { SerialPublisher } from "./publish.ts";
import { FakeCdp, FakeClock, FakeCore } from "./testkit.ts";

const LEASE = "01JLEASEHUMAN0000000000001";

function setup(opts: { lease?: { state: "agent" | "human" | "paused"; holder: string; leaseId?: string } } = {}) {
  const clock = new FakeClock();
  const cdp = new FakeCdp();
  const core = new FakeCore();
  const appended: HumanPaneAction[] = [];
  const log: string[] = [];
  cdp.log = log;
  core.log = log;
  let step = 0;
  let activity = 0;
  let lease = opts.lease ?? { state: "human" as const, holder: "human:cheng", leaseId: LEASE };
  cdp.responses.set("DOM.getNodeForLocation", () => ({ backendNodeId: 42 }));
  cdp.responses.set("DOM.getBoxModel", () => ({ model: { border: [100, 200, 180, 200, 180, 230, 100, 230] } }));
  const fwd = new InputForwarder({
    cdp, paneId: "p-1", clock, lease: () => lease, nextStep: () => ++step, paneClock: () => 777,
    append: async (ev) => {
      log.push(`append:${ev.kind}`);
      appended.push(structuredClone(ev));
      return { event_id: `ev-${appended.length}` };
    },
    overlay: new OverlayPublisher({ publisher: new SerialPublisher(core), paneId: "p-1", paneClock: () => 777 }),
    onActivity: () => activity++,
  });
  let seq = 0;
  const batch = (events: InputEvent[], over: Record<string, unknown> = {}) => ({
    pane_id: "p-1", lease_id: LEASE, login: "cheng", seq: ++seq, sent_at: new Date(clock.now()).toISOString(),
    events, ...over,
  });
  return { clock, cdp, core, fwd, appended, log, batch, activity: () => activity,
    setLease: (l: typeof lease) => (lease = l) };
}

describe("InputForwarder drop rules", () => {
  test("stale lease_id, agent-held lease, old seq and sent_at older than 2 s are dropped and counted", async () => {
    const { fwd, cdp, clock, batch, setLease, appended, activity } = setup();
    const click: InputEvent[] = [{ type: "down", x: 1, y: 1, button: "left", clicks: 1 }];
    assert.deepEqual(await fwd.handle(batch(click, { lease_id: "01JOLDLEASE" }) as never), { ok: false, reason: "stale_lease" });
    assert.equal((await fwd.handle(batch(click, { seq: 10 }) as never)).ok, true);
    assert.deepEqual(await fwd.handle(batch(click, { seq: 10 }) as never), { ok: false, reason: "old_seq" });
    assert.deepEqual(await fwd.handle(batch(click, { seq: 9 }) as never), { ok: false, reason: "old_seq" });
    const old = new Date(clock.now() - 2_001).toISOString();
    assert.deepEqual(await fwd.handle(batch(click, { seq: 11, sent_at: old }) as never), { ok: false, reason: "too_old" });
    assert.equal((await fwd.handle(batch(click, { seq: 12, sent_at: clock.now() - 2_000 }) as never)).ok, true, "2 s exactly is fine");
    assert.deepEqual(await fwd.handle(batch(click, { pane_id: "p-2", seq: 13 }) as never), { ok: false, reason: "wrong_pane" });
    setLease({ state: "agent", holder: "agent:a1" });
    assert.deepEqual(await fwd.handle(batch(click, { seq: 14 }) as never), { ok: false, reason: "stale_lease" });
    assert.deepEqual(fwd.dropped, { bad_origin: 0, bad_batch: 0, wrong_pane: 1, stale_lease: 2, old_seq: 2, too_old: 1,
      too_big: 0, ledger_failed: 0 });
    assert.equal(fwd.accepted, 2);
    assert.equal(appended.length, 2, "dropped batches leave no ledger record");
    assert.equal(cdp.callsOf("Input.dispatchMouseEvent").length, 2, "dropped batches never reach CDP");
    assert.equal(activity(), 2, "only accepted batches feed the silence timer");
  });

  test("too many events, oversized text, malformed events and non-core origin are dropped", async () => {
    const { fwd, batch, core } = setup();
    const moves = Array.from({ length: 65 }, (_, i) => ({ type: "move" as const, x: i, y: i }));
    assert.deepEqual(await fwd.handle(batch(moves) as never), { ok: false, reason: "too_big" });
    assert.deepEqual(await fwd.handle(batch([{ type: "text", text: "x".repeat(4097) }]) as never), { ok: false, reason: "too_big" });
    assert.deepEqual(await fwd.handle(batch([{ type: "down", x: 1, y: 1, button: "nose", clicks: 1 } as never]) as never),
      { ok: false, reason: "bad_batch" });
    assert.deepEqual(await fwd.handle(batch([], { sent_at: "not a time" }) as never), { ok: false, reason: "bad_batch" });
    assert.deepEqual(await fwd.onMessage({ header: { kind: "live.input", origin: "aux" }, body: {} }),
      { ok: false, reason: "bad_origin" });
    fwd.attach(core);
    core.deliver("live.input", batch([{ type: "move", x: 5, y: 5 }]), { origin: "core" });
    await new Promise((r) => setImmediate(r));
    assert.equal(fwd.accepted, 1, "a core-delivered base64 body is accepted");
  });

  test("a failed ledger append drops the batch before any CDP call", async () => {
    const cdp = new FakeCdp();
    const fwd = new InputForwarder({
      cdp, paneId: "p-1", clock: new FakeClock(), lease: () => ({ state: "human", holder: "human:c", leaseId: LEASE }),
      nextStep: () => 1, paneClock: () => 0, hitTest: async () => undefined,
      append: async () => { throw new Error("E_UNAVAILABLE"); },
    });
    const r = await fwd.handle({ pane_id: "p-1", lease_id: LEASE, login: "c", seq: 1, sent_at: Date.now(),
      events: [{ type: "text", text: "abc" }] });
    assert.deepEqual(r, { ok: false, reason: "ledger_failed" });
    assert.equal(cdp.calls.length, 0);
  });

  test("queued batch is dropped with stale_lease when lease leaves human before forward()", async () => {
    const cdp = new FakeCdp();
    const appended: HumanPaneAction[] = [];
    let lease: { state: "agent" | "human" | "paused"; holder: string; leaseId?: string } =
      { state: "human", holder: "human:cheng", leaseId: LEASE };
    let releaseHit!: () => void;
    let hitCount = 0;
    const fwd = new InputForwarder({
      cdp, paneId: "p-1", clock: new FakeClock(), lease: () => lease,
      nextStep: () => appended.length + 1, paneClock: () => 100,
      hitTest: async () => {
        hitCount++;
        if (hitCount === 1) await new Promise<void>((r) => (releaseHit = r));
        return undefined;
      },
      append: async (ev) => {
        appended.push(ev);
        return { event_id: `ev-${appended.length}` };
      },
    });
    const click: InputEvent[] = [{ type: "down", x: 10, y: 20, button: "left", clicks: 1 }];
    const p1 = fwd.handle({ pane_id: "p-1", lease_id: LEASE, login: "cheng", seq: 1, sent_at: Date.now(), events: click });
    // Wait until batch 1 is inside hitTest so batch 2 queues behind it while lease is still human.
    await new Promise((r) => setImmediate(r));
    const p2 = fwd.handle({ pane_id: "p-1", lease_id: LEASE, login: "cheng", seq: 2, sent_at: Date.now(),
      events: [{ type: "text", text: "secret" }] });
    // Hand back lease while batch 1 is still in hitTest (or before batch 2 starts forward()).
    lease = { state: "agent", holder: "agent:a1" };
    releaseHit();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.deepEqual(r1, { ok: false, reason: "stale_lease" });
    assert.deepEqual(r2, { ok: false, reason: "stale_lease" });
    assert.equal(appended.length, 0, "neither batch writes to ledger after lease leaves human");
    assert.equal(cdp.calls.length, 0, "neither batch dispatches to CDP after lease leaves human");
    assert.equal(fwd.dropped.stale_lease, 2);
  });
});

describe("InputForwarder ledger records", () => {
  test("human click with point and box; typing as chars N; the typed string is in no appended event", async () => {
    const { fwd, batch, appended, core, log, cdp } = setup();
    const typed = "hello-takeover";
    const keys: InputEvent[] = Array.from(typed).flatMap((ch) => [
      { type: "key_down" as const, key: ch, code: ch === "-" ? "Minus" : `Key${ch.toUpperCase()}`, text: ch },
      { type: "key_up" as const, key: ch, code: ch === "-" ? "Minus" : `Key${ch.toUpperCase()}` },
    ]);
    const r = await fwd.handle(batch([
      { type: "move", x: 120, y: 210 },
      { type: "down", x: 120, y: 210, button: "left", clicks: 1 },
      { type: "up", x: 120, y: 210, button: "left", clicks: 1 },
      ...keys,
    ]) as never);
    assert.equal(r.ok, true);
    assert.equal(appended.length, 2);
    const [click, type] = appended;
    assert.deepEqual(click, { pane_id: "p-1", step: 1, t_ms: 777, actor: "human:cheng", kind: "click", tier: "raw",
      point: { x: 120, y: 210 }, box: { x: 100, y: 200, w: 80, h: 30 }, summary: "Clicked at (120, 210)",
      secret: false, irreversible: false, result: "ok" });
    assert.equal(type!.kind, "type");
    assert.equal(type!.chars, 14);
    assert.equal(type!.step, 2);
    assert.equal(type!.actor, "human:cheng");
    // Paste in a second batch is its own run.
    await fwd.handle(batch([{ type: "text", text: typed }]) as never);
    assert.equal(appended[2]!.chars, 14);
    for (const ev of appended) {
      const s = JSON.stringify(ev);
      assert.ok(!s.includes(typed), `typed string leaked into ${s}`);
      assert.ok(!s.includes("hello"), `typed prefix leaked into ${s}`);
    }
    for (const p of core.published) {
      assert.ok(!Buffer.from(p.body).toString("utf8").includes("hello"), "typed string leaked into overlay");
    }
    // Overlay items follow the ledger append and carry its event_id.
    assert.deepEqual(core.published.map((p) => p.json!.event_id), ["ev-1", "ev-2", "ev-3"]);
    assert.equal(core.published[1]!.json!.chars, 14);
    // Ledger first, then CDP, then overlay.
    const iFirstCdp = log.indexOf("cdp:Input.dispatchMouseEvent");
    assert.ok(log.indexOf("append:click") < iFirstCdp && log.indexOf("append:type") < iFirstCdp, log.join(","));
    assert.ok(log.indexOf("published:live.overlay") > iFirstCdp);
    // The characters still reach the page through CDP.
    const sentText = cdp.callsOf("Input.dispatchKeyEvent").map((c) => c.params.text ?? "").join("");
    assert.equal(sentText, typed);
    assert.equal(cdp.callsOf("Input.insertText")[0]!.params.text, typed);
  });

  test("moves are coalesced; wheel alone writes no record", async () => {
    const { fwd, batch, appended, cdp } = setup();
    await fwd.handle(batch([
      { type: "move", x: 1, y: 1 }, { type: "move", x: 2, y: 2 }, { type: "move", x: 3, y: 3 },
      { type: "wheel", x: 3, y: 3, dx: 0, dy: 120 },
      { type: "move", x: 4, y: 4 },
    ]) as never);
    const mouse = cdp.callsOf("Input.dispatchMouseEvent").map((c) => [c.params.type, c.params.x]);
    assert.deepEqual(mouse, [["mouseMoved", 3], ["mouseWheel", 3], ["mouseMoved", 4]]);
    assert.equal(appended.length, 0);
    assert.equal(coalesceMoves([{ type: "move", x: 1, y: 1 }]).length, 1);
  });
});

describe("10.6 mapping table", () => {
  const cases: Array<[string, InputEvent, Array<[string, Record<string, unknown>]>]> = [
    ["move", { type: "move", x: 10, y: 20, mods: 8 },
      [["Input.dispatchMouseEvent", { type: "mouseMoved", x: 10, y: 20, modifiers: 8 }]]],
    ["down", { type: "down", x: 10, y: 20, button: "left", clicks: 2, mods: 2 },
      [["Input.dispatchMouseEvent", { type: "mousePressed", x: 10, y: 20, button: "left", clickCount: 2, modifiers: 2 }]]],
    ["up", { type: "up", x: 10, y: 20, button: "right", clicks: 1 },
      [["Input.dispatchMouseEvent", { type: "mouseReleased", x: 10, y: 20, button: "right", clickCount: 1, modifiers: 0 }]]],
    ["wheel", { type: "wheel", x: 5, y: 6, dx: -3, dy: 120, mods: 1 },
      [["Input.dispatchMouseEvent", { type: "mouseWheel", x: 5, y: 6, deltaX: -3, deltaY: 120, modifiers: 1 }]]],
    ["key_down", { type: "key_down", key: "a", code: "KeyA", text: "a" },
      [["Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", modifiers: 0, windowsVirtualKeyCode: 65, text: "a" }]]],
    ["key_down Enter", { type: "key_down", key: "Enter", code: "Enter", mods: 0 },
      [["Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", modifiers: 0, windowsVirtualKeyCode: 13 }]]],
    ["key_up", { type: "key_up", key: "a", code: "KeyA", mods: 4, text: "a" },
      [["Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", modifiers: 4, windowsVirtualKeyCode: 65 }]]],
    ["text", { type: "text", text: "pasted" }, [["Input.insertText", { text: "pasted" }]]],
  ];
  for (const [name, ev, want] of cases) {
    test(name, () => {
      assert.deepEqual(toCdp(ev).map((c) => [c.method, c.params]), want);
    });
  }
});

describe("SilenceTimer", () => {
  test("fires after 30 s without input; each feed restarts it", () => {
    const clock = new FakeClock();
    let fired = 0;
    const t = new SilenceTimer(() => fired++, { clock });
    t.feed();
    clock.advance(29_000);
    t.feed();
    clock.advance(29_999);
    assert.equal(fired, 0);
    clock.advance(1);
    assert.equal(fired, 1);
    assert.equal(t.armed, false);
    t.feed();
    t.stop();
    clock.advance(60_000);
    assert.equal(fired, 1);
  });
});
