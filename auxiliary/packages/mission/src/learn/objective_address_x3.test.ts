import assert from "node:assert/strict";
import { test } from "node:test";
import { FeatureList, type ExploreView } from "./explore.ts";
import {
  ExplorePlan,
  continuedFrom,
  exploreSkillId,
  journalKey,
  loadExplore,
  saveRun,
  type ExploreSkillPort,
} from "./explore_skill.ts";
import { exploreObjectives, type ObjectiveSurface } from "./objective.ts";
import type { SeedItem, SeedList } from "./seed.ts";

const ORIGIN = "http://app.test";
const APP = { name: "Address App", origin: ORIGIN };
const T0 = Date.parse("2026-12-11T04:00:00Z");

class MemSkills implements ExploreSkillPort {
  files = new Map<string, string>();
  async read(id: string, file = "SKILL.md"): Promise<string | undefined> {
    return this.files.get(`${id}/${file}`);
  }
  async create(id: string, text: string): Promise<void> {
    if (this.files.has(`${id}/SKILL.md`)) throw new Error("exists");
    this.files.set(`${id}/SKILL.md`, text);
  }
  async patch(id: string, oldText: string, newText: string): Promise<void> {
    const cur = this.files.get(`${id}/SKILL.md`)!;
    assert.equal(cur.split(oldText).length - 1, 1, "the patch text must be in the skill exactly once");
    this.files.set(
      `${id}/SKILL.md`,
      cur.replace(oldText, () => newText).replace(/^version: (\d+)\.(\d+)\.(\d+)/m, (_m, a, b, c) => `version: ${a}.${b}.${Number(c) + 1}`),
    );
  }
  async writeFile(id: string, rel: string, content: string): Promise<void> {
    this.files.set(`${id}/${rel}`, content);
  }
}

const addrSeed = (key: string): SeedItem => ({
  name: `The "${key}" setting in the address`,
  kind: "read",
  evidence: [{ source: "address", text: `${key} (direct)` }],
});

function makeSurface(o: { panelButton?: boolean } = {}) {
  let panelOpen = false;
  let clock = T0;
  const presses: string[] = [];
  const saved: string[] = [];
  const view = (): ExploreView => ({
    url: panelOpen ? `${ORIGIN}/?panel=open` : ORIGIN,
    title: APP.name,
    viewport: { w: 1280, h: 720 },
    refs: o.panelButton ? [{ ref: "e1", role: "button", name: "Show panel" }] : [],
  });
  const surface: ObjectiveSurface = {
    look: async () => view(),
    act: async (req) => {
      clock += 100;
      if (req["kind"] === "navigate") {
        panelOpen = false;
        return { ok: true };
      }
      const text = String(req["text"] ?? "");
      if (o.panelButton && text === "Show panel") {
        presses.push(text);
        panelOpen = true;
        return { ok: true };
      }
      return { ok: false, summary: "not found" };
    },
    save: async (name) => {
      saved.push(name);
      return name;
    },
    drop: async () => undefined,
  };
  return { surface, presses, saved, now: () => clock };
}

