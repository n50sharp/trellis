// v1.1.0 C5 (docs/78-v110-design.md 1 M5 "Life cycle data"): the usage sidecar grows to the Hermes record shape
// (tools/skill_usage.py), the write origin (tools/skill_provenance.py) stamps created_by at create, and the migration
// infers created_by for old skills.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { SkillStore } from "./skills.ts";
import { createSkillAdopter } from "./adopt.ts";
import { CREATED_BY, isCandidate, keepCandidate, readUsage, recordCreated, recordPatch, recordUse, setState, SKILL_STATES, usageFile, usageSettled } from "./usage.ts";
import { creatorsFromLedger, currentWriteOrigin, inferCreatedBy, withWriteOrigin } from "./provenance.ts";
import { installStarterSkills } from "../../aux-node/src/skills_home.ts";
import { fakeLedger, rmrf, tempHome } from "./testutil.ts";

const md = (name: string, extra = "") => `---\nname: ${name}\ndescription: about ${name}\n${extra}version: 1.0.0\n---\nbody of ${name}\n`;

test("an old {count, last_used} record reads as the Hermes record shape", async () => {
  const dir = tempHome();
  try {
    const file = usageFile(path.join(dir, "skills"));
    fs.writeFileSync(file, JSON.stringify({ old: { count: 3, last_used: "2026-11-01T00:00:00.000Z", patches: 1, last_patched: "2026-11-02T00:00:00.000Z" } }));
    const u = (await readUsage(file))["old"]!;
    assert.equal(u.use_count, 3);
    assert.equal(u.count, 3, "the old name stays for old readers");
    assert.equal(u.last_used_at, "2026-11-01T00:00:00.000Z");
    assert.equal(u.patch_count, 1);
    assert.equal(u.last_patched_at, "2026-11-02T00:00:00.000Z");
    assert.equal(u.state, "active");
    assert.equal(u.created_by, undefined, "an old record has no created_by until the migration fills it");
  } finally {
    rmrf(dir);
  }
});

test("recordCreated, recordUse, recordPatch and setState write the Hermes fields (and the old names)", async () => {
  const dir = tempHome();
  try {
    const file = usageFile(path.join(dir, "skills"));
    const t0 = new Date("2026-11-01T00:00:00Z");
    await recordCreated(file, "s", "review", t0);
    let u = (await readUsage(file))["s"]!;
    assert.equal(u.created_by, "review");
    assert.equal(u.created_at, t0.toISOString());
    assert.equal(u.use_count, 0);
    assert.equal(u.last_used_at, null, "never used yet");
    assert.equal(u.state, "active");
    await setState(file, "s", "stale", new Date("2026-12-05T00:00:00Z"));
    const t1 = new Date("2026-12-06T00:00:00Z");
    await recordUse(file, "s", t1);
    await recordPatch(file, "s", t1);
    u = (await readUsage(file))["s"]!;
    assert.equal(u.use_count, 1);
    assert.equal(u.count, 1);
    assert.equal(u.last_used_at, t1.toISOString());
    assert.equal(u.last_used, t1.toISOString());
    assert.equal(u.patch_count, 1);
    assert.equal(u.state, "active", "a use brings a stale skill back to active");
    assert.equal(u.state_at, t1.toISOString());
    assert.equal(u.created_by, "review", "a use or a patch keeps who made it");
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, Record<string, unknown>>;
    for (const k of ["use_count", "view_count", "patch_count", "last_used_at", "created_at", "created_by", "state", "state_at", "pinned"]) assert.ok(k in raw["s"]!, `${k} on disk`);
  } finally {
    rmrf(dir);
  }
});

test("SkillStore.manage create stamps created_by from the write origin (agent by default)", async () => {
  const home = tempHome();
  const shared = tempHome("trellis-shared-");
  try {
    const now = new Date("2026-11-27T10:00:00Z");
    const store = new SkillStore({ home, sharedDir: shared, now: () => now, append: async () => [] });
    assert.equal(currentWriteOrigin(), "agent");
    await store.manage({ action: "create", name: "by-turn", content: md("by-turn") });
    await withWriteOrigin("review", () => store.manage({ action: "create", name: "by-review", content: md("by-review") }));
    await withWriteOrigin("learn", async () => {
      assert.equal(currentWriteOrigin(), "learn");
      await store.manage({ action: "create", name: "by-learn", content: md("by-learn") });
    });
    await usageSettled();
    const u = await readUsage(usageFile(shared));
    assert.equal(u["by-turn"]!.created_by, "agent");
    assert.equal(u["by-review"]!.created_by, "review");
    assert.equal(u["by-learn"]!.created_by, "learn");
    assert.equal(u["by-turn"]!.created_at, now.toISOString(), "the store's clock");
    // a patch does not change who made it
    await withWriteOrigin("review", () => store.manage({ action: "patch", name: "by-turn", old_string: "body of by-turn", new_string: "new body" }));
    await usageSettled();
    assert.equal((await readUsage(usageFile(shared)))["by-turn"]!.created_by, "agent");
  } finally {
    rmrf(home);
    rmrf(shared);
  }
});

