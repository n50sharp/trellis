// R119 (Kheira v1.0.6, docs 68 item 6): explore past a selection. Many buttons (follow, details) only show on a selected item's card, so
// exploring opens item cards from the app's own lists ("Items in view", search results) and explores the card's buttons; the skills it
// saves have an [item] blank. Small fake apps only: nothing here names a real app.
import assert from "node:assert/strict";
import { test } from "node:test";
import { FeatureList, type ExploreView } from "./explore.ts";
import { exploreObjectives, type ObjectiveSurface } from "./objective.ts";
import { cardButtons, findItemLists, itemSkillName } from "./items.ts";
import { substituteTarget, withObjectiveInputs } from "./params.ts";
import type { LearnedSkillData, LearnStep, ObjectiveGoal, SkillInput } from "./types.ts";

const APP = "http://fleet.test";

interface FakeOpts {
  /** the list's heading (default "Items in view") */
  heading?: string;
  items?: string[];
  /** buttons the selected item's card shows */
  card?: string[];
  /** items whose card shows no buttons at all */
  emptyCards?: string[];
}

/** A fake app: a list of items; selecting one shows its card (Follow, Details, Close card). Follow changes the address, Details shows new fields. */
function fakeApp(o: FakeOpts = {}) {
  const heading = o.heading ?? "Items in view";
  const items = o.items ?? ["Alpha", "Bravo", "Charlie"];
  const card = o.card ?? ["Follow", "Details", "Close card"];
  let selected: string | undefined;
  let following: string | undefined;
  let details = false;
  const acts: Array<Record<string, unknown>> = [];
  const saved: Array<{ name: string; goal?: ObjectiveGoal; steps: string[] }> = [];
  let steps: string[] = [];
  const view = (): ExploreView => {
    const refs: ExploreView["refs"] = [{ ref: "e1", role: "button", name: "Menu" }];
    let n = 1;
    for (const it of items) refs.push({ ref: `e${++n}`, role: "link", name: it, heading } as ExploreView["refs"][number]);
    if (selected !== undefined) {
      refs.push({ ref: `e${++n}`, role: "heading", name: selected });
      if (!o.emptyCards?.includes(selected)) for (const b of card) refs.push({ ref: `e${++n}`, role: "button", name: b });
      if (details) for (const f of ["Speed", "Altitude"]) refs.push({ ref: `e${++n}`, role: "heading", name: f });
    }
    const q = following !== undefined ? `?follow=${following}` : "";
    return { url: `${APP}/map${q}`, title: "Fleet map", viewport: { w: 1280, h: 720 }, refs };
  };
  const surface: ObjectiveSurface = {
    look: async () => view(),
    act: async (req) => {
      acts.push(req);
      if (req["kind"] === "navigate") {
        selected = undefined;
        following = undefined;
        details = false;
        return { ok: true };
      }
      const name = String(req["text"] ?? "");
      if (!view().refs.some((r) => r.name === name)) return { ok: false, summary: "I cannot find that on the page as it is now" };
      steps.push(name);
      if (items.includes(name)) selected = name;
      else if (name === "Follow") following = selected;
      else if (name === "Details") details = true;
      else if (name === "Close card") selected = undefined;
      return { ok: true };
    },
    save: async (name, goal) => {
      if (steps.length === 0) throw new Error("nothing new was recorded since the last saved skill");
      saved.push({ name, ...(goal ? { goal } : {}), steps });
      steps = [];
      return name;
    },
    drop: async () => {
      steps = [];
    },
  };
  return { surface, view, acts, saved };
}

const run = (app: ReturnType<typeof fakeApp>, features = new FeatureList(APP)) => {
  features.add(app.view());
  return exploreObjectives({ readyGapMs: 0, features, surface: app.surface, limitMs: 60_000, now: () => 0 });
};

test("R119: a Follow button that only shows on a selected list item: exploring opens the item and saves 'Follow [item]'", async () => {
  const app = fakeApp();
  assert.ok(!app.view().refs.some((r) => r.name === "Follow"), "no Follow on the first screen");
  const out = await run(app);
  assert.ok(out.saved.includes("Follow [item]"), out.message);
  const follow = app.saved.find((s) => s.name === "Follow [item]")!;
  assert.deepEqual(follow.steps, ["Alpha", "Follow"], "the skill selects the item, then presses Follow");
  assert.deepEqual(follow.goal?.inputs, [{ name: "item", example: "Alpha", source: "item" }]);
  assert.equal(follow.goal?.check?.kind, "address");
  assert.ok(follow.goal?.check && "value" in follow.goal.check === false, "the address value is the item's, so the check does not keep it");
});

