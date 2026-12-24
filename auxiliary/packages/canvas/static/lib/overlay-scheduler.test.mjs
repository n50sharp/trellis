import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CURSOR_EASE_MS,
  MASKED_PREVIEW_TEXT,
  NAV_TOAST_DURATION_MS,
  OverlayScheduler,
  RIPPLE_DURATION_MS,
  SCROLL_ARROW_DURATION_MS,
} from "./overlay-scheduler.mjs";

test("scheduler timing table: frame gating, ripple 600ms, type bubble until next action, lock while waiting, cursor easing 250ms", () => {
  const sched = new OverlayScheduler();

  // Schedule a click at t_ms=1000
  sched.push({
    item: "action",
    event_id: "ev-1",
    step: 1,
    t_ms: 1000,
    actor: "agent",
    kind: "click",
    tier: "ax",
    point: { x: 100, y: 200 },
    box: { x: 80, y: 185, w: 40, h: 30 },
    label: 'button "Search"',
    summary: "Clicked Search",
    secret: false,
    irreversible: false,
    result: "ok",
  });

  // Frame before item.t_ms -> must NOT draw item yet
  let s = sched.onFrame(999);
  assert.equal(s.ripples.length, 0);
  assert.equal(s.cursor, null);
  assert.equal(s.pendingCount, 1);

  // First frame at or after item.t_ms (1010 >= 1000) -> activates at t=1010
  s = sched.onFrame(1010);
  assert.equal(s.pendingCount, 0);
  assert.equal(s.ripples.length, 1);
  assert.equal(s.ripples[0].progress, 0);
  assert.deepEqual({ x: s.cursor.x, y: s.cursor.y }, { x: 100, y: 200 });

  // Midway through ripple (1010 + 300 = 1310)
  s = sched.stateAt(1010 + RIPPLE_DURATION_MS / 2);
  assert.equal(s.ripples.length, 1);
  assert.equal(s.ripples[0].progress, 0.5);

  // Just before ripple expiry (1010 + 599)
  s = sched.stateAt(1010 + RIPPLE_DURATION_MS - 1);
  assert.equal(s.ripples.length, 1);

  // At exact ripple expiry (1010 + 600 = 1610) -> gone
  s = sched.stateAt(1010 + RIPPLE_DURATION_MS);
  assert.equal(s.ripples.length, 0);

  // Push type action at t_ms=2000 -> cursor eases from (100, 200) to (300, 400) over 250ms
  sched.push({
    item: "action",
    event_id: "ev-2",
    step: 2,
    t_ms: 2000,
    actor: "agent",
    kind: "type",
    tier: "ax",
    point: { x: 300, y: 400 },
    box: { x: 250, y: 385, w: 120, h: 30 },
    label: 'searchbox "Search"',
    summary: "Typed order",
    text_preview: "order",
    secret: false,
    irreversible: false,
    result: "ok",
  });

  s = sched.onFrame(2000);
  assert.equal(s.typeBubble.text, "order");
  assert.equal(s.cursor.x, 100);
  assert.equal(s.cursor.y, 200);
  assert.equal(s.cursor.progress, 0);

  // Halfway through 250 ms cursor ease (2125): strictly between from and to
  s = sched.stateAt(2000 + CURSOR_EASE_MS / 2);
  assert.equal(s.cursor.progress, 0.5);
  assert.ok(s.cursor.x > 100 && s.cursor.x < 300);
  assert.ok(s.cursor.y > 200 && s.cursor.y < 400);

  // At 250 ms (2250): arrived at (300, 400)
  s = sched.stateAt(2000 + CURSOR_EASE_MS);
  assert.equal(s.cursor.progress, 1);
  assert.equal(s.cursor.x, 300);
  assert.equal(s.cursor.y, 400);

  // Type bubble persists well past 600ms/3000ms until next action
  s = sched.onFrame(8000);
  assert.equal(s.typeBubble.text, "order");

  // Next action (secret waiting click) clears type bubble and shows lock badge
  sched.push({
    item: "action",
    event_id: "ev-3",
    step: 3,
    t_ms: 9000,
    actor: "agent",
    kind: "click",
    tier: "ax",
    point: { x: 500, y: 500 },
    box: { x: 460, y: 485, w: 80, h: 30 },
    label: 'button "Delete order"',
    summary: "Waiting approval",
    secret: false,
    irreversible: true,
    approval_request_id: "apr-1",
    result: "waiting",
  });

  s = sched.onFrame(9000);
  assert.equal(s.typeBubble, null);
  assert.equal(s.locks.length, 1);
  assert.equal(s.locks[0].approval_request_id, "apr-1");
  assert.equal(s.ripples.length, 0);

  // Hit testing the lock box returns step 3
  assert.deepEqual(sched.hitTest(480, 495, 9000), { step: 3, event_id: "ev-3", kind: "lock" });

  // Lock stays while waiting even 10 seconds later
  s = sched.onFrame(19000);
  assert.equal(s.locks.length, 1);

  // action_update approved clears lock and triggers click ripple
  sched.push({
    item: "action_update",
    event_id: "ev-3",
    step: 3,
    t_ms: 19500,
    result: "ok",
    approval_state: "approved",
  });

  s = sched.onFrame(19500);
  assert.equal(s.locks.length, 0);
  assert.equal(s.ripples.length, 1);
  assert.equal(s.ripples[0].step, 3);
});

test("masks secret type bubble and expires scroll arrow (800ms) and nav toast (3000ms)", () => {
  const sched = new OverlayScheduler();
  sched.push({
    item: "action",
    event_id: "ev-secret",
    step: 1,
    t_ms: 100,
    actor: "agent",
    kind: "type",
    tier: "ax",
    point: { x: 50, y: 50 },
    summary: "Typed secret",
    text_preview: "should-never-leak",
    secret: true,
    irreversible: false,
    result: "ok",
  });
  let s = sched.onFrame(100);
  assert.equal(s.typeBubble.text, MASKED_PREVIEW_TEXT);

  sched.push({
    item: "action",
    event_id: "ev-scroll",
    step: 2,
    t_ms: 200,
    actor: "agent",
    kind: "scroll",
    tier: "raw",
    point: { x: 200, y: 200 },
    scroll: { dx: 0, dy: 240 },
    summary: "Scrolled down",
    secret: false,
    irreversible: false,
    result: "ok",
  });
  sched.push({
    item: "nav",
    t_ms: 200,
    origin: "http://shop.local",
    path: "/orders",
    title: "Orders",
  });

  s = sched.onFrame(200);
  assert.equal(s.typeBubble, null);
  assert.ok(s.scrollArrow);
  assert.ok(s.navToast);

  s = sched.stateAt(200 + SCROLL_ARROW_DURATION_MS);
  assert.equal(s.scrollArrow, null);
  assert.ok(s.navToast);

  s = sched.stateAt(200 + NAV_TOAST_DURATION_MS);
  assert.equal(s.navToast, null);
});
