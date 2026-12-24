import assert from "node:assert/strict";
import { test } from "node:test";
import { formatStepText, MASKED_TEXT, maskTextPreview, StepListModel } from "./step-list.mjs";

test("step text goldens match plain-words spec", () => {
  assert.equal(
    formatStepText({
      step: 3,
      kind: "type",
      chars: 5,
      label: 'searchbox "Search"',
      secret: false,
    }),
    "3. Typed 5 characters into Search"
  );

  assert.equal(
    formatStepText({
      step: 3,
      kind: "type",
      text_preview: "10042",
      label: "Search",
      secret: false,
    }),
    "3. Typed 5 characters into Search"
  );

  assert.equal(
    formatStepText({
      step: 1,
      kind: "type",
      chars: 1,
      label: 'textbox "Coupon"',
      secret: false,
    }),
    "1. Typed 1 character into Coupon"
  );

  assert.equal(
    formatStepText({
      step: 4,
      kind: "type",
      text_preview: "supersecret",
      label: 'textbox "Password"',
      secret: true,
    }),
    "4. Typed •••• into Password"
  );

  assert.equal(
    formatStepText({
      step: 5,
      kind: "click",
      label: 'button "Delete order"',
    }),
    "5. Clicked Delete order"
  );

  assert.equal(
    formatStepText({
      step: 6,
      kind: "scroll",
      scroll: { dx: 0, dy: 300 },
    }),
    "6. Scrolled down"
  );

  assert.equal(
    formatStepText({
      step: 7,
      kind: "navigate",
      summary: "http://shop.local/orders",
    }),
    "7. Navigated to http://shop.local/orders"
  );
});

test("masked text preview shows •••• when secret", () => {
  assert.equal(maskTextPreview({ secret: true, text_preview: "hunter2" }), MASKED_TEXT);
  assert.equal(maskTextPreview({ secret: true }), MASKED_TEXT);
  assert.equal(maskTextPreview({ secret: false, text_preview: "hello" }), "hello");
});

test("StepListModel stores tier/result, masks secrets, and updates by event_id", () => {
  const model = new StepListModel();

  model.apply({
    item: "action",
    event_id: "ev-2",
    step: 2,
    t_ms: 200,
    actor: "agent",
    kind: "click",
    tier: "ax",
    label: 'button "Delete order"',
    summary: "Clicked Delete order",
    secret: false,
    irreversible: true,
    approval_request_id: "apr-9",
    result: "waiting",
  });

  model.apply({
    item: "action",
    event_id: "ev-1",
    step: 1,
    t_ms: 100,
    actor: "human:alice",
    kind: "type",
    tier: "raw",
    label: 'textbox "Password"',
    chars: 8,
    text_preview: "hunter22",
    summary: "Typed into Password",
    secret: true,
    irreversible: false,
    result: "ok",
  });

  let steps = model.steps();
  assert.equal(steps.length, 2);
  assert.equal(steps[0].step, 1);
  assert.equal(steps[0].tier, "raw");
  assert.equal(steps[0].text, "1. Typed 8 characters into Password");
  assert.equal(steps[0].text_preview, "••••");

  assert.equal(steps[1].step, 2);
  assert.equal(steps[1].result, "waiting");
  assert.equal(steps[1].approval_state, "pending");
  assert.equal(model.pendingApprovals().length, 1);

  // Update step 2 by event_id
  model.apply({
    item: "action_update",
    event_id: "ev-2",
    step: 2,
    t_ms: 900,
    result: "ok",
    approval_state: "approved",
    after_hash: "sha256:abc",
  });

  steps = model.steps();
  assert.equal(steps.length, 2);
  assert.equal(steps[1].result, "ok");
  assert.equal(steps[1].approval_state, "approved");
  assert.equal(steps[1].after_hash, "sha256:abc");
  assert.equal(model.pendingApprovals().length, 0);

  // Out-of-order action_update followed by action also merges cleanly
  model.apply({
    item: "action_update",
    event_id: "ev-3",
    step: 3,
    t_ms: 1200,
    result: "denied",
    approval_state: "denied",
  });
  model.apply({
    item: "action",
    event_id: "ev-3",
    step: 3,
    t_ms: 1000,
    actor: "agent",
    kind: "click",
    tier: "ax",
    label: 'button "Pay now"',
    summary: "Clicked Pay now",
    secret: false,
    irreversible: true,
    result: "waiting",
  });
  const s3 = model.getByEventId("ev-3");
  assert.equal(s3.result, "denied");
  assert.equal(s3.approval_state, "denied");
  assert.equal(s3.text, "3. Clicked Pay now");
});
