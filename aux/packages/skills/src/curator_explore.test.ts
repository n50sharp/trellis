// D110a: an exploring method (explore-<app>, frontmatter explore_method: true) is a skill the agent keeps itself: the curator never merges two of
// them as duplicates (they start with the same words), never flags them stale, and the usage sidecar counts patches (Hermes skill_usage patch_count).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { SkillStore } from "./skills.ts";
import { runCurator } from "./curator.ts";
import { readUsage, recordPatch, recordUse, usageFile } from "./usage.ts";
import { rmrf, tempHome } from "./testutil.ts";

const md = (name: string, extra = "") => `---\nname: ${name}\ndescription: how to explore\nversion: 1.0.0\n${extra}---\nHow I explore an app. Read this first.\n`;
function put(root: string, name: string, text: string): void {
  fs.mkdirSync(path.join(root, name), { recursive: true });
  fs.writeFileSync(path.join(root, name, "SKILL.md"), text);
}

test("D110a: the curator keeps two explore-<app> skills with the same body and never marks them stale", async () => {
  const now = new Date("2027-03-01T10:00:00Z");
  const home = tempHome();
  const shared = tempHome("trellis-shared-");
  try {
    const store = new SkillStore({ home, sharedDir: shared, now: () => now, append: async () => [] });
    put(shared, "explore-one", md("explore-one", "explore_method: true\n"));
    put(shared, "explore-two", md("explore-two", "explore_method: true\n"));
    put(shared, "plain-a", md("plain-a"));
    put(shared, "plain-b", md("plain-b"));
    const r = await runCurator(store, { now: () => now });
    const names = (await store.list()).map((s) => s.name).sort();
    assert.ok(names.includes("explore-one") && names.includes("explore-two"), "both explore skills stay");
    assert.ok(r.actions.some((a) => a.kind === "merged" && /plain-/.test(a.skill)), "an ordinary duplicate is still merged");
    assert.ok(!r.actions.some((a) => /explore-/.test(a.skill)), "nothing was done to an explore skill");
  } finally {
    rmrf(home);
    rmrf(shared);
  }
});

test("D110a: the usage sidecar counts patches and keeps them when the skill is used again", async () => {
  const dir = tempHome();
  try {
    const file = usageFile(path.join(dir, "skills"));
    const t1 = new Date("2027-03-01T10:00:00Z");
    const t2 = new Date("2027-03-02T10:00:00Z");
    await recordUse(file, "explore-one", t1);
    await recordPatch(file, "explore-one", t1);
    await recordPatch(file, "explore-one", t2);
    await recordUse(file, "explore-one", t2);
    const u = (await readUsage(file))["explore-one"]!;
    assert.equal(u.count, 2);
    assert.equal(u.patches, 2);
    assert.equal(u.last_patched, t2.toISOString());
    assert.equal(u.agent_created, true);
  } finally {
    rmrf(dir);
  }
});