test("R119: the card's other buttons get skills too, and the items themselves are not saved one by one as 'Use Alpha'", async () => {
  const app = fakeApp();
  const out = await run(app);
  assert.ok(out.saved.includes("Details [item]") || out.saved.includes("Details of [item]"), out.message);
  assert.ok(!out.saved.some((n) => /Alpha|Bravo|Charlie/.test(n)), "no skill per list entry");
});

test("R119: a Close card button that shows nothing new is skipped with a plain reason, never saved", async () => {
  const app = fakeApp();
  const out = await run(app);
  assert.ok(!out.saved.some((n) => /Close card/.test(n)));
  assert.ok(out.skipped.some((s) => s.name === "Close card" && /changed nothing/.test(s.why)), JSON.stringify(out.skipped));
});

test("R119: when the first item shows no buttons, the next one is tried", async () => {
  const app = fakeApp({ emptyCards: ["Alpha"] });
  const out = await run(app);
  const follow = app.saved.find((s) => s.name === "Follow [item]");
  assert.ok(follow, out.message);
  assert.equal(follow!.goal?.inputs?.[0]?.example, "Bravo");
});

test("R119: search results are item lists too", async () => {
  const app = fakeApp({ heading: "Search results" });
  const out = await run(app);
  assert.ok(out.saved.includes("Follow [item]"), out.message);
});

test("R119: a risky card button (Delete) is never pressed", async () => {
  const app = fakeApp({ card: ["Follow", "Delete item"] });
  await run(app);
  assert.ok(!app.acts.some((a) => String(a["text"]).includes("Delete")));
});

test("R119: no item list on the page: nothing changes and nothing is opened", async () => {
  const app = fakeApp({ items: [] });
  const out = await run(app);
  assert.ok(!out.saved.some((n) => n.includes("[item]")));
});

test("R119: items.ts: item lists need a list heading and two names; card buttons are the new, safe, named buttons", () => {
  const app = fakeApp();
  const lists = findItemLists(app.view(), APP);
  assert.equal(lists.length, 1);
  assert.deepEqual(lists[0]!.items, ["Alpha", "Bravo", "Charlie"]);
  const menuOnly: ExploreView = { url: APP, title: "x", viewport: { w: 1, h: 1 }, refs: [{ ref: "a", role: "button", name: "One" }, { ref: "b", role: "button", name: "Two" }] };
  assert.deepEqual(findItemLists(menuOnly, APP), []);
  const base = app.view();
  const card: ExploreView = { ...base, refs: [...base.refs, { ref: "x1", role: "heading", name: "Alpha" }, { ref: "x2", role: "button", name: "Follow" }, { ref: "x3", role: "button", name: "Delete item" }, { ref: "x4", role: "button", name: "Alpha" }] };
  assert.deepEqual(cardButtons(base, card, "Alpha", APP).map((r) => r.name), ["Follow"]);
});

test("R119: skill names: one word = 'Follow [item]'; a noun at the end reads 'Show details of [item]'", () => {
  assert.equal(itemSkillName("Follow"), "Follow [item]");
  assert.equal(itemSkillName("Show details"), "Show details of [item]");
  assert.equal(itemSkillName("Ride along"), "Ride along [item]");
});

const itemInput: SkillInput = { name: "item", example: "Alpha", source: "item" };
const pick = (name: string): LearnStep => ({ kind: "click", target: { role: "link", name, point: { x: 5, y: 5 }, vw: 100, vh: 100 } });

test("R119: a run picks the item it is given: the click step takes the input's value; the recorded one when none is given", () => {
  const given = substituteTarget(pick("Alpha"), [itemInput], new Map([["item", "Bravo"]]));
  assert.equal(given.kind === "click" && given.target.name, "Bravo");
  const same = pick("Alpha");
  assert.equal(substituteTarget(same, [itemInput], new Map([["item", "Alpha"]])), same);
  const other = pick("Follow");
  assert.equal(substituteTarget(other, [itemInput], new Map([["item", "Bravo"]])), other, "only the click that picked the item changes");
  assert.equal(substituteTarget(pick("Alpha"), [{ ...itemInput, source: "type" }], new Map([["item", "Bravo"]])).kind, "click");
});

test("R119: the item blank goes in front of the blanks found in typed text, and a blank with the same example is not doubled", () => {
  const data = { v: 1, app: { name: "x", origin: APP }, name: "Follow [item]", start_url: APP, steps: [], inputs: [{ name: "query", example: "Alpha", source: "type" }, { name: "number", example: "7", source: "type" }] } as LearnedSkillData;
  const out = withObjectiveInputs(data, [itemInput]);
  assert.deepEqual(out.inputs?.map((i) => i.name), ["item", "number"]);
  assert.equal(withObjectiveInputs(data, undefined), data);
});
