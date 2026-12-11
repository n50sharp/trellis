import assert from "node:assert/strict";
import { test } from "node:test";
import { FeatureList, type ExploreView } from "./explore.ts";
import {
  ExplorePlan,
  JOURNAL_FILE,
  defaultMethod,
  emptyJournal,
  exploreSkillId,
  exploreSkillText,
  journalKey,
  loadExplore,
  parseJournal,
  saveRun,
  type Attempt,
  type ExploreSkillPort,
  type ItemTrail,
  type Journal,
  type JournalItem,
} from "./explore_skill.ts";
import { exploreObjectives, type ObjectiveSurface } from "./objective.ts";
import type { SeedItem, SeedList } from "./seed.ts";

const ORIGIN = "http://godseye.test";
const APP = { name: "God's Eye View", origin: ORIGIN };
const OLD_BUILD = "2672c820361d";
const CUR_BUILD = "a7bae94a7127";
const NEW_BUILD = "b999c0de1234";
const T_OLD = "2026-12-06T10:00:00Z";
const T_CUR = "2026-12-11T03:23:58Z";
const NOW_CUR = Date.parse("2026-12-11T04:00:00Z");

const KEYS_27 = [
  "v",
  "lat",
  "lon",
  "alt",
  "heading",
  "pitch",
  "roll",
  "bloom",
  "sharpen",
  "bi",
  "bv",
  "si",
  "hud",
  "hv",
  "dm",
  "dd",
  "da",
  "kf",
  "ko",
  "cr",
  "sc",
  "scf",
  "map",
  "l",
  "lo",
  "ui",
  "direct",
] as const;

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

const addrName = (key: string): string => `The "${key}" setting in the address`;
const addrSeed = (key: string): SeedItem => ({
  name: addrName(key),
  kind: "read",
  evidence: [{ source: "address", text: `${key} (direct)` }],
});

function dec11JournalFixture(): Journal {
  const items: Record<string, JournalItem> = {};
  for (const key of KEYS_27) {
    const name = addrName(key);
    items[journalKey("ability", name)] = {
      name,
      kind: "ability",
      last: "failed",
      why: "I found no control on the screen that reaches it",
      runs: 2,
      first_run: 2,
      last_run: 6,
      avail: ["address", "click"],
      gave_up: false,
      ways: [
        { way: "address", outcome: "failed", why: "pressing it changed nothing", at: T_OLD, run: 2, build: OLD_BUILD, presses: 0 },
        {
          way: "address",
          outcome: "failed",
          why: "I found no control on the screen that reaches it, and no way to ask the app for it directly",
          at: T_CUR,
          run: 6,
          build: CUR_BUILD,
          presses: 0,
        },
        {
          way: "click",
          outcome: "failed",
          why: "I found no control on the screen that reaches it",
          at: T_CUR,
          run: 6,
          build: CUR_BUILD,
          presses: 0,
        },
      ],
    };
  }
  const styleName = addrName("style");
  items[journalKey("ability", styleName)] = {
    name: styleName,
    kind: "ability",
    last: "failed",
    why: "I found no control on the screen that reaches it",
    runs: 1,
    first_run: 6,
    last_run: 6,
    avail: ["address", "click"],
    gave_up: false,
    ways: [
      {
        way: "address",
        outcome: "failed",
        why: "I found no control on the screen that reaches it, and no way to ask the app for it directly",
        at: T_CUR,
        run: 6,
        build: CUR_BUILD,
        presses: 0,
      },
      {
        way: "click",
        outcome: "failed",
        why: "I found no control on the screen that reaches it",
        at: T_CUR,
        run: 6,
        build: CUR_BUILD,
        presses: 0,
      },
    ],
  };
  return {
    v: 1,
    app: APP.name,
    runs: 6,
    updated_at: T_CUR,
    build: CUR_BUILD,
    items,
  };
}

function emptyScreenApp(startNow: number) {
  let clock = startNow;
  const actCalls: Record<string, unknown>[] = [];
  const view = (): ExploreView => ({
    url: ORIGIN,
    title: APP.name,
    viewport: { w: 1280, h: 720 },
    refs: [],
  });
  const surface: ObjectiveSurface = {
    look: async () => view(),
    act: async (req) => {
      clock += 100;
      actCalls.push(req);
      return { ok: true };
    },
    save: async (name) => name,
    drop: async () => undefined,
  };
  return { surface, actCalls, now: () => clock };
}

async function seedSkillsWithFixture(raw: Journal): Promise<MemSkills> {
  const skills = new MemSkills();
  const id = exploreSkillId(APP);
  await skills.create(id, exploreSkillText(APP, id, defaultMethod()));
  await skills.writeFile(id, JOURNAL_FILE, JSON.stringify(raw));
  return skills;
}

const ALL_28_SEED: SeedList = {
  app: APP.name,
  origin: ORIGIN,
  taken_at: T_CUR,
  notes: [],
  looked: { scripts: 0, tool_lists: 0 },
  items: [...KEYS_27.map(addrSeed), addrSeed("style")],
};

