// RX review (7 Dec): Learn API start asks the owner BEFORE it knows the capture can open. A tab/pane that does not answer
// (Ryzen: "the browser did not answer in 30 s") fails only after the card was approved, leaves no session, and the very
// next start asks again. Expected (what the owner wants): probe/open the capture first, so a dead tab costs no card.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiLearnService, type ApiLearnPorts } from "./apilearn.ts";

test("RX-A: dead tab -> approval card first, capture failure second, and every retry asks for a new card", async () => {
  const order: string[] = [];
  const ports: ApiLearnPorts = {
    mode: () => "advisor",
    machine: () => "NGOM-RYZEN5800X",
    app: () => ({ name: "God's Eye View", origin: "http://127.0.0.1:42003" }),
    approve: async () => {
      order.push("approve-card");
      return { approved: true };
    },
    openCapture: async () => {
      order.push("openCapture");
      throw new Error("the browser did not answer in 30 s");
    },
    saveCapture: async () => ({ ref: "x", sha256: "x", bytes: 0, expires_at: "" }),
    audit: () => {},
  };
  const svc = new ApiLearnService({ ports, now: () => 1 });
  for (let i = 0; i < 2; i++) {
    await assert.rejects(svc.start({ pane_id: "x-225253142-a43f73" }), /cannot look at the app's network: the browser did not answer in 30 s/);
  }
  assert.equal(svc.status().learning, false, "nothing is recording after two approved cards");
  // wanted: no card for a capture that cannot open. Actual today: approve-card, openCapture, approve-card, openCapture.
  assert.deepEqual(order, ["openCapture", "openCapture"], `actual order: ${order.join(" -> ")}`);
});
