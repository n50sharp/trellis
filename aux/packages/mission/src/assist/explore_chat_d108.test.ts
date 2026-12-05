// D108 (Kheira v1.0.7): approved exploring always explores. The agent's app_learn stop ends only its own free-roam turn, never Kheira's own
// pass; the explore prompt does not invite stopping because the app was explored before.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createExploreChat, exploreClosing, explorePrompt, type ExploreSessionPort } from "./explore_chat.ts";

const base = { session_id: "es-1", pane_id: "p1", app: "Fake map", until: 1_000_000 + 300_000, minutes: 10, minutes_left: 5, ask: "explore the Fake map app for 8 minutes" };

test("D108: the first and the 'again' prompt tell the agent to explore now, never to answer that the app was explored before", () => {
  for (const kind of ["first", "again"] as const) {
    const p = explorePrompt({ ...base, kind });
    assert.match(p, /even if you or an earlier session explored this app before/i);
    assert.match(p, /Never answer that the app is already mapped/i);
    assert.match(p, /ends only your own looking around/i);
    assert.match(p, /skips the ones a working skill already covers|she skips the ones a working skill already covers/i);
    // it no longer says the agent may stop as soon as it has "mapped the app"
    assert.doesNotMatch(p, /when you have mapped the app/i);
  }
});

test("D108: an agent that stops in its first turn still gets Kheira's pass, with most of the time that is left", async () => {
  let nowMs = 1_000_000;
  let sweepLimit = -1;
  let swept = false;
  let turns = 0;
  const port: ExploreSessionPort = {
    panes: () => [{ pane_id: "p1", app: "http://map.test:8080", title: "Fake map", owner_opened: true, in_canvas: true }],
    start: async () => ({ session_id: "es-1", pane_id: "p1", app: "Fake map", minutes: 10, ends_at: new Date(nowMs + 600_000).toISOString() }),
    // the agent said stop in its first turn: the session is no longer active for the agent
    status: () => ({ active: false, steps: 0 }),
    sweep: async (_id, limit, pass) => {
      if (!swept) sweepLimit = limit; // the first pass (D108d: later rounds run too, while time is left)
      swept = true;
      if ((pass ?? 1) > 1) return { saved: [], skipped: [], timeUp: false, message: "" } as never; // D108d: a later round finds nothing new
      return { saved: ["Turn Weather on"], skipped: [], timeUp: false, message: "", alreadyCovered: [{ name: "Live Flights: OFF", skill: "Turn Live Flights on" }] } as never;
    },
    finish: async () => ({ saved: [{ title: "Fake map: Turn Weather on", steps: 2 }], steps: 2, refused: 0 }),
  };
  const chat = createExploreChat({
    session: port,
    turn: async () => {
      turns++;
      nowMs += 45_000; // 45 s, as in the live test
      return { text: "It is already fully mapped in earlier explore sessions, so I did not re-explore it." };
    },
    now: () => nowMs,
  });
  const reply = await chat({ text: "explore the Fake map app for 10 minutes", session_id: "chat-1" });
  assert.ok(turns >= 1, "the agent ran (D108d: one turn per round, more rounds while time is left)");
  assert.ok(swept, "Kheira's own pass ran");
  // 10 minutes in all, 45 s used: the pass gets (almost) all the rest, not a share of the agent's half
  assert.ok(sweepLimit >= 8 * 60_000, `the pass got ${sweepLimit} ms`);
  assert.match(reply ?? "", /Turn Weather on/);
  assert.match(reply ?? "", /Already covered by a working skill, so I left it alone: Live Flights: OFF \(by Turn Live Flights on\)/);
});

test("D108: the closing message names what a working skill already covers", () => {
  const msg = exploreClosing("Fake map", { saved: [], steps: 0, refused: 0 }, "", undefined, { skipped: [], timeUp: false, alreadyCovered: [{ name: "A", skill: "Do A" }, { name: "B", skill: "Do B" }] });
  assert.match(msg, /Already covered by a working skill, so I left them alone: A \(by Do A\); B \(by Do B\)\./);
});
