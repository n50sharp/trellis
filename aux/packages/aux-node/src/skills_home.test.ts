// B1 (card t_824855c4): default toolsets, old-profile upgrade, shared skills folder, starter skills.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SkillStore, loadSkills } from "@trellis/skills";
import { DEFAULT_AGENT_TOOLSETS, matchOwner, installStarterSkills, isOldToolsets, starterSkillsSource, upgradeOldToolsets } from "./skills_home.ts";
import { createDefaultRegistry } from "../../tools/src/index.ts";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "trellis-b1-"));

test("default toolsets: every named toolset exists and covers skills, notes, todo, clarify, files, web, terminal", () => {
  const reg = createDefaultRegistry();
  const names = new Set(reg.list().map((t) => t.toolset));
  for (const t of ["skills", "notes", "memory", "history", "pane"]) assert.ok(DEFAULT_AGENT_TOOLSETS.includes(t), t);
  for (const t of ["planning", "interaction", "files", "web", "terminal"]) assert.ok(names.has(t) && DEFAULT_AGENT_TOOLSETS.includes(t), t);
  assert.equal(new Set(DEFAULT_AGENT_TOOLSETS).size, DEFAULT_AGENT_TOOLSETS.length);
});

test("isOldToolsets: exactly the old list, with optional escalation/mission/change", () => {
  assert.ok(isOldToolsets(["memory", "history", "pane"]));
  assert.ok(isOldToolsets(["pane", "memory", "history", "mission", "change"]));
  assert.ok(!isOldToolsets(["memory", "history"]));
  assert.ok(!isOldToolsets(["memory", "history", "pane", "files"]));
  assert.ok(!isOldToolsets([...DEFAULT_AGENT_TOOLSETS]));
});

test("old profiles are upgraded once and audited; customised ones are left alone", async () => {
  const cfg = tmp();
  try {
    const dir = path.join(cfg, "agents");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "overlord.toml"), `model = "m"\ntoolsets = ["memory", "history", "pane", "mission"]\n`);
    fs.writeFileSync(path.join(dir, "worker.toml"), `toolsets = ["memory", "history", "pane"]\n`);
    fs.writeFileSync(path.join(dir, "custom.toml"), `toolsets = ["memory", "files"]\n`);
    const audited: string[][] = [];
    const out = await upgradeOldToolsets(cfg, (c) => { audited.push(c.map((x) => x.agent)); });
    assert.deepEqual(out.map((c) => c.agent), ["overlord", "worker"]);
    assert.deepEqual(audited, [["overlord", "worker"]]);
    const ov = fs.readFileSync(path.join(dir, "overlord.toml"), "utf8");
    assert.match(ov, /model = "m"/);
    for (const t of [...DEFAULT_AGENT_TOOLSETS, "mission"]) assert.ok(ov.includes(`"${t}"`), t);
    assert.equal(fs.readFileSync(path.join(dir, "custom.toml"), "utf8"), `toolsets = ["memory", "files"]\n`);
    assert.deepEqual(await upgradeOldToolsets(cfg, () => assert.fail("no second audit")), []);
  } finally {
    fs.rmSync(cfg, { recursive: true, force: true });
  }
});

test("a failing audit leaves the profiles untouched", async () => {
  const cfg = tmp();
  try {
    fs.mkdirSync(path.join(cfg, "agents"));
    const f = path.join(cfg, "agents", "worker.toml");
    fs.writeFileSync(f, `toolsets = ["memory", "history", "pane"]\n`);
    await assert.rejects(upgradeOldToolsets(cfg, () => { throw new Error("ledger down"); }), /ledger down/);
    assert.equal(fs.readFileSync(f, "utf8"), `toolsets = ["memory", "history", "pane"]\n`);
  } finally {
    fs.rmSync(cfg, { recursive: true, force: true });
  }
});

test("starter skills: shipped, valid, copied once, never overwritten, deleted ones stay deleted", async () => {
  const src = starterSkillsSource();
  assert.ok(src, "skills/starter found");
  const shipped = (await loadSkills(src!)).skills;
  assert.ok(shipped.length >= 10 && shipped.length <= 15, String(shipped.length));
  assert.equal((await loadSkills(src!)).invalid.length, 0);

  const shared = path.join(tmp(), "skills");
  try {
    const first = installStarterSkills(shared);
    assert.equal(first.length, shipped.length);
    const name = first[0]!;
    const f = path.join(shared, name, "SKILL.md");
    fs.writeFileSync(f, fs.readFileSync(f, "utf8") + "\nowner edit\n");
    fs.rmSync(path.join(shared, first[1]!), { recursive: true });
    assert.deepEqual(installStarterSkills(shared), []);
    assert.match(fs.readFileSync(f, "utf8"), /owner edit/);
    assert.ok(!fs.existsSync(path.join(shared, first[1]!)));
  } finally {
    fs.rmSync(path.dirname(shared), { recursive: true, force: true });
  }
});

test("an existing skill of the same name is not overwritten by the starter copy", () => {
  const shared = path.join(tmp(), "skills");
  try {
    fs.mkdirSync(path.join(shared, "plan-a-mission"), { recursive: true });
    fs.writeFileSync(path.join(shared, "plan-a-mission", "SKILL.md"), "mine");
    const copied = installStarterSkills(shared);
    assert.ok(!copied.includes("plan-a-mission"));
    assert.equal(fs.readFileSync(path.join(shared, "plan-a-mission", "SKILL.md"), "utf8"), "mine");
  } finally {
    fs.rmSync(path.dirname(shared), { recursive: true, force: true });
  }
});

