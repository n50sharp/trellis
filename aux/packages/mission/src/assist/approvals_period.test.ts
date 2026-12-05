// An approval line never ends a sentence with two full stops ("Stop any time.." seen on effibit01, 5 Dec).
import assert from "node:assert/strict";
import { test } from "node:test";
import { approvalText } from "./approvals.ts";

test("approval text: a summary that ends with a full stop gets one, not two", () => {
  const t = approvalText({ request_id: "run:1", kind: "learn_api", state: "pending", summary: "Explore Example Domain for up to 2 minutes. Stop any time." } as never);
  assert.match(t, /Stop any time\. You have 15 minutes to answer\./);
  assert.doesNotMatch(t, /\.\./);
});
