// v1.2.0 N33: what the pane list (GET /api/panes) always carries, so the page can trust it.
// The live stream is passed to the page as the core sent it (index.ts broadcasts the raw message), so only the
// pane list has these two fields on every item: approval `class` and lease `paused_from`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PaneOverlayCache } from "./cache.ts";

function overlay(seq: number, jsonBody: Record<string, unknown>) {
  return {
    from: "m-1",
    header: { v: 1, kind: "live.overlay", sender: "m-1", pane_id: "p-1", seq },
    body: new Uint8Array(),
    jsonBody,
  };
}

function waitingStep(eventId: string, extra: Record<string, unknown>) {
  return {
    item: "action",
    event_id: eventId,
    step: 1,
    t_ms: 10,
    actor: "agent",
    kind: "click",
    tier: "ax",
    summary: "",
    secret: false,
    irreversible: true,
    result: "waiting",
    approval_request_id: `apr-${eventId}`,
    ...extra,
  };
}

test("every pending approval in the pane list carries a class: the core's own, a guess from the words, else submit_unknown_form", () => {
  const cases: Array<[Record<string, unknown>, string]> = [
    [{ class: "pay" }, "pay"],
    [{ class: "  delete  ", summary: "send mail" }, "delete"],
    [{ label: 'button "Delete account"' }, "delete"],
    [{ summary: "Checkout the cart" }, "pay"],
    [{ summary: "Send the email" }, "send"],
    [{ summary: "Agree to the terms" }, "accept_terms"],
    [{ summary: "something else", label: "" }, "submit_unknown_form"],
    [{}, "submit_unknown_form"],
  ];
  cases.forEach(([extra, want], i) => {
    const cache = new PaneOverlayCache();
    cache.ingest(overlay(1, waitingStep(`ev-${i}`, extra)));
    const [pane] = cache.listPanes();
    assert.equal(pane.pending_approval?.class, want, JSON.stringify(extra));
  });
});

test("a pending approval that a later update settles leaves the pane list with no approval", () => {
  const cache = new PaneOverlayCache();
  cache.ingest(overlay(1, waitingStep("ev-1", {})));
  assert.equal(cache.listPanes()[0].pending_approval?.class, "submit_unknown_form");
  cache.ingest(overlay(2, { item: "action_update", update_of: "ev-1", t_ms: 20, result: "ok", approval_state: "approved" }));
  assert.equal(cache.listPanes()[0].pending_approval, null);
});

test("a paused lease in the pane list says who it was paused from, whether the pause came as a lease overlay or a frame header", () => {
  // overlay path: human, then paused
  const viaOverlay = new PaneOverlayCache();
  viaOverlay.ingest(overlay(1, { item: "lease", t_ms: 1, state: "human", holder: "cheng@example.com", lease_id: "l-1" }));
  viaOverlay.ingest(overlay(2, { item: "lease", t_ms: 2, state: "paused", holder: "paused" }));
  assert.equal(viaOverlay.listPanes()[0].lease.paused_from, "human");

  // overlay path: agent, then paused
  const agent = new PaneOverlayCache();
  agent.ingest(overlay(1, { item: "lease", t_ms: 1, state: "agent", holder: "agent" }));
  agent.ingest(overlay(2, { item: "lease", t_ms: 2, state: "paused", holder: "paused" }));
  assert.equal(agent.listPanes()[0].lease.paused_from, "agent");

  // frame header path
  const viaFrame = new PaneOverlayCache();
  const frame = (seq: number, lease: Record<string, unknown>) => ({
    from: "m-1",
    header: { v: 1, kind: "live.frame", sender: "m-1", pane_id: "p-1", seq, step: 0, lease },
    body: new Uint8Array(),
  });
  viaFrame.ingest(frame(1, { state: "agent", holder: "agent" }) as never);
  viaFrame.ingest(frame(2, { state: "paused", holder: "paused" }) as never);
  assert.equal(viaFrame.listPanes()[0].lease.paused_from, "agent");

  // a first sight of an already-paused lease: the holder's name or the lease id says who held it
  const firstSight = new PaneOverlayCache();
  firstSight.ingest(overlay(1, { item: "lease", t_ms: 1, state: "paused", holder: "cheng@example.com" }));
  assert.equal(firstSight.listPanes()[0].lease.paused_from, "human");
  const bare = new PaneOverlayCache();
  bare.ingest(overlay(1, { item: "lease", t_ms: 1, state: "paused", holder: "agent:browser-1" }));
  assert.equal(bare.listPanes()[0].lease.paused_from, "agent");

  // a lease that is not paused carries no paused_from
  agent.ingest(overlay(3, { item: "lease", t_ms: 3, state: "agent", holder: "agent" }));
  assert.equal(agent.listPanes()[0].lease.paused_from, undefined);
});
