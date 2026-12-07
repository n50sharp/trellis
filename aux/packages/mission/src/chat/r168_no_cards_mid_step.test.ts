// R168c: no suggestion card (type "recommendation") and no finding while a mission step runs; the finding is held and posted when the task ends.
import { test } from "node:test";
import assert from "node:assert/strict";
import { projectChat, setTrustProjector, type ChatContext, type ChatEvent } from "./project.ts";
import { createRecommendations } from "../trust/recommend.ts";

const ctx = { task: () => undefined, mission: () => undefined } as unknown as ChatContext;
let seq = 0;
const ev = (kind: string, payload: Record<string, unknown>): ChatEvent => ({ seq: ++seq, event_id: `e${seq}`, kind, payload: { mission_id: "m1", task_id: "t1", ...payload } });
const rec = (id: string, text: string): ChatEvent => ev("mission_recommendation", { rec_id: id, minion: "n-local", text, source: "correlate" });

test("R168c: a recommendation posted mid-step is dropped; one posted when no step runs stays", () => {
  const recs = createRecommendations({ append: async () => undefined, steer: async () => undefined, now: () => new Date() });
  setTrustProjector((e, out, c, o) => recs.project(e, out, c, o));
  try {
    const before = rec("r0", "before any step");
    const events = [before, ev("task_progress", { text: "Step 3 of 5: turn Live Flights on" }), rec("r1", "Stop working the map surface, use the OpenSky URL"), ev("task_result", { text: "done" }), rec("r2", "after the task")];
    const out = projectChat(events, ctx, { mission_id: "m1" });
    const cards = out.filter((m) => m.type === "recommendation").map((m) => m.text);
    assert.deepEqual(cards, ["before any step", "after the task"]);
  } finally {
    setTrustProjector(null);
  }
});

test("R168c: a finding noted mid-step is held until the task ends", () => {
  const events = [ev("task_progress", { text: "Step 3 of 5: turn Live Flights on" }), ev("mission_finding", { finding_id: "f1", text: "Live Flights row reads STALE" }), ev("task_progress", { text: "Step 3 of 5 confirmed (agent): row on" })];
  const mid = projectChat(events, ctx, { mission_id: "m1" });
  assert.ok(!mid.some((m) => m.type === "finding" || m.type === "alert"), "nothing posted while the step runs");
  const end = projectChat([...events, ev("task_result", { text: "all done" })], ctx, { mission_id: "m1" });
  const kinds = end.map((m) => m.type);
  assert.ok(kinds.includes("finding") || kinds.includes("alert"), kinds.join());
  assert.equal(kinds.at(-1) === "report" || kinds.includes("finding"), true);
});
