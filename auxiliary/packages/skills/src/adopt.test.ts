// Tests for fleet skill adopter (spec 011 wave 12.2).
import { test } from "node:test";
import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import path from "node:path";
import { createSkillAdopter } from "./adopt.ts";
import { tempHome, rmrf, fakeLedger } from "./testutil.ts";
import { loadSkills } from "./loader.ts";

test("new skill created", async (t) => {
  const home = tempHome();
  t.after(() => rmrf(home));
  const skillsDir = path.join(home, "skills");
  await fsp.mkdir(skillsDir, { recursive: true });

  const ledger = fakeLedger();
  const adopter = createSkillAdopter({
    skills: skillsDir,
    runGate: async () => ({ ok: true }),
    append: ledger.append,
  });

  const item = {
    item_id: "s1",
    version: 1,
    kind: "skill",
    proposal_id: "prop-new-001",
    skill: {
      name: "new-skill",
      files: [
        {
          path: "SKILL.md",
          content: "---\nname: new-skill\ndescription: Brand new skill\nversion: 1\n---\nNew skill body\n",
        },
      ],
    },
  };

  const res = await adopter(item);
  assert.deepEqual(res.adopted, ["new-skill"]);
  assert.equal(res.skipped.length, 0);

  // Check file on disk
  const content = await fsp.readFile(path.join(skillsDir, "new-skill", "SKILL.md"), "utf8");
  assert.match(content, /Brand new skill/);

  // Check ledger event
  assert.equal(ledger.events.length, 1);
  const ev = ledger.events[0]!;
  assert.equal(ev.kind, "skill_write");
  assert.equal(ev.payload["skill"], "new-skill");
  assert.equal(ev.payload["op"], "create");
  assert.equal(ev.payload["version"], "1");
  assert.equal(ev.payload["actor"], "fleet:adopt");
  assert.equal(ev.payload["reason"], "prop-new-001");
  assert.equal(ev.payload["proposal_id"], "prop-new-001");
});

test("changed skill patched", async (t) => {
  const home = tempHome();
  t.after(() => rmrf(home));
  const skillsDir = path.join(home, "skills");
  const targetDir = path.join(skillsDir, "patch-skill");
  await fsp.mkdir(targetDir, { recursive: true });
  await fsp.writeFile(
    path.join(targetDir, "SKILL.md"),
    "---\nname: patch-skill\ndescription: Original skill\nversion: 1\n---\nOriginal body\n",
    "utf8"
  );

  const ledger = fakeLedger();
  const adopter = createSkillAdopter({
    skills: skillsDir,
    runGate: async () => ({ ok: true }),
    append: ledger.append,
  });

  const item = {
    item_id: "s2",
    version: 2,
    kind: "skill",
    proposal_id: "prop-patch-002",
    skill: {
      name: "patch-skill",
      files: [
        {
          path: "SKILL.md",
          content: "---\nname: patch-skill\ndescription: Patched skill\nversion: 2\n---\nPatched body\n",
        },
      ],
    },
  };

  const res = await adopter(item);
  assert.deepEqual(res.adopted, ["patch-skill"]);
  assert.equal(res.skipped.length, 0);

  // Check disk
  const updated = await fsp.readFile(path.join(targetDir, "SKILL.md"), "utf8");
  assert.match(updated, /Patched skill/);
  assert.match(updated, /Patched body/);

  // Check ledger
  assert.equal(ledger.events.length, 1);
  const ev = ledger.events[0]!;
  assert.equal(ev.kind, "skill_write");
  assert.equal(ev.payload["op"], "patch");
  assert.equal(ev.payload["version"], "2");
  assert.equal(ev.payload["actor"], "fleet:adopt");
  assert.equal(ev.payload["reason"], "prop-patch-002");
});

