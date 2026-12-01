// R78 + D45 + D48 (v0.11.1) step 5: Agent Chat shows a plain request and a plain answer, never step traces.
// Specification: docs/v0111-plan.md (D45/D48), CHANGELOG rows D45 and D48; chat/project.ts toMessage().
import assert from "node:assert/strict";
import { test } from "node:test";

import { projectChat, type ChatContext, type ChatEvent, type ChatTaskInfo } from "./project.ts";

const TASKS: Record<string, ChatTaskInfo> = {
  t1: { task_id: "t1", mission_id: "m1", assignee: "minion:n1" },
};
const ctx: ChatContext = { task: (id) => TASKS[id] ?? null };
const ev = (seq: number, kind: string, payload: Record<string, unknown>): ChatEvent => ({ seq, event_id: `e${seq}`, kind, payload });

const LONG = "Open the VAOS page, ".repeat(40);

test("task_assigned + task_result: one short request line and one plain answer, no trace rows", () => {
  const events = [
    ev(1, "task_assigned", {
      op: "create",
      task_id: "t1",
      mission_id: "m1",
      assignee: "minion:n1",
      title: "effibit01: Open VAOS and read the title",
      body: JSON.stringify({ instruction: "Read the VAOS title", steps: ["Open VAOS", "Read the title"] }),
    }),
    ev(2, "task_progress", { task_id: "t1", mission_id: "m1", text: "step 1: pane_open done (pane_open)" }),
    ev(3, "task_progress", { task_id: "t1", mission_id: "m1", text: "step 2: ```pane\nVAOS - Fleet\n``` (pane_snapshot)" }),
    ev(4, "task_progress", { task_id: "t1", mission_id: "m1", text: "not running, note kept" }),
    ev(5, "task_result", { task_id: "t1", mission_id: "m1", outcome: "done", text: "The page is called VAOS - Fleet." }),
  ];
  const msgs = projectChat(events, ctx, { mission_id: "m1" });
  assert.equal(msgs.length, 2, JSON.stringify(msgs.map((m) => m.text)));
  assert.equal(msgs[0]!.type, "instruction");
  assert.equal(msgs[0]!.text, "Asked effibit01: Open VAOS; Read the title");
  assert.equal(msgs[1]!.type, "report");
  assert.equal(msgs[1]!.text, "The page is called VAOS - Fleet.");
  assert.equal(msgs[1]!.from, "minion:n1");
  for (const m of msgs) assert.doesNotMatch(m.text, /step \d+:|```|pane_/);
});

test("request line is short and falls back to the instruction, then the machine id", () => {
  const one = projectChat([ev(1, "task_assigned", { task_id: "t1", mission_id: "m1", title: "ryzen: check disk", body: JSON.stringify({ instruction: "Check the disk" }) })], ctx, { mission_id: "m1" });
  assert.equal(one[0]!.text, "Asked ryzen: Check the disk");
  const long = projectChat([ev(1, "task_assigned", { task_id: "t1", mission_id: "m1", title: "ryzen: x", body: JSON.stringify({ instruction: LONG }) })], ctx, { mission_id: "m1" });
  assert.ok(long[0]!.text.length <= 140, String(long[0]!.text.length));
  assert.match(long[0]!.text, /^Asked ryzen: Open the VAOS page/);
  const bare = projectChat([ev(1, "task_assigned", { task_id: "t1", mission_id: "m1", instruction: "look" })], ctx, { mission_id: "m1" });
  assert.equal(bare[0]!.text, "Asked n1: look");
});

test("task_result keeps the plain answer, drops pane-fenced text and step lines", () => {
  const fenced = "All four steps worked.\n```pane\nline one\nline two\n```\nThe model is scribe.";
  const r = projectChat([ev(1, "task_result", { task_id: "t1", mission_id: "m1", text: fenced })], ctx, { mission_id: "m1" });
  assert.equal(r[0]!.text, "All four steps worked.\nThe model is scribe.");
  const json = projectChat([ev(1, "task_result", { task_id: "t1", mission_id: "m1", text: JSON.stringify({ summary: "Opened it." , steps: 3}) })], ctx, { mission_id: "m1" });
  assert.equal(json[0]!.text, "Opened it.");
  const empty = projectChat([ev(1, "task_result", { task_id: "t1", mission_id: "m1", text: "```pane\nx\n```" })], ctx, { mission_id: "m1" });
  assert.equal(empty.length, 1);
  assert.match(empty[0]!.text, /finished/i);
});

test("plain owner-facing progress lines stay; only step traces are dropped", () => {
  const p = projectChat([ev(1, "task_progress", { task_id: "t1", mission_id: "m1", text: "Waiting for the owner's approval on effibit01 (Apprentice mode) before starting: x" })], ctx, { mission_id: "m1" });
  assert.equal(p.length, 1);
  assert.equal(p[0]!.type, "report");
});
