// R121: exploreClosing and createExploreChat include the coverage report (covered, failed with why, not reached).
import assert from "node:assert/strict";
import { test } from "node:test";
import { createExploreChat, exploreClosing, type ExploreSessionPort, type SkillTestRun } from "./explore_chat.ts";

const end = {
  saved: [
    { id: "s1", title: "Fake shop: List orders", name: "List orders", steps: 1 },
    { id: "s2", title: "Fake shop: Check alerts", name: "Check alerts", steps: 1 },
  ],
  steps: 2,
  refused: 1,
};

const sweepCoverage = [
  { name: "Delete order", kind: "change" as const, status: "not_reached" as const, notReached: "refused by the guard" },
  { name: "List orders", kind: "read" as const, status: "covered" as const },
  { name: "Check alerts", kind: "read" as const, status: "covered" as const },
  { name: "Get forecast", kind: "read" as const, status: "not_reached" as const, notReached: "needs a key" },
  { name: "Show order details", kind: "read" as const, status: "not_reached" as const, notReached: "needs a selection" },
  { name: "List invoices", kind: "read" as const, status: "not_reached" as const, notReached: "time ran out" },
];

const tests: SkillTestRun[] = [
  { title: "Fake shop: List orders", status: "working", words: "working" },
  { title: "Fake shop: Check alerts", status: "not_working", words: "not working yet: never saw Alerts heading" },
];

test("R121: exploreClosing lists working under covered, not_working under failed with reason, and not_reached with reasons, one line each, reads before changes", () => {
  const msg = exploreClosing(
    "Fake shop",
    end,
    "",
    undefined,
    {
      skipped: [],
      timeUp: true,
      coverage: sweepCoverage,
    } as never,
    tests,
  );

  // Working skill is under covered; not_working skill is under failed with its reason
  assert.match(msg, /List orders/);
  assert.match(msg, /Check alerts/);
  assert.match(msg, /never saw Alerts heading/);

  // All not_reached reasons appear
  assert.match(msg, /List invoices.*time ran out/i);
  assert.match(msg, /Delete order.*refused by the guard/i);
  assert.match(msg, /Show order details.*needs a selection/i);
  assert.match(msg, /Get forecast.*needs a key/i);

  // One line each, most useful first (reads before changes)
  const lines = msg.split("\n").map((l) => l.trim()).filter(Boolean);
  const coveredReadLine = lines.findIndex((l) => /List orders/.test(l) && /covered/i.test(l));
  const changeLine = lines.findIndex((l) => /Delete order/.test(l) && /guard/i.test(l));
  assert.ok(coveredReadLine >= 0, "List orders has its own covered line");
  assert.ok(changeLine >= 0, "Delete order has its own not-reached line");
  assert.ok(coveredReadLine < changeLine, "reads appear before changes");
});

test("R121: createExploreChat end-to-end includes coverage report from sweep and verify", async () => {
  let nowMs = 1_000_000;
  const port: ExploreSessionPort = {
    panes: () => [{ pane_id: "p1", app: "http://shop.test:8080", title: "Fake shop", owner_opened: true, in_canvas: true }],
    start: async () => ({ session_id: "es-1", pane_id: "p1", app: "Fake shop", minutes: 10, ends_at: new Date(nowMs + 600_000).toISOString() }),
    status: () => ({ active: false, steps: 2 }),
    sweep: async () => ({
      saved: ["List orders", "Check alerts"],
      skipped: [],
      timeUp: true,
      message: "Saved 2.",
      coverage: sweepCoverage,
    } as never),
    finish: async () => end,
    verify: async () => tests,
  };

  const chat = createExploreChat({
    session: port,
    turn: async () => ({ text: "I looked around Fake shop." }),
    now: () => nowMs,
  });

  const reply = await chat({ text: "explore Fake shop", session_id: "chat-cov" });
  assert.ok(reply, "explore chat returned a closing message");
  assert.match(reply, /List orders/);
  assert.match(reply, /Check alerts/);
  assert.match(reply, /never saw Alerts heading/);
  assert.match(reply, /Get forecast.*needs a key/i);
  assert.match(reply, /Delete order.*refused by the guard/i);
});