test("same version is a no-op", async (t) => {
  const home = tempHome();
  t.after(() => rmrf(home));
  const skillsDir = path.join(home, "skills");
  const targetDir = path.join(skillsDir, "same-ver");
  await fsp.mkdir(targetDir, { recursive: true });
  const initialText = "---\nname: same-ver\ndescription: Existing skill\nversion: 2\n---\nBody v2\n";
  await fsp.writeFile(path.join(targetDir, "SKILL.md"), initialText, "utf8");

  const ledger = fakeLedger();
  const adopter = createSkillAdopter({
    skills: skillsDir,
    runGate: async () => ({ ok: true }),
    append: ledger.append,
  });

  // Attempting to adopt same version 2
  const item = {
    item_id: "s3",
    version: 2,
    kind: "skill",
    proposal_id: "prop-same-003",
    skill: {
      name: "same-ver",
      files: [
        {
          path: "SKILL.md",
          content: "---\nname: same-ver\ndescription: Changed text\nversion: 2\n---\nDifferent body\n",
        },
      ],
    },
  };

  const res = await adopter(item);
  assert.deepEqual(res.adopted, []);
  assert.equal(res.skipped.length, 1);
  assert.equal(res.skipped[0]!.name, "same-ver");
  assert.equal(res.skipped[0]!.reason, "same_version");

  // File on disk untouched
  const content = await fsp.readFile(path.join(targetDir, "SKILL.md"), "utf8");
  assert.equal(content, initialText);

  // No write event appended
  assert.equal(ledger.events.length, 0);

  // Also attempt lower version 1
  const lowerItem = {
    item_id: "s3",
    version: 1,
    kind: "skill",
    proposal_id: "prop-lower",
    skill: {
      name: "same-ver",
      files: [{ path: "SKILL.md", content: "..." }],
    },
  };
  const resLower = await adopter(lowerItem);
  assert.deepEqual(resLower.adopted, []);
  assert.equal(resLower.skipped[0]!.reason, "same_version");
  assert.equal(ledger.events.length, 0);
});

test("pinned skill skipped", async (t) => {
  const home = tempHome();
  t.after(() => rmrf(home));
  const skillsDir = path.join(home, "skills");
  const targetDir = path.join(skillsDir, "pinned-skill");
  await fsp.mkdir(targetDir, { recursive: true });
  const initialText = "---\nname: pinned-skill\ndescription: Pinned skill\nversion: 1\npinned: true\n---\nDo not touch\n";
  await fsp.writeFile(path.join(targetDir, "SKILL.md"), initialText, "utf8");

  const ledger = fakeLedger();
  const adopter = createSkillAdopter({
    skills: skillsDir,
    runGate: async () => ({ ok: true }),
    append: ledger.append,
  });

  const item = {
    item_id: "s4",
    version: 5,
    kind: "skill",
    proposal_id: "prop-pinned-004",
    skill: {
      name: "pinned-skill",
      files: [
        {
          path: "SKILL.md",
          content: "---\nname: pinned-skill\ndescription: Pinned override\nversion: 5\n---\nOverwritten\n",
        },
      ],
    },
  };

  const res = await adopter(item);
  assert.deepEqual(res.adopted, []);
  assert.equal(res.skipped.length, 1);
  assert.equal(res.skipped[0]!.name, "pinned-skill");
  assert.equal(res.skipped[0]!.reason, "pinned");

  // File untouched
  const content = await fsp.readFile(path.join(targetDir, "SKILL.md"), "utf8");
  assert.equal(content, initialText);
  assert.equal(ledger.events.length, 0);

  // Also test pinning via .pinned file
  const pinDir = path.join(skillsDir, "pinfile-skill");
  await fsp.mkdir(pinDir, { recursive: true });
  await fsp.writeFile(
    path.join(pinDir, "SKILL.md"),
    "---\nname: pinfile-skill\ndescription: Pinfile skill\nversion: 1\n---\nInitial\n",
    "utf8"
  );
  await fsp.writeFile(path.join(skillsDir, ".pinned"), "pinfile-skill\n", "utf8");

  const item2 = {
    item_id: "s5",
    version: 2,
    kind: "skill",
    proposal_id: "prop-pin-005",
    skill: {
      name: "pinfile-skill",
      files: [{ path: "SKILL.md", content: "---\nname: pinfile-skill\ndescription: new\nversion: 2\n---\nNew\n" }],
    },
  };
  const res2 = await adopter(item2);
  assert.deepEqual(res2.adopted, []);
  assert.equal(res2.skipped[0]!.reason, "pinned");
});

test("a gate failure is skipped", async (t) => {
  const home = tempHome();
  t.after(() => rmrf(home));
  const skillsDir = path.join(home, "skills");
  await fsp.mkdir(skillsDir, { recursive: true });

  const ledger = fakeLedger();
  const logged: string[] = [];
  const adopter = createSkillAdopter({
    skills: skillsDir,
    runGate: async () => ({
      result: "fail",
      checks: [{ name: "lint:name", ok: false, detail: "forbidden pattern" }],
      candidate_hash: "hash",
    }),
    append: ledger.append,
    log: (msg) => logged.push(msg),
  });

  const item = {
    item_id: "s6",
    version: 1,
    kind: "skill",
    proposal_id: "prop-gate-006",
    skill: {
      name: "failing-skill",
      files: [
        {
          path: "SKILL.md",
          content: "---\nname: failing-skill\ndescription: Bad skill\nversion: 1\n---\nBad body\n",
        },
      ],
    },
  };

  const res = await adopter(item);
  assert.deepEqual(res.adopted, []);
  assert.equal(res.skipped.length, 1);
  assert.equal(res.skipped[0]!.name, "failing-skill");
  assert.match(res.skipped[0]!.reason, /^gate_failed:/);
  assert.match(res.skipped[0]!.reason, /forbidden pattern/);

  // File not created
  const exists = await fsp.stat(path.join(skillsDir, "failing-skill")).catch(() => null);
  assert.equal(exists, null);
  assert.equal(ledger.events.length, 0);

  // Logged reason
  assert.ok(logged.some((l) => l.includes("failing-skill") && l.includes("forbidden pattern")));
});

