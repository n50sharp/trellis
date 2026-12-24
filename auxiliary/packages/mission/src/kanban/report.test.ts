// An ended mission gets one plain report in chat and on its board card with steps, ways, targets with times and pictures.
import assert from "node:assert/strict";
import { test } from "node:test";

import * as reportModule from "./report.ts";
import { buildMissionReport, type MissionReport } from "./report.ts";
import { KanbanProjection } from "./project.ts";

test("an ended mission gets one plain report in chat and on its card with steps, ways, targets with times and pictures", () => {
  const report: MissionReport = buildMissionReport({
    mission_id: "m-1",
    state: "done",
    objective: "Track any aircraft leaving Changi airport using God's Eye View for 10 mins",
    met: true,
    verdict: "Objective met.",
    stepResults: [
      { step: 1, instruction: "Go to Changi Airport", way: "skill", tried: ["skill"], confirmed: true, evidence: "Place readout shows Changi Airport" },
      { step: 2, instruction: "Turn on Live Flights", way: "direct", tried: ["direct"], confirmed: true, evidence: "Live Flights: ON" },
      {
        step: 3,
        instruction: "Follow one aircraft leaving Changi for 10 min",
        way: "agent",
        tried: ["agent"],
        confirmed: true,
        evidence: "following SQ21: climbing FL180",
        watch: {
          checks: 21,
          lines: ["Check 1 (0:00 of 10:00): following UAL12 — climbing FL120."],
          pictures: [
            { at_s: 0, why: "start", ref: "sha256:startpic" },
            { at_s: 330, why: "change", ref: "sha256:changepic" },
            { at_s: 600, why: "end", ref: "sha256:endpic" },
          ],
          ended: "time",
          target: "SQ21",
          targets: [
            { target: "UAL12", from_s: 0, to_s: 300, summary: "climbing FL120 -> FL150" },
            { target: "SQ21", from_s: 330, to_s: 600, summary: "taxiing -> climbing FL180" },
          ],
        },
      },
    ],
    at: "2026-12-05T03:00:00Z",
  });

  assert.equal(report.state, "done");
  assert.equal(report.met, true);
  assert.equal(report.steps.length, 3);
  assert.equal(report.steps[0]!.way, "skill");
  assert.equal(report.steps[0]!.confirmed, true);
  assert.equal(report.steps[1]!.way, "direct");
  assert.equal(report.steps[2]!.targets?.length, 2);
  assert.equal(report.steps[2]!.targets![0]!.from, "0:00");
  assert.equal(report.steps[2]!.targets![0]!.to, "5:00");
  assert.equal(report.pictures.length, 3);
  assert.equal(report.pictures[0]!.ref, "sha256:startpic");
  assert.equal(report.pictures[2]!.ref, "sha256:endpic");

  // Plain words text for Agent Chat
  assert.match(report.text, /Track any aircraft leaving Changi/);
  assert.match(report.text, /Objective met/);
  assert.match(report.text, /Go to Changi Airport/);
  assert.match(report.text, /skill/);
  assert.match(report.text, /confirmed/);
  assert.match(report.text, /UAL12.*0:00.*5:00/);
  assert.match(report.text, /SQ21.*5:30.*10:00/);
  assert.match(report.text, /sha256:startpic/);
  assert.match(report.text, /sha256:endpic/);

  // Kanban projection keeps the report on the mission's board
  const k = new KanbanProjection();
  k.apply({ seq: 1, kind: "task_assigned", payload: { task_id: "t1", mission_id: "m-1", title: "Run steps", assignee: "minion:n1" } });
  k.apply({ seq: 2, kind: "task_result", payload: { task_id: "t1", mission_id: "m-1", outcome: "done" } });
  k.apply({ seq: 3, kind: "mission_state_change", payload: { mission_id: "m-1", from: "judging", to: "done" } });
  k.apply({ seq: 4, kind: "mission_msg", payload: { mission_id: "m-1", msg_id: "report:m-1", from: "overlord", text: report.text, report, at: report.at } });
  const board = k.board("m-1");
  assert.ok(board.report, "board carries the mission report");
  assert.equal(board.report!.objective, report.objective);
  assert.equal(board.report!.pictures.length, 3);
});

test("a mission with no goals says it was not checked, and names what was left open", () => {
  assert.equal(reportModule.unjudgedVerdict([]), "Finished, but not checked: the mission had no goals.");
  assert.equal(
    reportModule.unjudgedVerdict(["step 2 (Turn on Live Flights) was skipped", "card 1 of 1 (Read the price) ended without its result"]),
    "Finished, but not fully checked: step 2 (Turn on Live Flights) was skipped; card 1 of 1 (Read the price) ended without its result. The mission had no goals.",
  );
});

test("open steps: doubt, skipped and not confirmed are named; a confirmed step is not", () => {
  const step = (n: number, instruction: string, over: { confirmed?: boolean; doubt?: boolean; skipped?: boolean } = {}) => ({
    step: n, instruction, way: "agent" as const, tried: ["agent" as const], confirmed: true, evidence: "seen", ...over,
  });
  assert.deepEqual(
    reportModule.openSteps([
      step(1, "Open the map"),
      step(2, "Turn on Live Flights", { doubt: true }),
      step(3, "Zoom in", { confirmed: false, skipped: true }),
      step(4, "Follow SQ21", { confirmed: false }),
    ]),
    ["step 2 (Turn on Live Flights) was not fully checked", "step 3 (Zoom in) was skipped", "step 4 (Follow SQ21) was not confirmed"],
  );
});
