// R110b (Kheira v1.0.4): the runtime side of the feature sweep. featureVisitor turns one feature of the list into "open it, look at
// what it does, save one skill"; with sweepFeatures it covers a fake app of many clickable features and says what it skipped.
import assert from "node:assert/strict";
import { test } from "node:test";
import { FeatureList, featureSkillName, featureVisitor, skippedMessage, sweepFeatures, type ExploreView, type SweepSurface } from "./explore.ts";

const APP = "http://gev.test";

/** A fake app: a menu with N layer toggles (switches), a Delete button, and a "Data" tab that shows 3 more buttons once pressed. */
function fakeApp(o: { layers: number; tab?: boolean; noEffect?: string[] }) {
  let tab = false;
  let pressed: string[] = [];
  const acts: Array<Record<string, unknown>> = [];
  const saved: Array<{ name: string; steps: string[] }> = [];
  const view = (): ExploreView => {
    const refs: ExploreView["refs"] = [];
    let n = 0;
    for (let i = 1; i <= o.layers; i++) refs.push({ ref: `e${++n}`, role: "switch", name: `Layer ${i}` });
    refs.push({ ref: `e${++n}`, role: "button", name: "Delete layer" });
    if (o.tab) refs.push({ ref: `e${++n}`, role: "tab", name: "Data" });
    if (tab) for (const x of ["Library", "Stories", "Contacts"]) refs.push({ ref: `e${++n}`, role: "button", name: x });
    return { url: `${APP}/map`, title: "God's Eye View", viewport: { w: 1280, h: 720 }, refs };
  };
  const surface: SweepSurface = {
    look: async () => view(),
    act: async (req) => {
      acts.push(req);
      if (req["kind"] === "navigate") {
        tab = false;
        return { ok: true };
      }
      const name = String(req["text"] ?? "");
      if (!view().refs.some((r) => r.name === name)) return { ok: false, summary: "I cannot find that on the page as it is now" };
      if (name === "Data") tab = true;
      pressed.push(name);
      return { ok: true };
    },
    save: async (name) => {
      const steps = pressed;
      pressed = [];
      if (steps.length === 0) throw new Error("nothing new was recorded since the last saved skill");
      if (steps.every((s) => o.noEffect?.includes(s))) throw new Error("nothing worth keeping");
      saved.push({ name, steps });
      return name;
    },
  };
  return { surface, view, acts, saved };
}

test("R110b: a fake app with 12 features: the sweep runs and saves 12 skills, one per feature, and never presses Delete", async () => {
  const app = fakeApp({ layers: 12 });
  const list = new FeatureList(APP);
  list.add(app.view());
  assert.equal(list.total, 12);
  const out = await sweepFeatures(list, { limitMs: 15 * 60_000, now: () => 0, visit: featureVisitor(list, app.surface) });
  assert.equal(out.saved.length, 12, out.message);
  assert.deepEqual(out.skipped, []);
  assert.equal(new Set(out.saved).size, 12, "12 different skill names");
  assert.ok(out.saved.includes("Turn Layer 7 on and off"));
  assert.ok(!app.acts.some((a) => String(a["text"]).includes("Delete")), "the risky button is never pressed");
  assert.match(out.message, /12 skills/);
  assert.match(out.message, /nothing skipped/);
});

test("R110b: a switch is pressed twice (on, then off) so its skill covers both and the app is left as it was", async () => {
  const app = fakeApp({ layers: 1 });
  const list = new FeatureList(APP);
  list.add(app.view());
  await sweepFeatures(list, { limitMs: 60_000, now: () => 0, visit: featureVisitor(list, app.surface) });
  assert.deepEqual(app.saved[0]!.steps, ["Layer 1", "Layer 1"]);
});