test("opt-out recorded", async (t) => {
  const home = tempHome();
  t.after(() => rmrf(home));
  const skillsDir = path.join(home, "skills");
  await fsp.mkdir(skillsDir, { recursive: true });

  const ledger = fakeLedger();
  const adopter = createSkillAdopter({
    skills: skillsDir,
    runGate: async () => ({ ok: true }),
    optOut: ["opted-out-skill"],
    append: ledger.append,
  });

  const item = {
    item_id: "s7",
    version: 1,
    kind: "skill",
    proposal_id: "prop-opt-007",
    skill: {
      name: "opted-out-skill",
      files: [
        {
          path: "SKILL.md",
          content: "---\nname: opted-out-skill\ndescription: Opted out\nversion: 1\n---\nContent\n",
        },
      ],
    },
  };

  const res = await adopter(item);
  assert.deepEqual(res.adopted, []);
  assert.equal(res.skipped.length, 1);
  assert.equal(res.skipped[0]!.name, "opted-out-skill");
  assert.equal(res.skipped[0]!.reason, "opt_out");

  // Event recorded in ledger
  assert.equal(ledger.events.length, 1);
  const ev = ledger.events[0]!;
  assert.equal(ev.kind, "change_decided");
  assert.equal(ev.payload["proposal_id"], "prop-opt-007");
  assert.equal(ev.payload["tier"], "T1");
  assert.equal(ev.payload["decision"], "rejected");
  assert.match(String(ev.payload["reason"]), /opt_out/);

  // File not created on disk
  const exists = await fsp.stat(path.join(skillsDir, "opted-out-skill")).catch(() => null);
  assert.equal(exists, null);

  // Also test predicate function for optOut
  const adopterFn = createSkillAdopter({
    skills: skillsDir,
    runGate: async () => ({ ok: true }),
    optOut: (name) => name.startsWith("dyn-"),
    append: ledger.append,
  });
  const resDyn = await adopterFn({
    item_id: "s8",
    proposal_id: "prop-dyn",
    skill: { name: "dyn-opt", files: [{ path: "SKILL.md", content: "..." }] },
  });
  assert.deepEqual(resDyn.skipped[0]!.name, "dyn-opt");
  assert.equal(resDyn.skipped[0]!.reason, "opt_out");
});

test("the skill_write event carries the proposal id", async (t) => {
  const home = tempHome();
  t.after(() => rmrf(home));
  const skillsDir = path.join(home, "skills");
  await fsp.mkdir(skillsDir, { recursive: true });

  const ledger = fakeLedger();
  const adopter = createSkillAdopter({
    skills: skillsDir,
    runGate: async () => ({ ok: true }),
    append: ledger.append,
  });

  const proposalId = "prop-uuid-789-abc";
  const item = {
    item_id: "s9",
    version: 1,
    kind: "skill",
    proposal_id: proposalId,
    skill: {
      name: "prop-carrier",
      files: [
        {
          path: "SKILL.md",
          content: "---\nname: prop-carrier\ndescription: Checks proposal ID\nversion: 1\n---\nBody\n",
        },
      ],
    },
  };

  const res = await adopter(item);
  assert.deepEqual(res.adopted, ["prop-carrier"]);

  assert.equal(ledger.events.length, 1);
  const ev = ledger.events[0]!;
  assert.equal(ev.kind, "skill_write");
  assert.equal(ev.payload["proposal_id"], proposalId);
  assert.equal(ev.payload["reason"], proposalId);
  assert.equal(ev.payload["actor"], "fleet:adopt");
  assert.equal(ev["actor"], "fleet:adopt");
  assert.equal(ev["reason"], proposalId);
});

