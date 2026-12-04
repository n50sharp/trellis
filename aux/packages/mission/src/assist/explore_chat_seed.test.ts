// R114: the owner sees the feature seed list in chat on request, and the agent's first prompt carries a short line of it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createExploreChat, explorePrompt, matchExplore, type ExploreSessionPort } from "./explore_chat.ts";

const port = (over: Partial<ExploreSessionPort> = {}): ExploreSessionPort => ({
  panes: () => [],
  start: async () => {
    throw new Error("must not start");
  },
  status: () => ({ active: false, steps: 0 }),
  finish: async () => ({ saved: [], steps: 0, refused: 0 }),
  ...over,
});

test("R114: a request to see the feature list is NOT taken by chat words: it goes to the agent's turn, which uses app_learn seed_list", async () => {
  for (const t of ["show me the feature list", "what abilities did you find?", "what did you read in the app?"]) {
    assert.equal(matchExplore(t), null, t);
    const chat = createExploreChat({ session: port({ seedList: () => "must not answer here" }), turn: async () => { throw new Error("no explore turn"); } });
    assert.equal(await chat({ text: t, session_id: "s1" }), null, t);
  }
  assert.equal(matchExplore("explore this app for 10 minutes")?.minutes, 10);
});

test("R114: the first exploring prompt carries the seed line; the keep-going prompt does not repeat it", () => {
  const base = { session_id: "s1", pane_id: "p1", app: "Shop", until: Date.now() + 60_000, minutes: 15, minutes_left: 15, ask: "explore the shop", seed: "Kheira read the app's own files first and found these candidate abilities: List orders (read)." };
  assert.match(explorePrompt({ ...base, kind: "first" }), /candidate abilities: List orders \(read\)/);
  assert.ok(!/candidate abilities/.test(explorePrompt({ ...base, kind: "again" })));
  assert.ok(!/candidate abilities/.test(explorePrompt({ ...base, seed: undefined, kind: "first" })));
});

test("R114: an explore start passes the session's seed line to the agent's first turn", async () => {
  const prompts: string[] = [];
  const chat = createExploreChat({
    session: port({
      panes: () => [{ pane_id: "p1", app: "http://fake.test", title: "Shop", owner_opened: true, in_canvas: true }],
      start: async () => ({ session_id: "s1", pane_id: "p1", app: "Shop", ends_at: new Date(Date.now() + 5_000).toISOString(), minutes: 1, seed: "SEEDLINE" }),
      status: () => ({ active: false, steps: 0 }),
    }),
    turn: async ({ prompt }) => (prompts.push(prompt), { text: "done" }),
  });
  await chat({ text: "explore this app", session_id: "c1", canvasPane: "p1" });
  assert.ok(prompts.length >= 1);
  assert.match(prompts[0]!, /SEEDLINE/);
});
