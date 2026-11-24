// T110 step 2 tests: alert rule, dedupe and mute (spec 009 decision 8, scenario 5).
import assert from "node:assert/strict";
import { test } from "node:test";

import { Alerts, alertFor, matchesInterest, memoryNotifications } from "./alerts.ts";
import { projectChat, type ChatEvent } from "./project.ts";

function finding(seq: number, payload: Record<string, unknown>): ChatEvent {
  return { seq, event_id: `e${seq}`, kind: "mission_finding", payload: { mission_id: "m1", task_id: "t1", ...payload } };
}

test("alert rule: interest flag, goal at risk, interest word match, blocked; plain finding is not an alert", () => {
  assert.equal(alertFor(finding(1, { finding_id: "f1", text: "x", goal_at_risk: true }), "m1")?.severity, "high");
  assert.equal(alertFor(finding(1, { finding_id: "f1", text: "x", matched_interest: "delay" }), "m1")?.severity, "warn");
  assert.equal(alertFor(finding(1, { finding_id: "f1", text: "A DELAY was posted" }), "m1", ["delay"])?.key, "m1/finding:f1");
  assert.equal(alertFor(finding(1, { finding_id: "f1", text: "delayed" }), "m1", ["delay"]), null, "whole words only");
  assert.equal(alertFor(finding(1, { finding_id: "f1", text: "nothing" }), "m1", ["delay"]), null);
  const blocked: ChatEvent = { seq: 2, event_id: "e2", kind: "task_blocked", payload: { task_id: "t1", run_id: "r", block_reason: "capability_gap" } };
  assert.deepEqual(alertFor(blocked, "m1"), { key: "m1/task:t1", severity: "warn", reason: "blocked: capability_gap" });
  assert.equal(matchesInterest("Intrusion at camera 7", ["camera 7"]), "camera 7");
});

test("dedupe: one row and one alert message per mission + finding id; mute raises none", async () => {
  const n = memoryNotifications();
  const routed: string[] = [];
  const alerts = new Alerts({ notifications: n, interests: () => ["delay"], route: (r) => routed.push(r.id) });
  const evs = [finding(1, { finding_id: "f1", text: "delay posted" }), finding(2, { finding_id: "f1", text: "delay posted again" })];
  assert.ok(await alerts.observe(evs[0]!, "m1"));
  assert.equal(await alerts.observe(evs[1]!, "m1"), null);
  assert.deepEqual([...n.rows.keys()], ["m1/finding:f1"]);
  assert.deepEqual(routed, ["m1/finding:f1"]);

  const ctx = { task: () => ({ task_id: "t1", mission_id: "m1", assignee: "minion:a" }), ...alerts.context() };
  const msgs = projectChat(evs, ctx, { mission_id: "m1" });
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0]!.type, "alert");
  assert.deepEqual(msgs[0]!.actions.map((a) => a.action), ["redirect", "ask", "dismiss"]);

  await alerts.close("m1/finding:f1", "dismissed", "human:cheng");
  assert.deepEqual(projectChat(evs, ctx, { mission_id: "m1" })[0]!.actions.map((a) => a.done), Array(3).fill("Dismissed by human:cheng"));

  await alerts.mute("m1", true, "human:cheng");
  assert.equal(await alerts.observe(finding(3, { finding_id: "f2", text: "delay" }), "m1"), null);
  const muted = projectChat([finding(3, { finding_id: "f2", text: "delay" })], ctx, { mission_id: "m1" });
  assert.equal(muted[0]!.type, "finding");
  assert.deepEqual(muted[0]!.actions, []);
  await alerts.mute("m1", false, "human:cheng");
  assert.ok(await alerts.observe(finding(3, { finding_id: "f2", text: "delay" }), "m1"));
});
