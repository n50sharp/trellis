// C14 (docs/78-v110-design.md 5.4 points 3-4): a text skill keeps its before-bytes on every write, outside the skills folder
// (<state>/skill-versions/<skill>/<hash12>/), the last working one + the 4 newest; the owner's restore follows Hermes
// skill_ledger.py rollback_entry (check first, keep the current state first, then restore); nothing deletes a skill folder.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { skillHash } from "../../aux-sdk/src/fingerprint.ts";
import { SkillStore } from "./skills.ts";
import { fakeLedger, rmrf, tempHome } from "./testutil.ts";
import { KEEP_NEWEST, keepBefore, listVersions, readVersion, restoreTextVersion, type VersionKeep } from "./versions.ts";

const SKILL = (n: number, extra = ""): string => `---\nname: tidy-notes\ndescription: Tidy the notes folder\nversion: 1.0.${n}\n---\n\n# Tidy notes\n\nStep ${n}: sort the notes by date.${extra}\n`;

function setup(o: Partial<VersionKeep> = {}) {
  const home = tempHome("trellis-c14-");
  const state = path.join(home, "state");
  const ledger = fakeLedger();
  let t = Date.parse("2026-12-09T10:00:00Z");
  const now = () => new Date((t += 1000));
  const versions: VersionKeep = { dir: path.join(state, "skill-versions"), now, ...o };
  const store = new SkillStore({ home, append: ledger.append, now, versions, specForm: false });
  return { home, state, ledger, store, versions, skillDir: path.join(home, "skills", "tidy-notes") };
}

test("C14: a text skill keeps its before-bytes outside the skills folder on every write", async () => {
  const h = setup();
  try {
    await h.store.manage({ action: "create", name: "tidy-notes", content: SKILL(0) });
    assert.equal(fs.existsSync(h.versions.dir), false, "create has no before-bytes");
    const before = fs.readFileSync(path.join(h.skillDir, "SKILL.md"), "utf8");
    await h.store.manage({ action: "patch", name: "tidy-notes", old_string: "Step 0", new_string: "Step zero" });
    const kept = await listVersions(h.versions.dir, "tidy-notes");
    assert.equal(kept.length, 1);
    assert.equal(kept[0]!.hash, skillHash(before, "text"), "the folder is named by the skill_hash of the before-bytes");
    assert.equal(kept[0]!.op, "patch");
    const files = await readVersion(h.versions.dir, "tidy-notes", kept[0]!.hash);
    assert.equal(files?.get("SKILL.md")?.toString("utf8"), before, "the exact before-bytes");
    assert.ok(!kept[0]!.hash.includes(path.sep));
    assert.ok(!h.versions.dir.startsWith(path.join(h.home, "skills")), "outside the skills folder: sharing and the curator never see it");
    // a supporting file's before-bytes too
    await h.store.manage({ action: "write_file", name: "tidy-notes", file_path: "references/how.md", content: "first\n" });
    await h.store.manage({ action: "write_file", name: "tidy-notes", file_path: "references/how.md", content: "second\n" });
    const withRef = (await listVersions(h.versions.dir, "tidy-notes")).find((v) => v.files.includes("references/how.md"));
    assert.ok(withRef, "the file a write replaced is kept with SKILL.md");
    assert.equal((await readVersion(h.versions.dir, "tidy-notes", withRef!.hash))!.get("references/how.md")!.toString("utf8"), "first\n");
  } finally {
    rmrf(h.home);
  }
});

