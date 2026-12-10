// R112c: Approve starts the mission; a saving/sending/deleting/buying/uploading step still asks.
// R197 (Cheng 10 Dec): in Apprentice the plan card no longer skips the working machine's approval: look-and-click steps ask too.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMissionRunner } from "./run.ts";
import { runApprovals } from "../trust/run_approvals.ts";

function makeRig() {
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    node: "ryzen",
    host: {
      open: async () => ({ pane_id: "p1" }),
      close: async () => {},
    },
    allowOrigin: () => true,
    storeBlob: async () => "blob-1",
    agent: {
      runTurn: async () => ({ stop_reason: "end", text: "done" }),
    },
    sender: {
      send: async (kind, payload) => {
        sent.push({ kind, payload });
      },
    },
    onError: () => {},
  });
  return { mr, sent };
}

test("R197: plan_approved look-and-click steps in advisor (Apprentice) mode still ask on the working machine", async () => {
  const { mr, sent } = makeRig();
  const pending = mr.hook(
    {
      task_id: "t-look-1",
      run_id: "r-1",
      mission_id: "m-look",
      assignee: "minion:ryzen",
      body: JSON.stringify({
        mission_id: "m-look",
        mode: "advisor",
        plan_approved: true,
        app_origin: "https://map.example.test",
        instruction: "Do these steps in this order",
        steps: [
          "Go to Changi Airport",
          "Click Live Flights to turn it ON",
          "Type SQ321 into the search box and scroll to details",
        ],
      }),
    } as never,
    { agent: "a1", session_id: "s1" } as never,
  );
  let ask: ReturnType<typeof runApprovals.pending>[number] | undefined;
  for (let i = 0; i < 20 && !ask; i++) {
    ask = runApprovals.pending().find((r) => r.task_id === "t-look-1");
    if (!ask) await new Promise((r) => setTimeout(r, 10));
  }
  assert.ok(ask, "the plan card does not skip the Apprentice approval on this machine");
  assert.equal(ask!.minion, "ryzen");
  assert.ok(sent.some((s) => String(s.payload.text ?? "").includes("Waiting for the owner's approval")));
  runApprovals.decide(ask!.id, "approve", "cheng");
  const out = await pending;
  assert.ok(out && "text" in out, "proceeds once the owner approves");
});

test("R112c: plan_approved task with a saving, sending, deleting, buying or uploading step still asks", async () => {
  const { mr, sent } = makeRig();
  const pending = mr.hook(
    {
      task_id: "t-save-1",
      run_id: "r-2",
      mission_id: "m-save",
      assignee: "minion:ryzen",
      body: JSON.stringify({
        mission_id: "m-save",
        mode: "advisor",
        plan_approved: true,
        app_origin: "https://app.example.test",
        instruction: "Save the edited order and send confirmation",
        steps: ["Click Edit", "Save the order form"],
      }),
    } as never,
    { agent: "a1", session_id: "s2" } as never,
  );

  // Wait for the approval request to appear
  let reqId: string | undefined;
  for (let i = 0; i < 20; i++) {
    const found = runApprovals.pending().find((r) => r.task_id === "t-save-1");
    if (found) {
      reqId = found.id;
      break;
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.ok(reqId, "saving step still creates a pending approval");
  assert.ok(sent.some((s) => String(s.payload.text ?? "").includes("Waiting for the owner's approval")));

  runApprovals.decide(reqId, "approve", "cheng");
  const out = await pending;
  assert.ok(out && "text" in out, "proceeds once owner approves");
});
