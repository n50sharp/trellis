import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { canonicalJson } from "../driver/safety.ts";
import { clip, OverlayPublisher } from "./overlay.ts";
import { SerialPublisher } from "./publish.ts";
import { FakeCore, flush } from "./testkit.ts";

function setup() {
  const core = new FakeCore();
  const ov = new OverlayPublisher({ publisher: new SerialPublisher(core), paneId: "p-1", paneClock: () => 4242.4 });
  return { core, ov };
}

const base = {
  event_id: "ev-1", step: 1, actor: "agent", kind: "click" as const, tier: "ax" as const, summary: "Clicked Search",
  secret: false, irreversible: false, result: "ok" as const,
};

describe("OverlayPublisher", () => {
  test("action item carries the ledger event_id, JCS body, pane clock t_ms", async () => {
    const { core, ov } = setup();
    await ov.action({ ...base, point: { x: 10, y: 20 }, box: { x: 0, y: 0, w: 40, h: 20 } });
    const p = core.published[0]!;
    assert.equal(p.header.kind, "live.overlay");
    assert.equal(p.header.body_type, "application/json");
    assert.equal(p.json!.item, "action");
    assert.equal(p.json!.event_id, "ev-1");
    assert.equal(p.json!.t_ms, 4242);
    assert.equal(Buffer.from(p.body).toString("utf8"), canonicalJson(p.json), "body is canonical JSON");
    assert.equal(p.header.body_len, p.body.byteLength);
  });

  test("tier API (a learned op called from the agent, R75-4) is an overlay tier; a failed one reads API (failed) -> page", async () => {
    const { core, ov } = setup();
    await ov.action({ ...base, kind: "page_tool", tier: "API", label: "op:search_items", summary: "API search_items (failed) -> page", result: "failed" });
    const j = core.published[0]!.json!;
    assert.equal(j.item, "action");
    assert.equal(j.tier, "API");
    assert.equal(j.summary, "API search_items (failed) -> page");
    assert.equal(j.result, "failed");
  });

  test("nav_error and nav_ok publish without a ledger event_id", async () => {
    const { core, ov } = setup();
    await ov.navError({ code: "E_UNREACHABLE", message: "m could not reach h:1 (the name does not resolve on that machine)", url: "http://h:1/" });
    await ov.navOk();
    const [a, b] = core.published.map((p) => p.json!);
    assert.equal(a!.item, "nav_error");
    assert.match(String(a!.message), /could not reach h:1/);
    assert.equal(b!.item, "nav_ok");
  });

  test("clips summary, label and text_preview; secret preview is masked", async () => {
    const { core, ov } = setup();
    await ov.action({ ...base, kind: "type", summary: "s".repeat(300), label: "l".repeat(300), text_preview: "abc", secret: true });
    await ov.action({ ...base, event_id: "ev-2", kind: "type", summary: "x", text_preview: "t".repeat(100) });
    const [a, b] = core.published.map((p) => p.json!);
    assert.equal((a!.summary as string).length, 160);
    assert.equal((a!.label as string).length, 120);
    assert.equal(a!.text_preview, "••••");
    assert.equal((b!.text_preview as string).length, 80);
    assert.equal(clip("😀😀😀", 2), "😀😀");
  });

  test("action_update and lease items; no event_id is refused", async () => {
    const { core, ov } = setup();
    await ov.actionUpdate({ event_id: "ev-1", step: 1, result: "ok", approval_state: "approved", t_ms: 10 });
    await ov.lease({ event_id: "ev-9", state: "human", holder: "human:cheng", lease_id: "01LEASE" });
    assert.deepEqual(core.published[0]!.json, { item: "action_update", event_id: "ev-1", step: 1, result: "ok",
      approval_state: "approved", t_ms: 10 });
    assert.deepEqual(core.published[1]!.json, { item: "lease", event_id: "ev-9", state: "human", holder: "human:cheng",
      lease_id: "01LEASE", t_ms: 4242 });
    await assert.rejects(ov.lease({ event_id: "", state: "paused", holder: "a10" }), /event_id/);
    assert.equal(core.published.length, 2);
  });

  test("items are published one at a time, in call order", async () => {
    const { core, ov } = setup();
    let open!: () => void;
    core.gate = new Promise((r) => (open = r));
    const ps = [1, 2, 3, 4].map((i) => ov.action({ ...base, event_id: `ev-${i}`, step: i }));
    await flush();
    assert.equal(core.maxInFlight, 1);
    open();
    await Promise.all(ps);
    assert.equal(core.maxInFlight, 1);
    assert.deepEqual(core.published.map((p) => p.json!.step), [1, 2, 3, 4]);
  });
});
