// v1.1.0 C3 (docs/78-v110-design.md 1 M5 "Format"): a learned SKILL.md in the Agent Skills form (Kheira keys under
// metadata) reads the same as the old top-level form, and buildSkillText writes the new form (by default since C3b).
import test from "node:test";
import assert from "node:assert/strict";
import { buildSkillText, legacyBlankPatches, parseSkillText, renamePatches, testPatches } from "./skillfile.ts";
import { toSpecForm, validateSkill } from "../../../skills/src/spec.ts";
import { parseSkillText as parseFrontmatter } from "../../../skills/src/loader.ts";
import { splitFrontmatter } from "../../../skills/src/yaml.ts";
import type { LearnedSkillData } from "./types.ts";

const base: LearnedSkillData = {
  v: 1,
  app: { name: "Quake Map", origin: "http://127.0.0.1:42003" },
  name: "show earthquakes",
  start_url: "http://127.0.0.1:42003/",
  steps: [{ kind: "key", key: "Enter" }],
  inputs: [],
  read_ops: ["list_quakes", "zoom"],
  test: { status: "working", at: "2026-12-07T10:00:00.000Z" },
} as LearnedSkillData;

const apply = (text: string, ps: Array<{ from: string; to: string }>) => ps.reduce((t, p) => (t.split(p.from).length === 2 ? t.replace(p.from, () => p.to) : t), text);

test("a learned skill in the new form (metadata.learned) reads the same as the old form", () => {
  const old = buildSkillText(base, { form: "legacy" });
  const neu = toSpecForm(old).text;
  assert.notEqual(neu, old);
  assert.ok(!/^learned:/m.test(neu) && /^ {2}learned: true$/m.test(neu), "learned sits under metadata");
  const a = parseSkillText({ id: "learned-x", text: old })!;
  const b = parseSkillText({ id: "learned-x", text: neu })!;
  assert.ok(a && b, "both parse as learned skills");
  assert.deepEqual(b.info, a.info);
  assert.deepEqual(b.data, a.data);
  assert.deepEqual(b.info.read_ops, ["list_quakes", "zoom"]);
});

test("buildSkillText form spec writes the new form; patches still apply to it", () => {
  const text = buildSkillText(base, { form: "spec" });
  assert.equal(text, toSpecForm(buildSkillText(base, { form: "legacy" })).text);
  const fm = parseFrontmatter(text);
  const id = fm.name;
  assert.deepEqual(validateSkill({ text, folder: id }), [], "passes the Agent Skills check");
  assert.equal(fm.frontmatter["learned"], true);
  assert.equal(fm.frontmatter["spoken_name"], "show earthquakes");
  assert.equal(splitFrontmatter(text)!.body, splitFrontmatter(buildSkillText(base, { form: "legacy" }))!.body, "same body as the old form");

  // rename and a new test result patch the new form as they patch the old one
  const renamed = apply(text, renamePatches(base, "show quakes"));
  assert.equal(parseFrontmatter(renamed).frontmatter["spoken_name"], "show quakes");
  const tested = apply(text, testPatches(base, { status: "not_working", reason: "the button was gone", at: "2026-12-08T10:00:00.000Z" }));
  assert.equal(parseSkillText({ id, text: tested })!.data.test?.status, "not_working");
  assert.match(tested, /^Test run: /m);
});

test("legacyBlankPatches works on the new form too", () => {
  const legacy: LearnedSkillData = { ...base, name: "go to Tokyo", steps: [{ kind: "type", text: "Tokyo", chars: 5, target: { role: "textbox", name: "Place" } }] } as LearnedSkillData;
  delete (legacy as Partial<LearnedSkillData>).inputs;
  const old = buildSkillText(legacy, { form: "legacy" });
  const neu = toSpecForm(old).text;
  assert.ok(legacyBlankPatches({ id: "learned-x", text: old }).length > 0, "the old form gets its blanks");
  assert.deepEqual(legacyBlankPatches({ id: "learned-x", text: neu }).map((p) => p.from), legacyBlankPatches({ id: "learned-x", text: old }).map((p) => p.from));
});

test("C3b: buildSkillText writes the Agent Skills form by default; form legacy writes the old top-level lines", () => {
  const text = buildSkillText(base);
  assert.equal(text, buildSkillText(base, { form: "spec" }));
  assert.doesNotMatch(text, /^(learned|version|read_ops|app_name|spoken_name|app_origins|app_kind):/m, "no Kheira key at the top");
  assert.deepEqual(validateSkill({ text, folder: parseFrontmatter(text).name }), []);
  assert.match(buildSkillText(base, { form: "legacy" }), /^learned: true$/m);
  assert.deepEqual(parseSkillText({ id: "learned-x", text })!.data, parseSkillText({ id: "learned-x", text: buildSkillText(base, { form: "legacy" }) })!.data);
});