test("a create with no origin whose frontmatter says learned or explore_method is stamped learn (wire_learn learnStorePort)", async () => {
  const home = tempHome();
  const shared = tempHome("trellis-shared-");
  try {
    const store = new SkillStore({ home, sharedDir: shared, append: async () => [] });
    // the way aux-node/src/wire_learn.ts learnStorePort.create writes: no withWriteOrigin around it
    await store.manage({ action: "create", name: "watched", content: md("watched", "learned: true\n") });
    await store.manage({ action: "create", name: "explored", content: md("explored", "explore_method: true\n") });
    await store.manage({ action: "create", name: "plain", content: md("plain", "learned: false\n") });
    // an explicit origin still wins over the frontmatter
    await withWriteOrigin("review", () => store.manage({ action: "create", name: "reviewed", content: md("reviewed", "learned: true\n") }));
    await usageSettled();
    const u = await readUsage(usageFile(shared));
    assert.equal(u["watched"]!.created_by, "learn");
    assert.equal(u["explored"]!.created_by, "learn");
    assert.equal(u["plain"]!.created_by, "agent");
    assert.equal(u["reviewed"]!.created_by, "review");
  } finally {
    rmrf(home);
    rmrf(shared);
  }
});

test("adopt stamps created_by fleet on a new skill", async () => {
  const home = tempHome();
  try {
    const skillsDir = path.join(home, "skills");
    await fsp.mkdir(skillsDir, { recursive: true });
    const adopter = createSkillAdopter({ skills: skillsDir, runGate: async () => ({ ok: true }), append: fakeLedger().append });
    const res = await adopter({ item_id: "i1", version: 1, kind: "skill", skill: { name: "from-fleet", files: [{ path: "SKILL.md", content: md("from-fleet") }] } });
    assert.deepEqual(res.adopted, ["from-fleet"]);
    assert.equal((await readUsage(usageFile(skillsDir)))["from-fleet"]!.created_by, "fleet");
  } finally {
    rmrf(home);
  }
});

test("installStarterSkills stamps created_by starter", async () => {
  const src = tempHome("trellis-starter-");
  const state = tempHome("trellis-state-");
  try {
    fs.mkdirSync(path.join(src, "hello"), { recursive: true });
    fs.writeFileSync(path.join(src, "hello", "SKILL.md"), md("hello"));
    const shared = path.join(state, "skills");
    assert.deepEqual(installStarterSkills(shared, src), ["hello"]);
    const u = await readUsage(usageFile(shared));
    assert.equal(u["hello"]!.created_by, "starter");
    assert.equal(u["hello"]!.use_count, 0);
  } finally {
    rmrf(src);
    rmrf(state);
  }
});

test("the migration infers created_by: starter, learned, fleet, review, agent, else unknown", () => {
  const ledger = creatorsFromLedger([
    { kind: "skill_write", actor: "fleet:adopt", payload: { skill: "fleet-one", op: "create" } },
    { kind: "skill_write", lane: "curation", payload: { skill: "review-one", op: "create" } },
    { kind: "skill_write", payload: { skill: "agent-one", op: "create" } },
    { kind: "skill_write", lane: "curation", payload: { skill: "agent-one", op: "patch" } }, // a later patch does not change the maker
    { kind: "memory_write", lane: "curation", payload: { skill: "nothing" } },
  ]);
  const hints = { starter: new Set(["starter-one"]), ...ledger };
  const sk = (name: string, fm: Record<string, unknown> = {}) => ({ name, frontmatter: fm });
  assert.equal(inferCreatedBy(sk("starter-one"), hints), "starter");
  assert.equal(inferCreatedBy(sk("learned-one", { learned: true }), hints), "learn");
  assert.equal(inferCreatedBy(sk("explore-app", { explore_method: true }), hints), "learn");
  assert.equal(inferCreatedBy(sk("fleet-one"), hints), "fleet");
  assert.equal(inferCreatedBy(sk("review-one"), hints), "review");
  assert.equal(inferCreatedBy(sk("agent-one"), hints), "agent");
  assert.equal(inferCreatedBy(sk("who-knows"), hints), "unknown");
  assert.equal(inferCreatedBy(sk("who-knows"), {}), "unknown");
});