test("agents on one node share the folder: one creates, another lists it first", async () => {
  const root = tmp();
  try {
    const shared = path.join(root, "state", "skills");
    installStarterSkills(shared);
    const mk = (agent: string) => new SkillStore({ home: path.join(root, agent), sharedDir: shared, append: async () => [] });
    const a = mk("a");
    await a.manage({ action: "create", name: "from-agent-a", content: `---\nname: from-agent-a\ndescription: made by a\n---\nsteps\n` });
    const names = (await mk("b").list()).map((s) => s.name);
    assert.ok(names.includes("from-agent-a") && names.includes("plan-a-mission"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Review fix: agents do not inherit env nor see <state>/skills; the shared folder is mirrored into each agent home.
test("syncSharedSkills mirrors shared skills into agent homes; the store finds the mirror without env", async () => {
  const { syncSharedSkills } = await import("./skills_home.ts");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-b1-mirror-"));
  const prev = process.env.TRELLIS_SHARED_SKILLS_DIR;
  delete process.env.TRELLIS_SHARED_SKILLS_DIR;
  try {
    const shared = path.join(root, "state", "skills");
    const homes = path.join(root, "agents");
    const mk = (d: string, n: string) => {
      fs.mkdirSync(path.join(d, n), { recursive: true });
      fs.writeFileSync(path.join(d, n, "SKILL.md"), `---\nname: ${n}\ndescription: d ${n}\n---\nbody\n`);
    };
    mk(shared, "from-node");
    mk(path.join(homes, "a", "shared-skills"), "from-agent-a");
    fs.mkdirSync(path.join(homes, "b"), { recursive: true });
    syncSharedSkills(shared, homes);
    assert.ok(fs.existsSync(path.join(shared, "from-agent-a", "SKILL.md")));
    assert.ok(fs.existsSync(path.join(homes, "b", "shared-skills", "from-node", "SKILL.md")));
    assert.ok(fs.existsSync(path.join(homes, "b", "shared-skills", "from-agent-a", "SKILL.md")));
    const store = new SkillStore({ home: path.join(homes, "b"), append: async () => [] });
    assert.equal(store.sharedDir, path.join(homes, "b", "shared-skills"));
    const names = (await store.list()).map((k) => k.name);
    assert.ok(names.includes("from-node") && names.includes("from-agent-a"));
  } finally {
    if (prev !== undefined) process.env.TRELLIS_SHARED_SKILLS_DIR = prev;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("matchOwner gives the agent home's owner to every file and folder of the mirror when running as root", () => {
  const home = tmp();
  const mirror = path.join(home, "shared-skills");
  fs.mkdirSync(path.join(mirror, "plan-a-mission", "references"), { recursive: true });
  fs.writeFileSync(path.join(mirror, "plan-a-mission", "SKILL.md"), "---\nname: plan-a-mission\n---\n");
  fs.writeFileSync(path.join(mirror, "plan-a-mission", "references", "a.md"), "x");
  const chowned: Array<[string, number, number]> = [];
  matchOwner(mirror, home, {
    isRoot: () => true,
    stat: () => ({ uid: 1234, gid: 5678 }),
    chown: (p, uid, gid) => chowned.push([path.relative(home, p), uid, gid]),
    readdir: (p) => fs.readdirSync(p, { withFileTypes: true }),
  });
  const paths = chowned.map((c) => c[0]).sort();
  assert.deepEqual(paths, ["shared-skills", "shared-skills/plan-a-mission", "shared-skills/plan-a-mission/SKILL.md", "shared-skills/plan-a-mission/references", "shared-skills/plan-a-mission/references/a.md"].map((x) => x.split("/").join(path.sep)).sort());
  assert.ok(chowned.every((c) => c[1] === 1234 && c[2] === 5678));
});

test("matchOwner does nothing when not root (tests, Windows, a user install)", () => {
  const home = tmp();
  let called = 0;
  matchOwner(home, home, { isRoot: () => false, stat: () => ({ uid: 1, gid: 1 }), chown: () => { called++; }, readdir: () => [] });
  assert.equal(called, 0);
});

test("B2: a skill the curator archived in an agent mirror is not copied back from the shared folder", async () => {
  const { syncSharedSkills } = await import("./skills_home.ts");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-b2-archived-"));
  try {
    const shared = path.join(root, "state", "skills");
    const homes = path.join(root, "agents");
    const mk = (d: string, n: string) => {
      fs.mkdirSync(path.join(d, n), { recursive: true });
      fs.writeFileSync(path.join(d, n, "SKILL.md"), `---\nname: ${n}\ndescription: d ${n}\n---\nbody\n`);
    };
    mk(shared, "dup-skill");
    mk(shared, "other");
    fs.mkdirSync(path.join(homes, "a", "shared-skills", ".archive", "dup-skill-20261127-100000"), { recursive: true });
    syncSharedSkills(shared, homes);
    assert.ok(!fs.existsSync(path.join(homes, "a", "shared-skills", "dup-skill")), "stays archived");
    assert.ok(fs.existsSync(path.join(homes, "a", "shared-skills", "other", "SKILL.md")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