test("Test 1: address-key seed item with no control is left_alone, not failed, not in skipped, skipped on same build, reopened on newer build", async () => {
  const skills = new MemSkills();
  const bi = addrSeed("bi");
  const seed: SeedList = { app: APP.name, origin: ORIGIN, taken_at: new Date(T0).toISOString(), notes: [], looked: { scripts: 0, tool_lists: 0 }, items: [bi] };

  // Run 1 on build-1
  const app1 = makeSurface();
  const iso1 = new Date(T0).toISOString();
  const loaded1 = await loadExplore(skills, APP, iso1);
  const plan1 = new ExplorePlan(loaded1.journal, loaded1.method, { build: "build-1", now: T0 });
  const features1 = new FeatureList(ORIGIN);
  features1.add(await app1.surface.look());
  const res1 = await exploreObjectives({ seed, features: features1, surface: app1.surface, limitMs: 60_000, now: app1.now, readyGapMs: 0, plan: plan1 });
  const saved1 = await saveRun(skills, APP, loaded1, { trail: res1.trail, build: "build-1", nowIso: iso1 });

  assert.equal(res1.trail.length, 1);
  assert.equal(res1.trail[0]!.outcome, "left_alone");
  assert.equal(res1.trail[0]!.why, "not a control: a page address setting");
  assert.equal(res1.trail[0]!.presses, 0);
  assert.equal(res1.trail[0]!.way, "address");

  assert.equal(res1.coverage.length, 1);
  assert.notEqual(res1.coverage[0]!.status, "failed");
  assert.equal(res1.coverage[0]!.status, "not_reached");
  assert.match(res1.coverage[0]!.why ?? "", /not a control/);
  assert.equal(res1.coverage[0]!.presses ?? 0, 0);

  assert.ok(!res1.skipped.some((s) => /\bbi\b/i.test(s.name)), "skipped must not include the address key item");
  assert.doesNotMatch(res1.message, /I skipped[^.]*\bbi\b/i);

  const key = journalKey("ability", bi.name);
  assert.equal(saved1.journal.items[key]!.last, "left_alone");
  assert.equal(saved1.journal.items[key]!.ways.length, 1);
  assert.equal(continuedFrom(plan1, res1.trail, saved1).left, 0);

  // Verify journal persisted in skills
  assert.ok(skills.files.has(`${exploreSkillId(APP)}/references/journal.json`));

  // Run 2 on same build-1
  const t2 = T0 + 3600_000;
  const iso2 = new Date(t2).toISOString();
  const loaded2 = await loadExplore(skills, APP, iso2);
  const plan2 = new ExplorePlan(loaded2.journal, loaded2.method, { build: "build-1", now: t2 });
  const app2 = makeSurface();
  const features2 = new FeatureList(ORIGIN);
  features2.add(await app2.surface.look());
  const res2 = await exploreObjectives({ seed, features: features2, surface: app2.surface, limitMs: 60_000, now: app2.now, readyGapMs: 0, plan: plan2 });

  assert.equal(res2.trail[0]!.skipped, "left_alone");
  assert.equal(res2.trail[0]!.presses, 0);
  assert.equal(res2.tried, 0);
  assert.ok(!res2.skipped.some((s) => /\bbi\b/i.test(s.name)));

  // Run 3 on newer build-2
  const t3 = T0 + 7200_000;
  const iso3 = new Date(t3).toISOString();
  const loaded3 = await loadExplore(skills, APP, iso3);
  const plan3 = new ExplorePlan(loaded3.journal, loaded3.method, { build: "build-2", now: t3 });
  const app3 = makeSurface();
  const features3 = new FeatureList(ORIGIN);
  features3.add(await app3.surface.look());
  const res3 = await exploreObjectives({ seed, features: features3, surface: app3.surface, limitMs: 60_000, now: app3.now, readyGapMs: 0, plan: plan3 });
  const saved3 = await saveRun(skills, APP, loaded3, { trail: res3.trail, build: "build-2", nowIso: iso3 });

  assert.equal(res3.trail[0]!.skipped, undefined);
  assert.equal(res3.trail[0]!.outcome, "left_alone");
  assert.equal(res3.trail[0]!.why, "not a control: a page address setting");
  assert.equal(res3.trail[0]!.presses, 0);
  assert.equal(saved3.journal.items[key]!.last, "left_alone");
  assert.equal(saved3.journal.items[key]!.ways.length, 2);
});

test("Test 2: address-key items with selection-dependent words (details, selected) still end as left_alone", async () => {
  const details = addrSeed("details");
  const selected = addrSeed("selected");
  const seed: SeedList = {
    app: APP.name,
    origin: ORIGIN,
    taken_at: new Date(T0).toISOString(),
    notes: [],
    looked: { scripts: 0, tool_lists: 0 },
    items: [details, selected],
  };

  const app = makeSurface();
  const features = new FeatureList(ORIGIN);
  features.add(await app.surface.look());
  const res = await exploreObjectives({ seed, features, surface: app.surface, limitMs: 60_000, now: app.now, readyGapMs: 0 });

  for (const item of [details, selected]) {
    const t = res.trail.find((x) => x.name === item.name);
    assert.ok(t, `missing trail for ${item.name}`);
    assert.equal(t.outcome, "left_alone");
    assert.equal(t.why, "not a control: a page address setting");
    assert.equal(t.presses, 0);
    assert.equal(t.way, "address");

    const c = res.coverage.find((x) => x.name === item.name);
    assert.ok(c, `missing coverage for ${item.name}`);
    assert.equal(c.status, "not_reached");
    assert.match(c.why ?? "", /not a control/);
    assert.equal(c.presses ?? 0, 0);
  }
  assert.equal(res.skipped.length, 0);
});

test("Test 3: address-key seed item with a matching on-screen control still matches, clicks it, and saves the skill", async () => {
  const panel = addrSeed("panel");
  const seed: SeedList = {
    app: APP.name,
    origin: ORIGIN,
    taken_at: new Date(T0).toISOString(),
    notes: [],
    looked: { scripts: 0, tool_lists: 0 },
    items: [panel],
  };

  const app = makeSurface({ panelButton: true });
  const features = new FeatureList(ORIGIN);
  features.add(await app.surface.look());
  const res = await exploreObjectives({ seed, features, surface: app.surface, limitMs: 60_000, now: app.now, readyGapMs: 0 });

  assert.deepEqual(app.presses, ["Show panel"]);
  assert.deepEqual(res.saved, ["Change the panel setting"]);
  const t = res.trail.find((x) => x.name === panel.name);
  assert.ok(t);
  assert.equal(t.outcome, "covered");
  assert.equal(t.presses, 1);
  assert.equal(t.skill, "Change the panel setting");

  const c = res.coverage.find((x) => x.name === panel.name);
  assert.ok(c);
  assert.equal(c.status, "covered");
  assert.equal(c.via, "screen");
  assert.equal(c.skillName, "Change the panel setting");
});