test("C14: kept per skill = the last working one + the 4 newest; only kept-version folders are pruned, never the skill", async () => {
  let working: string | undefined;
  const h = setup({ lastWorkingHash: () => working });
  try {
    await h.store.manage({ action: "create", name: "tidy-notes", content: SKILL(0) });
    working = skillHash(fs.readFileSync(path.join(h.skillDir, "SKILL.md"), "utf8"), "text");
    for (let i = 1; i <= 8; i++) {
      const cur = fs.readFileSync(path.join(h.skillDir, "SKILL.md"), "utf8");
      await h.store.manage({ action: "patch", name: "tidy-notes", old_string: /Step \d+/.exec(cur)![0], new_string: `Step ${i}` });
    }
    const kept = await listVersions(h.versions.dir, "tidy-notes");
    assert.equal(kept.length, KEEP_NEWEST + 1);
    assert.ok(kept.some((v) => v.hash === working), "the last working version stays");
    assert.ok(fs.existsSync(path.join(h.skillDir, "SKILL.md")), "the skill folder is never touched");
  } finally {
    rmrf(h.home);
  }
});

test("C14: keep only for a skill with a good run when asked; the store never fails a write because the keep failed", async () => {
  const h = setup({ keep: () => false });
  try {
    await h.store.manage({ action: "create", name: "tidy-notes", content: SKILL(0) });
    await h.store.manage({ action: "patch", name: "tidy-notes", old_string: "Step 0", new_string: "Step 1" });
    assert.deepEqual(await listVersions(h.versions.dir, "tidy-notes"), []);
    assert.equal(await keepBefore(h.versions, "tidy-notes", h.skillDir, [], { op: "patch", version: "1" }), null);
  } finally {
    rmrf(h.home);
  }
  const h2 = setup();
  try {
    await h2.store.manage({ action: "create", name: "tidy-notes", content: SKILL(0) });
    fs.mkdirSync(h2.state, { recursive: true });
    fs.writeFileSync(h2.versions.dir, "a file where the folder should be"); // the keep cannot write
    const r = await h2.store.manage({ action: "patch", name: "tidy-notes", old_string: "Step 0", new_string: "Step 1" });
    assert.equal(r.op, "patch");
    assert.match(fs.readFileSync(path.join(h2.skillDir, "SKILL.md"), "utf8"), /Step 1/);
  } finally {
    rmrf(h2.home);
  }
});

test("C14: the owner's text-skill rollback checks first, keeps the current state first, then restores (one skill_write rollback)", async () => {
  const h = setup();
  try {
    await h.store.manage({ action: "create", name: "tidy-notes", content: SKILL(0) });
    const v0 = fs.readFileSync(path.join(h.skillDir, "SKILL.md"), "utf8");
    await h.store.manage({ action: "patch", name: "tidy-notes", old_string: "Step 0: sort the notes by date.", new_string: "Step 0: sort the notes by size." });
    const broken = fs.readFileSync(path.join(h.skillDir, "SKILL.md"), "utf8");
    // nothing changes for a version that is not kept
    const miss = await restoreTextVersion(h.store, h.versions, "tidy-notes", "0123456789ab");
    assert.equal(miss.ok, false);
    assert.match(miss.text, /nothing was changed/);
    assert.equal(fs.readFileSync(path.join(h.skillDir, "SKILL.md"), "utf8"), broken);
    const n = h.ledger.events.length;
    const r = await restoreTextVersion(h.store, h.versions, "tidy-notes", skillHash(v0, "text"));
    assert.equal(r.ok, true, r.text);
    assert.equal(fs.readFileSync(path.join(h.skillDir, "SKILL.md"), "utf8"), v0);
    assert.equal(r.safety, skillHash(broken, "text"), "the state before the restore is kept: undo = restore it");
    assert.ok((await readVersion(h.versions.dir, "tidy-notes", r.safety!))?.get("SKILL.md")?.toString("utf8") === broken);
    const writes = h.ledger.events.slice(n).filter((e) => e.kind === "skill_write");
    assert.equal(writes.length, 1);
    assert.equal((writes[0]!.payload as { op: string }).op, "rollback");
    assert.ok(fs.existsSync(h.skillDir), "no path deletes a skill folder");
  } finally {
    rmrf(h.home);
  }
});