test("Test A: 11 Dec journal fixture loads unchanged and skips all 27 address keys + style on same build", async () => {
  const raw = dec11JournalFixture();
  const parsed = parseJournal(JSON.stringify(raw), APP.name, new Date(NOW_CUR).toISOString());
  assert.equal(Object.keys(parsed.items).length, 28);
  for (const key of KEYS_27) {
    assert.equal(parsed.items[journalKey("ability", addrName(key))]!.ways.length, 3);
  }
  assert.equal(parsed.items[journalKey("ability", addrName("style"))]!.ways.length, 2);

  const skills = await seedSkillsWithFixture(raw);
  const nowIso = new Date(NOW_CUR).toISOString();
  const loaded = await loadExplore(skills, APP, nowIso);
  const plan = new ExplorePlan(loaded.journal, loaded.method, { build: CUR_BUILD, now: NOW_CUR });
  const app = emptyScreenApp(NOW_CUR);
  const features = new FeatureList(ORIGIN);
  features.add(await app.surface.look());

  const res = await exploreObjectives({ seed: ALL_28_SEED, features, surface: app.surface, limitMs: 60_000, now: app.now, readyGapMs: 0, plan });
  const saved = await saveRun(skills, APP, loaded, { trail: res.trail, build: CUR_BUILD, nowIso });

  assert.equal(app.actCalls.length, 0);
  assert.equal(res.tried, 0);
  const trailByName = new Map<string, ItemTrail>(res.trail.map((t) => [t.name, t]));
  for (const key of [...KEYS_27, "style"]) {
    const name = addrName(key);
    const t = trailByName.get(name);
    assert.ok(t, `missing trail for ${name}`);
    assert.equal(t.skipped, "same_way", `expected ${name} to be skipped as same_way`);
    assert.equal(t.presses, 0);
  }
  for (const key of KEYS_27) {
    assert.equal(saved.journal.items[journalKey("ability", addrName(key))]!.ways.length, 3);
  }
  assert.equal(saved.journal.items[journalKey("ability", addrName("style"))]!.ways.length, 2);
});

test("Test B: newer build re-opens all 27 address keys + style once as left_alone, then skips them on second run", async () => {
  const raw = dec11JournalFixture();
  const skills = await seedSkillsWithFixture(raw);

  // Run 1 on newer build
  const t1 = NOW_CUR + 1000;
  const iso1 = new Date(t1).toISOString();
  const loaded1 = await loadExplore(skills, APP, iso1);
  const plan1 = new ExplorePlan(loaded1.journal, loaded1.method, { build: NEW_BUILD, now: t1 });
  const app1 = emptyScreenApp(t1);
  const features1 = new FeatureList(ORIGIN);
  features1.add(await app1.surface.look());

  const res1 = await exploreObjectives({ seed: ALL_28_SEED, features: features1, surface: app1.surface, limitMs: 60_000, now: app1.now, readyGapMs: 0, plan: plan1 });
  const saved1 = await saveRun(skills, APP, loaded1, { trail: res1.trail, build: NEW_BUILD, nowIso: iso1 });

  assert.equal(app1.actCalls.length, 0);
  assert.equal(res1.tried, 0);
  for (const key of [...KEYS_27, "style"]) {
    const name = addrName(key);
    const t = res1.trail.find((x) => x.name === name);
    assert.ok(t, `missing trail for ${name}`);
    assert.equal(t.skipped, undefined, `expected ${name} to be re-opened on newer build`);
    assert.equal(t.outcome, "left_alone");
    assert.match(t.why ?? "", /not a control/);
    assert.equal(t.presses, 0);

    const cov = res1.coverage.find((c) => c.name === name);
    assert.ok(cov, `missing coverage for ${name}`);
    assert.notEqual(cov.status, "failed");
    assert.match(cov.why ?? "", /not a control/);
    assert.equal(cov.presses ?? 0, 0);

    assert.equal(saved1.journal.items[journalKey("ability", name)]!.last, "left_alone");
  }

  // Run 2 on the SAME newer build: none of the 27 keys (nor style) are tried again
  const t2 = NOW_CUR + 2000;
  const iso2 = new Date(t2).toISOString();
  const loaded2 = await loadExplore(skills, APP, iso2);
  const plan2 = new ExplorePlan(loaded2.journal, loaded2.method, { build: NEW_BUILD, now: t2 });
  const app2 = emptyScreenApp(t2);
  const features2 = new FeatureList(ORIGIN);
  features2.add(await app2.surface.look());

  const res2 = await exploreObjectives({ seed: ALL_28_SEED, features: features2, surface: app2.surface, limitMs: 60_000, now: app2.now, readyGapMs: 0, plan: plan2 });
  const saved2 = await saveRun(skills, APP, loaded2, { trail: res2.trail, build: NEW_BUILD, nowIso: iso2 });

  assert.equal(app2.actCalls.length, 0);
  assert.equal(res2.tried, 0);
  for (const key of [...KEYS_27, "style"]) {
    const name = addrName(key);
    const t = res2.trail.find((x) => x.name === name);
    assert.ok(t, `missing run-2 trail for ${name}`);
    assert.equal(t.skipped, "left_alone");
    assert.equal(t.presses, 0);
    assert.equal(saved2.journal.items[journalKey("ability", name)]!.last, "left_alone");
  }
});

