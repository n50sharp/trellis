// v1.1.2 X4 (docs/e2e-effibit01/2026-12-11/explore-causes.md fix 3): after the new skills' tests, exploring from the chat re-checks the saved skills
// that cover items (port.recheck), in what is left of the same time and under the same one approval, and the closing message counts the tries:
// "I made N tries: X new items, Y re-checks of saved skills (Z still work), W failed; T not reached." New skills are reported, not required.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createExploreChat, exploreClosing, type ExploreSessionPort, type SkillTestRun } from "./explore_chat.ts";
import { triesOf, type Continued, type RecheckRun } from "../learn/explore_skill.ts";

const RECHECKS: RecheckRun[] = [
  { name: "Earthquakes", kind: "ability", skill: "Get earthquakes", result: "works" },
  { name: "Launches", kind: "ability", skill: "Get launches", result: "works" },
  { name: "Cyclones", kind: "ability", skill: "Get cyclones", result: "works" },
  { name: "Floods", kind: "ability", skill: "Get floods", result: "works" },
  { name: "Aircraft", kind: "ability", skill: "Find aircraft", result: "failed", why: "I could not see the list" },
  { name: "Orders", kind: "feature", skill: "Delete orders", result: "unsafe", why: "its test would change the app's data" },
];

const tries = triesOf(
  RECHECKS.map((r) =>
    r.result === "works" || r.result === "failed"
      ? { name: r.name, kind: r.kind, way: "recheck" as const, outcome: r.result === "works" ? ("covered" as const) : ("failed" as const), skill: r.skill, presses: 0 }
      : { name: r.name, kind: r.kind, outcome: "covered" as const, skipped: "covered" as const, recheck: r.result, skill: r.skill, presses: 0 },
  ),
);
const cont = (o: Partial<Continued> = {}): Continued => ({ firstTime: false, newSkills: 0, newWay: 0, alreadyKnown: 1, left: 1, changes: [], version: 4, tries, ...o });

function port(o: { endsIn?: number; tests?: SkillTestRun[] } = {}) {
  const seen: { order: string[]; recheckLimit?: number; approvals: number } = { order: [], approvals: 0 };
  const session: ExploreSessionPort = {
    panes: () => [{ pane_id: "p1", app: "Quake Map", title: "Quake Map", owner_opened: true }],
    start: async () => {
      seen.approvals++;
      return { session_id: "s1", pane_id: "p1", app: "Quake Map", ends_at: new Date(Date.now() + (o.endsIn ?? 50_000)).toISOString(), minutes: 8 };
    },
    status: () => ({ active: false, steps: 0 }),
    sweep: async () => {
      seen.order.push("sweep");
      return { saved: [], skipped: [], timeUp: false, message: "", alreadyCovered: RECHECKS.map((r) => ({ name: r.name, skill: r.skill })), rechecks: RECHECKS } as never;
    },
    finish: async () => {
      seen.order.push("finish");
      return { saved: o.tests ? [{ title: "Quake Map: Get volcanoes", steps: 2 }] : [], steps: o.tests ? 2 : 0, refused: 0 };
    },
    verify: async () => {
      seen.order.push("verify");
      return o.tests ?? [];
    },
    recheck: async (_id, limitMs) => {
      seen.order.push("recheck");
      seen.recheckLimit = limitMs;
      return limitMs <= 0 ? RECHECKS.map((r) => (r.result === "unsafe" ? r : { ...r, result: "not_reached" as const, why: "the time was up" })) : RECHECKS;
    },
    review: async () => {
      seen.order.push("review");
      return cont();
    },
  };
  return { session, seen };
}

test("X4: the chat re-checks after the new skills' tests, in the time left of the same run, with the one approval; the message counts the tries", async () => {
  const p = port({ tests: [{ title: "Quake Map: Get volcanoes", status: "working", words: "working" }] });
  const out = await createExploreChat({ session: p.session, turn: async () => ({ text: "", stop_reason: "end" }), skillText: () => "b", holds: null })({ text: "explore Quake Map for 8 minutes", session_id: "c1" });
  assert.deepEqual(p.seen.order, ["sweep", "finish", "verify", "recheck", "review"], "re-checks come after the not-yet-tried items and the new skills' tests");
  assert.equal(p.seen.approvals, 1, "the same one approval");
  assert.ok(p.seen.recheckLimit !== undefined && p.seen.recheckLimit > 0 && p.seen.recheckLimit <= 50_000, `the re-checks get only what is left of the same time (${p.seen.recheckLimit})`);
  assert.match(out!, /I made 5 tries: 0 new items, 5 re-checks of saved skills \(4 still work\), 1 failed; 0 not reached\./);
  assert.match(out!, /I did not re-run 1 saved skill \(Delete orders\): its test would change the app's data\./);
  assert.match(out!, /I saved one skill to Learned skills: "Quake Map: Get volcanoes"/, "a new skill is still reported");
  assert.ok(!/Already covered by a working skill/.test(out!), "re-checked items are counted in the tries, not listed as left alone");
});

test("X4: no new skill is needed: a second run with nothing new still reports its tries (verify is not called, the re-checks are)", async () => {
  const p = port();
  const out = await createExploreChat({ session: p.session, turn: async () => ({ text: "", stop_reason: "end" }), skillText: () => "b", holds: null })({ text: "explore Quake Map", session_id: "c2" });
  assert.deepEqual(p.seen.order, ["sweep", "finish", "recheck", "review"]);
  assert.match(out!, /I made 5 tries/);
});

test("X4: the time limit still stops the run: when the time is used up the re-checks get no time and are not run", async () => {
  const p = port({ endsIn: -1_000 });
  await createExploreChat({ session: p.session, turn: async () => ({ text: "", stop_reason: "end" }), skillText: () => "b", holds: null })({ text: "explore Quake Map", session_id: "c3" });
  assert.equal(p.seen.recheckLimit, 0);
});

test("X4: exploreClosing without the tries (an older machine) keeps the old lines; with them it adds the count after 'Continued from last time'", () => {
  const end = { saved: [], steps: 0, refused: 0 };
  const sweep = { skipped: [], timeUp: false, alreadyCovered: [{ name: "Earthquakes", skill: "Get earthquakes" }] };
  const { tries: _none, ...noTries } = cont();
  const old = exploreClosing("Quake Map", end, "", undefined, sweep, undefined, undefined, noTries);
  assert.match(old, /Already covered by a working skill, so I left it alone: Earthquakes \(by Get earthquakes\)/);
  assert.ok(!/I made \d+ tr/.test(old));
  const now = exploreClosing("Quake Map", end, "", undefined, sweep, undefined, undefined, cont(), RECHECKS);
  assert.ok(now.indexOf("Continued from last time") < now.indexOf("I made 5 tries"));
  assert.ok(!/Already covered by a working skill/.test(now));
});
