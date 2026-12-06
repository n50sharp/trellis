// D110a: exploring from the chat continues where the last run stopped: "from scratch" clears the journal, the app's exploring method is in the
// first prompt, the run is reviewed after the test runs, and the closing message says what was continued.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createExploreChat, exploreClosing, explorePrompt, matchExplore, type ExploreSessionPort, type SkillTestRun } from "./explore_chat.ts";
import { continuedLine, type Continued } from "../learn/explore_skill.ts";

const cont = (o: Partial<Continued> = {}): Continued => ({ firstTime: false, newSkills: 2, newWay: 1, alreadyKnown: 3, left: 1, changes: ["pressing the control now goes later (helped 1, wasted 6 presses)"], version: 3, ...o });

test("D110a: matchExplore reads 'from scratch' and plain explore asks stay the same", () => {
  assert.deepEqual(matchExplore("explore this app for 5 minutes"), { minutes: 5 });
  assert.deepEqual(matchExplore("explore the god eye view again from scratch"), { minutes: 15, fromScratch: true });
  assert.equal(matchExplore("explore it, start over")?.fromScratch, true);
  assert.equal(matchExplore("what is from scratch exploring?"), null);
});

test("D110a: the first prompt carries the app's exploring method; the 'again' prompt does not repeat it", () => {
  const base = { session_id: "s1", pane_id: "p1", app: "Fleet Map", until: Date.now() + 60_000, minutes: 15, minutes_left: 15, ask: "explore it" };
  const first = explorePrompt({ ...base, kind: "first", method: "1. the app's own command\n2. pressing the control" });
  assert.match(first, /Your exploring method for this app/);
  assert.match(first, /1\. the app's own command/);
  assert.ok(first.indexOf("Your exploring method") < first.indexOf("How to explore (the explore-an-app skill)"), "the app's method comes first");
  assert.ok(!/Your exploring method/.test(explorePrompt({ ...base, kind: "again", method: "x" })));
  assert.ok(!/Your exploring method/.test(explorePrompt({ ...base, kind: "first" })));
});

test("D110a: the closing message has the 'Continued from last time' line with the counts and what the method learned", () => {
  const end = { saved: [{ title: "Fleet Map: Show alerts", steps: 1 }], steps: 1, refused: 0 };
  const text = exploreClosing("Fleet Map", end, "", undefined, undefined, undefined, undefined, cont());
  assert.match(text, /Continued from last time: 2 new skills, 1 tried a new way, 3 skipped as already known, 1 still left; the exploring method was updated \(pressing the control now goes later/);
  assert.match(continuedLine(cont({ firstTime: true }), "Fleet Map"), /first time exploring Fleet Map/);
  assert.match(continuedLine(cont({ changes: [] }), "Fleet Map"), /the exploring method stayed the same/);
  assert.ok(!/Continued from last time/.test(exploreClosing("Fleet Map", end)), "no line when the machine keeps no exploring skill");
});

test("D110a: the chat starts with from_scratch, hands the method to the prompt, reviews after the tests and closes with the line", async () => {
  const seen: { start?: Record<string, unknown>; prompts: string[]; reviewed?: readonly SkillTestRun[] } = { prompts: [] };
  const tests: SkillTestRun[] = [{ title: "Fleet Map: Show alerts", status: "working", words: "working" }];
  const session: ExploreSessionPort = {
    panes: () => [{ pane_id: "p1", app: "Fleet Map", title: "Fleet Map", owner_opened: true }],
    start: async (p) => {
      seen.start = p as unknown as Record<string, unknown>;
      return { session_id: "s1", pane_id: "p1", app: "Fleet Map", ends_at: new Date(Date.now() + 60_000).toISOString(), minutes: 1, method: "1. the app's own command" };
    },
    status: () => ({ active: false, steps: 1 }),
    finish: async () => ({ saved: [{ title: "Fleet Map: Show alerts", steps: 1 }], steps: 1, refused: 0 }),
    verify: async () => tests,
    review: async (_id, t) => {
      seen.reviewed = t;
      return cont();
    },
  };
  const chat = createExploreChat({ session, turn: async (req) => (seen.prompts.push(req.prompt), { text: "done", stop_reason: "end" }), skillText: () => "built-in" });
  const out = await chat({ text: "explore Fleet Map again from scratch", session_id: "chat1" });
  assert.equal(seen.start?.["from_scratch"], true);
  assert.match(seen.prompts[0]!, /Your exploring method for this app/);
  assert.deepEqual(seen.reviewed, tests);
  assert.match(out!, /Continued from last time: 2 new skills/);
});

test("D110a: a review that fails never breaks the closing message", async () => {
  const session: ExploreSessionPort = {
    panes: () => [{ pane_id: "p1", app: "Fleet Map", title: "Fleet Map", owner_opened: true }],
    start: async () => ({ session_id: "s1", pane_id: "p1", app: "Fleet Map", ends_at: new Date(Date.now() + 60_000).toISOString(), minutes: 1 }),
    status: () => ({ active: false, steps: 1 }),
    finish: async () => ({ saved: [{ title: "x", steps: 1 }], steps: 1, refused: 0 }),
    verify: async () => [],
    review: async () => {
      throw new Error("disk full");
    },
  };
  const out = await createExploreChat({ session, turn: async () => ({ text: "done", stop_reason: "end" }), skillText: () => "b" })({ text: "explore Fleet Map", session_id: "c" });
  assert.match(out!, /Exploring Fleet Map is finished/);
  assert.ok(!/Continued from last time/.test(out!));
});