test("Test C: per-way stale unit tests on ExplorePlan.decide", () => {
  const name = addrName("bi");
  const key = journalKey("ability", name);
  const oldBuildAttempt: Attempt = { way: "address", outcome: "failed", why: "old", at: T_OLD, run: 2, build: OLD_BUILD, presses: 0 };
  const curAddressAttempt: Attempt = { way: "address", outcome: "failed", why: "cur", at: T_CUR, run: 6, build: CUR_BUILD, presses: 0 };
  const oldClickAttempt: Attempt = { way: "click", outcome: "failed", why: "old", at: T_OLD, run: 2, build: OLD_BUILD, presses: 0 };
  const sevenDaysOldClick: Attempt = { way: "click", outcome: "failed", why: "week", at: "2026-12-03T04:00:00Z", run: 1, build: CUR_BUILD, presses: 0 };
  const curClickAttempt: Attempt = { way: "click", outcome: "failed", why: "cur", at: T_CUR, run: 6, build: CUR_BUILD, presses: 0 };

  const makeJournal = (item: JournalItem): Journal => ({
    ...emptyJournal(APP.name, T_CUR),
    runs: 6,
    build: CUR_BUILD,
    items: { [key]: item },
  });

  // 1. failed branch: address has [old, cur], click has [old] -> only click is re-opened
  {
    const j = makeJournal({ name, kind: "ability", last: "failed", runs: 2, first_run: 2, last_run: 6, avail: ["address", "click"], ways: [oldBuildAttempt, curAddressAttempt, oldClickAttempt] });
    const d = new ExplorePlan(j, defaultMethod(), { build: CUR_BUILD, now: NOW_CUR }).decide({ name, kind: "ability", ways: ["address", "click"] });
    assert.equal(d.action, "try");
    assert.deepEqual(d.ways, ["click"]);
  }

  // 2. failed branch: address has [old, cur], click has [7-days-old] -> only click is re-opened
  {
    const j = makeJournal({ name, kind: "ability", last: "failed", runs: 2, first_run: 1, last_run: 6, avail: ["address", "click"], ways: [oldBuildAttempt, curAddressAttempt, sevenDaysOldClick] });
    const d = new ExplorePlan(j, defaultMethod(), { build: CUR_BUILD, now: NOW_CUR }).decide({ name, kind: "ability", ways: ["address", "click"] });
    assert.equal(d.action, "try");
    assert.deepEqual(d.ways, ["click"]);
  }

  // 3. failed branch: address has [old, cur], click has [cur] -> skip same_way
  {
    const j = makeJournal({ name, kind: "ability", last: "failed", runs: 2, first_run: 2, last_run: 6, avail: ["address", "click"], ways: [oldBuildAttempt, curAddressAttempt, curClickAttempt] });
    const d = new ExplorePlan(j, defaultMethod(), { build: CUR_BUILD, now: NOW_CUR }).decide({ name, kind: "ability", ways: ["address", "click"] });
    assert.equal(d.action, "skip");
    assert.equal(d.skip, "same_way");
  }

  // 4. left_alone branch: [old, cur] stays skip: "left_alone" on "cur", re-opens on "newer"
  {
    const j = makeJournal({
      name,
      kind: "ability",
      last: "left_alone",
      why: "not a control: a page address setting",
      runs: 2,
      first_run: 1,
      last_run: 2,
      avail: ["address", "click"],
      ways: [
        { way: "address", outcome: "left_alone", build: "old", at: T_OLD, run: 1 },
        { way: "address", outcome: "left_alone", build: "cur", at: T_CUR, run: 2 },
      ],
    });
    const same = new ExplorePlan(j, defaultMethod(), { build: "cur", now: NOW_CUR }).decide({ name, kind: "ability", ways: ["address", "click"] });
    assert.equal(same.action, "skip");
    assert.equal(same.skip, "left_alone");

    const newer = new ExplorePlan(j, defaultMethod(), { build: "newer", now: NOW_CUR }).decide({ name, kind: "ability", ways: ["address", "click"] });
    assert.equal(newer.action, "try");
  }

  // 5. left_alone branch: tool failed on "cur", address left_alone on "old" -> on "cur", only ["address", "click"] (NOT "tool") are re-opened
  {
    const j = makeJournal({
      name,
      kind: "ability",
      last: "left_alone",
      why: "not a control: a page address setting",
      runs: 2,
      first_run: 1,
      last_run: 2,
      avail: ["tool", "address", "click"],
      ways: [
        { way: "tool", outcome: "failed", why: "no tool", build: "cur", at: T_CUR, run: 2 },
        { way: "address", outcome: "left_alone", build: "old", at: T_OLD, run: 1 },
      ],
    });
    const d = new ExplorePlan(j, defaultMethod(), { build: "cur", now: NOW_CUR }).decide({ name, kind: "ability", ways: ["tool", "address", "click"] });
    assert.equal(d.action, "try");
    assert.deepEqual(d.ways, ["address", "click"]);
  }
});
