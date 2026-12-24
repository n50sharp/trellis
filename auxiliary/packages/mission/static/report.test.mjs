// R112f: ended mission report card on the kanban board and pictures in Agent Chat.
import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeDocument } from "../src/kanban/fakedom.ts";
import { renderBoard } from "./kanban.mjs";
import { renderChatMessages } from "./chat.mjs";

const sampleReport = {
  mission_id: "m-1",
  state: "done",
  objective: "Track any aircraft leaving Changi airport for 10 mins",
  met: true,
  verdict: "Objective met.",
  steps: [
    { step: 1, instruction: "Go to Changi Airport", way: "skill", confirmed: true, evidence: "Changi Airport" },
    { step: 2, instruction: "Turn on Live Flights", way: "direct", confirmed: true, evidence: "Live Flights: ON" },
    {
      step: 3,
      instruction: "Follow one aircraft leaving Changi for 10 min",
      way: "agent",
      confirmed: true,
      evidence: "following SQ21",
      targets: [
        { target: "UAL12", from_s: 0, to_s: 300, from: "0:00", to: "5:00", summary: "climbing FL120 -> FL150" },
        { target: "SQ21", from_s: 330, to_s: 600, from: "5:30", to: "10:00", summary: "taxiing -> climbing FL180" },
      ],
    },
  ],
  pictures: [
    { label: "Start (0:00)", at_s: 0, why: "start", ref: "sha256:start1" },
    { label: "End (10:00)", at_s: 600, why: "end", ref: "sha256:end1" },
  ],
  text: [
    "Mission report (done): Objective met.",
    "Objective: Track any aircraft leaving Changi airport for 10 mins",
    "Steps:",
    "1. Go to Changi Airport — way: skill, confirmed (Changi Airport)",
    "2. Turn on Live Flights — way: direct, confirmed (Live Flights: ON)",
    "3. Follow one aircraft leaving Changi for 10 min — way: agent, confirmed",
    "   Targets: UAL12 (0:00 to 5:00): climbing FL120 -> FL150; SQ21 (5:30 to 10:00): taxiing -> climbing FL180",
    "Pictures:",
    "- Start (0:00): sha256:start1",
    "- End (10:00): sha256:end1",
  ].join("\n"),
  at: "2026-12-05T03:00:00Z",
};

test("kanban board renders the mission report card with steps, ways, targets with times and pictures", () => {
  const doc = new FakeDocument();
  const el = doc.createElement("div");
  renderBoard(el, { columns: { todo: [], assigned: [], in_progress: [], needs_you: [], done: [] }, minions: [], report: sampleReport }, { doc, navigate: () => {} });
  const card = el.querySelector(".kanban-report-card");
  assert.ok(card, "report card rendered on board");
  assert.match(card.textContent, /Objective met/);
  assert.match(card.textContent, /Track any aircraft leaving Changi/);
  assert.match(card.textContent, /skill/);
  assert.match(card.textContent, /UAL12.*0:00.*5:00/);
  const imgs = card.querySelectorAll("img");
  assert.equal(imgs.length, 2, "start and end pictures rendered on report card");
  assert.match(imgs[0].src, /sha256%3Astart1/);
  assert.match(imgs[1].src, /sha256%3Aend1/);
});

test("chat renders start/end pictures on a mission report message", () => {
  const doc = new FakeDocument();
  const el = doc.createElement("div");
  renderChatMessages(el, [{ msg_id: "report:m-1", from: "overlord", type: "text", text: sampleReport.text, at: sampleReport.at }], { doc });
  const imgs = el.querySelectorAll(".chat-report-img");
  assert.equal(imgs.length, 2, "start and end pictures rendered in chat");
  assert.match(imgs[0].src, /sha256%3Astart1/);
  assert.match(imgs[1].src, /sha256%3Aend1/);
});