test("multi-file skill adoption writes supporting files atomically", async (t) => {
  const home = tempHome();
  t.after(() => rmrf(home));
  const skillsDir = path.join(home, "skills");
  await fsp.mkdir(skillsDir, { recursive: true });

  const ledger = fakeLedger();
  const adopter = createSkillAdopter({
    skills: skillsDir,
    runGate: async () => ({ ok: true }),
    append: ledger.append,
  });

  const item = {
    item_id: "s10",
    version: 1,
    kind: "skill",
    proposal_id: "prop-multi",
    skill: {
      name: "multi-file-skill",
      files: [
        {
          path: "SKILL.md",
          content: "---\nname: multi-file-skill\ndescription: Multi file\nversion: 1\n---\nSee scripts\n",
        },
        {
          path: "scripts/run.sh",
          content: "#!/bin/sh\necho hello\n",
        },
        {
          path: "references/guide.md",
          content: "# Guide\nDetailed guide\n",
        },
      ],
    },
  };

  const res = await adopter(item);
  assert.deepEqual(res.adopted, ["multi-file-skill"]);

  const script = await fsp.readFile(path.join(skillsDir, "multi-file-skill", "scripts", "run.sh"), "utf8");
  assert.equal(script, "#!/bin/sh\necho hello\n");

  const guide = await fsp.readFile(path.join(skillsDir, "multi-file-skill", "references", "guide.md"), "utf8");
  assert.equal(guide, "# Guide\nDetailed guide\n");

  const loaded = await loadSkills(skillsDir);
  const s = loaded.skills.find((k) => k.name === "multi-file-skill");
  assert.ok(s);
  assert.deepEqual(s.files.sort(), ["SKILL.md", "references/guide.md", "scripts/run.sh"]);
});

test("ax21: arriving new skill named con or holding nul.md is skipped before ledger and disk", async (t) => {
  const home = tempHome();
  t.after(() => rmrf(home));
  const skillsDir = path.join(home, "skills");
  await fsp.mkdir(skillsDir, { recursive: true });

  const ledger = fakeLedger();
  const logged: string[] = [];
  const adopter = createSkillAdopter({
    skills: skillsDir,
    runGate: async () => ({ ok: true }),
    append: ledger.append,
    log: (msg) => logged.push(msg),
  });

  const conMsg = '"con" cannot be used as a name: Windows keeps it for itself. Choose another.';
  const resCon = await adopter({
    item_id: "w1",
    version: 1,
    kind: "skill",
    proposal_id: "prop-con",
    skill: {
      name: "con",
      files: [{ path: "SKILL.md", content: "---\nname: con\ndescription: d\nversion: 1\n---\nbody\n" }],
    },
  });
  assert.deepEqual(resCon.adopted, []);
  assert.deepEqual(resCon.skipped, [{ name: "con", reason: conMsg }]);
  assert.ok(logged.includes(conMsg));
  assert.equal(await fsp.stat(path.join(skillsDir, "con")).catch(() => null), null);

  const nulMsg = '"nul.md" cannot be used as a name: Windows keeps it for itself. Choose another.';
  const resNul = await adopter({
    item_id: "w2",
    version: 1,
    kind: "skill",
    proposal_id: "prop-nul",
    skill: {
      name: "good-skill",
      files: [
        { path: "SKILL.md", content: "---\nname: good-skill\ndescription: d\nversion: 1\n---\nbody\n" },
        { path: "references/nul.md", content: "note\n" },
      ],
    },
  });
  assert.deepEqual(resNul.adopted, []);
  assert.deepEqual(resNul.skipped, [{ name: "good-skill", reason: nulMsg }]);
  assert.ok(logged.includes(nulMsg));
  assert.equal(await fsp.stat(path.join(skillsDir, "good-skill")).catch(() => null), null);
  assert.equal(ledger.events.length, 0);
});

test("ax21 guard: an existing skill called con is still updated by adopt", async (t) => {
  const home = tempHome();
  t.after(() => rmrf(home));
  const skillsDir = path.join(home, "skills");
  const conDir = path.join(skillsDir, "con");
  await fsp.mkdir(conDir, { recursive: true });
  await fsp.writeFile(
    path.join(conDir, "SKILL.md"),
    "---\nname: con\ndescription: Old\nversion: 1\n---\nOld body\n",
    "utf8"
  );

  const ledger = fakeLedger();
  const adopter = createSkillAdopter({
    skills: skillsDir,
    runGate: async () => ({ ok: true }),
    append: ledger.append,
  });

  const res = await adopter({
    item_id: "w3",
    version: 2,
    kind: "skill",
    proposal_id: "prop-con-upd",
    skill: {
      name: "con",
      files: [{ path: "SKILL.md", content: "---\nname: con\ndescription: New\nversion: 2\n---\nNew body\n" }],
    },
  });
  assert.deepEqual(res.adopted, ["con"]);
  assert.equal(res.skipped.length, 0);
  const updated = await fsp.readFile(path.join(conDir, "SKILL.md"), "utf8");
  assert.match(updated, /New body/);
  assert.equal(ledger.events.length, 1);
  assert.equal(ledger.events[0]!.payload["op"], "patch");
});
