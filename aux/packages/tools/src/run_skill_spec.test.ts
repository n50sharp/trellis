// v1.1.0 C3b: hasLearnedSkills reads `learned` in both front-matter forms (top level, or under metadata in the Agent
// Skills form; metadata wins, the same as skills/src/spec.ts liftMetadata).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { hasLearnedSkills } from "./run_skill.ts";
import { rmrf, tempDir } from "./testutil.ts";

function home(front: string, where = "shared-skills"): string {
  const h = tempDir("trellis-skillhome-c3b-");
  const dir = path.join(h, where, "learned-world-map-show-cloud-layer");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), `---\nname: learned-world-map-show-cloud-layer\ndescription: x\n${front}---\nbody\n`);
  return h;
}

test("C3b: a learned skill in the Agent Skills form (learned under metadata) is found", () => {
  for (const where of ["shared-skills", "skills"]) {
    const h = home('metadata:\n  version: 0.1.0\n  learned: true\n  app_name: "World map"\n', where);
    assert.equal(hasLearnedSkills({ home: h }), true, where);
    rmrf(h);
  }
});

test("C3b: metadata wins over a top-level learned line; a hand-written skill in the new form is not learned", () => {
  const cases: Array<[string, boolean]> = [
    ["learned: true\nmetadata:\n  learned: false\n", false],
    ["learned: false\nmetadata:\n  learned: true\n", true],
    ["metadata:\n  version: 0.1.0\n  author: owner\n", false],
    ["learned: true\n", true],
  ];
  for (const [front, want] of cases) {
    const h = home(front);
    assert.equal(hasLearnedSkills({ home: h }), want, front);
    rmrf(h);
  }
});

test("C3b: a learned skill whose front matter is longer than the first 2000 characters is still found", () => {
  const h = home(`metadata:\n  note: "${"x".repeat(2100)}"\n  learned: true\n`);
  assert.equal(hasLearnedSkills({ home: h }), true);
  rmrf(h);
});