// v1.1.2 M11 (research/v1.1-memory-skills/06-v1.1.2-design.md decision 3): a skill the background workflow job drafts from two
// ok runs is created_by workflow and starts as a candidate (kept or retired later by its uses, m11b); the curator never
// archives it (only agent / review skills are archived) and leaves the candidate state alone.
test("M11: created_by workflow starts a candidate; the record reads back as written", async () => {
  const home = tempHome();
  const shared = tempHome("trellis-shared-");
  try {
    const now = new Date("2026-12-11T03:40:00Z");
    assert.ok(CREATED_BY.includes("workflow"));
    assert.ok(SKILL_STATES.includes("candidate"));
    const store = new SkillStore({ home, sharedDir: shared, now: () => now, append: async () => [] });
    await withWriteOrigin("workflow", () => store.manage({ action: "create", name: "march-report", content: md("march-report") }));
    await store.manage({ action: "create", name: "by-turn-2", content: md("by-turn-2") });
    await usageSettled();
    const u = await readUsage(usageFile(shared));
    assert.equal(u["march-report"]!.created_by, "workflow");
    assert.equal(u["march-report"]!.state, "candidate");
    assert.equal(u["march-report"]!.created_at, now.toISOString());
    assert.equal(u["by-turn-2"]!.state, "active", "any other origin starts active as before");
    // a use does not make a candidate active (keeping it is m11b's rule, after 2 ok uses)
    await recordUse(usageFile(shared), "march-report", now);
    assert.equal((await readUsage(usageFile(shared)))["march-report"]!.state, "candidate");
  } finally {
    rmrf(home);
    rmrf(shared);
  }
});

test("M11b: isCandidate and keepCandidate promote only candidate records to active", async () => {
  const dir = tempHome();
  try {
    const file = usageFile(path.join(dir, "skills"));
    const t0 = new Date("2026-12-11T04:00:00Z");
    const t1 = new Date("2026-12-11T05:00:00Z");
    const t2 = new Date("2026-12-11T06:00:00Z");

    await recordCreated(file, "wf-cand", "workflow", t0);
    await recordCreated(file, "act-skill", "agent", t0);
    await recordCreated(file, "stale-skill", "agent", t0);
    await setState(file, "stale-skill", "stale", t0);
    await recordCreated(file, "arch-skill", "agent", t0);
    await setState(file, "arch-skill", "archived", t0);

    let u = await readUsage(file);
    assert.equal(isCandidate(u["wf-cand"]), true);
    assert.equal(isCandidate(u["act-skill"]), false);
    assert.equal(isCandidate(u["stale-skill"]), false);
    assert.equal(isCandidate(u["arch-skill"]), false);
    assert.equal(isCandidate(u["missing"]), false);

    assert.equal(await keepCandidate(file, "wf-cand", t1), true);
    u = await readUsage(file);
    assert.equal(u["wf-cand"]!.state, "active");
    assert.equal(u["wf-cand"]!.created_by, "workflow");
    assert.equal(u["wf-cand"]!.state_at, t1.toISOString());
    assert.equal(isCandidate(u["wf-cand"]), false);

    // active, archived, or missing records return false and make no change
    assert.equal(await keepCandidate(file, "wf-cand", t2), false);
    assert.equal(await keepCandidate(file, "act-skill", t2), false);
    assert.equal(await keepCandidate(file, "arch-skill", t2), false);
    assert.equal(await keepCandidate(file, "missing", t2), false);

    const after = await readUsage(file);
    assert.equal(after["wf-cand"]!.state, "active");
    assert.equal(after["wf-cand"]!.state_at, t1.toISOString());
    assert.equal(after["act-skill"]!.state, "active");
    assert.equal(after["act-skill"]!.state_at, t0.toISOString());
    assert.equal(after["arch-skill"]!.state, "archived");
    assert.equal(after["arch-skill"]!.state_at, t0.toISOString());
    assert.equal(after["missing"], undefined);
  } finally {
    rmrf(dir);
  }
});