test("R110b: features that only show up after pressing something are added to the list and visited too", async () => {
  const app = fakeApp({ layers: 2, tab: true });
  const list = new FeatureList(APP);
  list.add(app.view());
  assert.equal(list.total, 3);
  const out = await sweepFeatures(list, { limitMs: 60_000, now: () => 0, visit: featureVisitor(list, app.surface) });
  assert.equal(list.total, 6, "Library, Stories, Contacts were found on the Data tab");
  // they are on the page only after Data; the visitor opens the page where they were found and presses Data again when needed
  assert.equal(out.saved.length + out.skipped.length, 6);
  assert.ok(out.saved.includes("Open the Data tab"));
  assert.ok(out.saved.includes("Use Library") || out.skipped.some((s) => s.name === "Library"), out.message);
});

test("R110b: a feature that did nothing worth keeping, or that cannot be found again, is skipped with its plain reason", async () => {
  const app = fakeApp({ layers: 3, noEffect: ["Layer 2"] });
  const list = new FeatureList(APP);
  list.add(app.view());
  const out = await sweepFeatures(list, { limitMs: 60_000, now: () => 0, visit: featureVisitor(list, app.surface) });
  assert.equal(out.saved.length, 2);
  assert.deepEqual(out.skipped.map((s) => s.name), ["Layer 2"]);
  assert.match(out.skipped[0]!.why, /nothing worth keeping/);
  assert.match(out.message, /Layer 2 \(/);
});

test("R110b: time up: the rest of the list is named as skipped (the time was up)", async () => {
  const app = fakeApp({ layers: 5 });
  const list = new FeatureList(APP);
  list.add(app.view());
  let t = 0;
  const visit = featureVisitor(list, app.surface);
  const out = await sweepFeatures(list, { limitMs: 2 * 60_000, now: () => t, visit: async (f) => { t += 60_000; return visit(f); } });
  assert.equal(out.saved.length, 2);
  assert.equal(out.timeUp, true);
  assert.deepEqual(out.skipped.map((s) => s.name), ["Layer 3", "Layer 4", "Layer 5"]);
  assert.match(out.message, /Layer 3, Layer 4, Layer 5/);
});

test("R110b: skippedMessage is empty when nothing was skipped and names everything otherwise", () => {
  assert.equal(skippedMessage([], false), "");
  assert.match(skippedMessage([{ name: "A", why: "the time was up" }, { name: "B", why: "no effect" }], true), /A.*B \(no effect\)/);
});

test("R110b: skill names are plain words by kind of feature", () => {
  assert.equal(featureSkillName({ name: "Flights", role: "switch", ref: "e1", url: APP }), "Turn Flights on and off");
  assert.equal(featureSkillName({ name: "Data", role: "tab", ref: "e1", url: APP }), "Open the Data tab");
  assert.equal(featureSkillName({ name: "Library", role: "button", ref: "e1", url: APP }), "Use Library");
});

test("R120: sweep explores safe reset/clear view/filter buttons and refuses destructive ones", async () => {
  const buttons = ["Reset view", "Clear filter", "Reset account", "Delete file", "Send message"];
  let pressed: string[] = [];
  const acts: Array<Record<string, unknown>> = [];
  const view: ExploreView = {
    url: `${APP}/map`,
    title: "Map",
    viewport: { w: 1280, h: 720 },
    refs: buttons.map((name, i) => ({ ref: `b${i + 1}`, role: "button", name })),
  };
  const surface: SweepSurface = {
    look: async () => view,
    act: async (req) => {
      acts.push(req);
      if (req["kind"] === "navigate") return { ok: true };
      const name = String(req["text"] ?? "");
      if (!view.refs.some((r) => r.name === name)) return { ok: false, summary: "I cannot find that on the page as it is now" };
      pressed.push(name);
      return { ok: true };
    },
    save: async (name) => {
      const steps = pressed;
      pressed = [];
      if (steps.length === 0) throw new Error("nothing new was recorded");
      return name;
    },
  };
  const list = new FeatureList(APP);
  list.add(view);
  const out = await sweepFeatures(list, { limitMs: 60_000, now: () => 0, visit: featureVisitor(list, surface) });
  assert.deepEqual(out.saved, ["Use Reset view", "Use Clear filter"]);
  for (const forbidden of ["Reset account", "Delete file", "Send message"]) {
    assert.ok(!acts.some((a) => String(a["text"] ?? "") === forbidden), `${forbidden} must never be pressed`);
  }
});
