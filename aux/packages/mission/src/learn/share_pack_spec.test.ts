// v1.1.0 C3b: sharing reads the version (and the driver's app_kind) of a skill written in the Agent Skills form, where the
// Kheira keys sit under `metadata` (skills/src/spec.ts liftMetadata, metadata wins), not only the old top-level lines.
import test from "node:test";
import assert from "node:assert/strict";
import { proposeDriverChange } from "../../../skills/src/driver.ts";
import { parseSkillText as parseFront } from "../../../skills/src/loader.ts";
import { toSpecForm } from "../../../skills/src/spec.ts";
import { packSkill, unpackSkill } from "./share_pack.ts";
import { buildSkillText, parseSkillText } from "./skillfile.ts";
import type { LearnedSkillData } from "./types.ts";

const SRC = "http://127.0.0.1:42003";
const DST = "http://127.0.0.1:42013";
const SKILL = "learned-quake-map-show-earthquakes";

const learned = (origin = SRC): LearnedSkillData => ({
  v: 1,
  app: { name: "Quake Map", origin },
  name: "show earthquakes",
  start_url: `${origin}/map`,
  steps: [{ kind: "navigate", url: `${origin}/map?range=day` }],
  goal: { text: "show earthquakes", objective: "Earthquakes in the last day" },
  inputs: [],
  read_ops: ["list_quakes"],
});
const skillMd = (files: { path: string; content: string }[]): string => files.find((f) => f.path === "SKILL.md")!.content;
const versionIn = (text: string): unknown => parseFront(text).frontmatter["version"];

test("C3b: a learned skill in the Agent Skills form is shared with its real version and keeps its read ops", async () => {
  const text = buildSkillText(learned(), { version: "0.1.7", form: "spec" });
  assert.match(text, /^ +version: 0\.1\.7$/m, "the version sits under metadata");
  assert.equal((parseFront(text).frontmatter["metadata"] as Record<string, unknown>)["version"], "0.1.7");
  assert.doesNotMatch(text, /^version:/m);
  const pkg = await packSkill({ skill: SKILL, files: [{ path: "SKILL.md", content: text }], origin: SRC, madeOn: "ryzen", madeBy: "explore" });
  assert.equal(pkg.version, "0.1.7", "not the 0.1.0 a top-level-only reader falls back to");
  assert.equal(versionIn(skillMd(pkg.files)), "0.1.7");

  const out = await unpackSkill(pkg, { origin: DST });
  const installed = skillMd(out.files);
  assert.equal(versionIn(installed), "0.1.7");
  const got = parseSkillText({ id: SKILL, text: installed });
  assert.ok(got, "the installed skill is still a learned skill");
  assert.deepEqual(got.data.read_ops, ["list_quakes"]);
  assert.equal(got.data.app.origin, DST);

  // the same skill in the old form packs to the same identity and version
  const old = await packSkill({ skill: SKILL, files: [{ path: "SKILL.md", content: buildSkillText(learned(), { version: "0.1.7", form: "legacy" }) }], origin: SRC, madeOn: "ryzen", madeBy: "explore" });
  assert.deepEqual([old.version, old.uid, old.content_sha], [pkg.version, pkg.uid, pkg.content_sha]);
});

const DRIVER = "app-driver-app-example";
const op = (name: string, url: string) => ({ kind: "http", name, description: `Read ${name}`, readOnly: true, request: { method: "GET", url } });

async function driverFiles(form: "legacy" | "spec"): Promise<{ path: string; content: string }[]> {
  const files = (await proposeDriverChange({ app_origin: "https://app.example", steps: "1. Open https://app.example/map", ops: [op("list", "/api/list")], name: DRIVER, app_kind: "desktop" })).files;
  return files.map((f) => {
    if (f.path !== "SKILL.md") return f;
    const versioned = f.content.replace(/^version: .*$/m, "version: 0.2.3");
    return { ...f, content: form === "spec" ? toSpecForm(versioned).text : versioned };
  });
}

test("C3b: a driver skill in the Agent Skills form is shared with its real version and app kind, the same as in the old form", async () => {
  const spec = await driverFiles("spec");
  assert.doesNotMatch(skillMd(spec), /^version:/m);
  assert.match(skillMd(spec), /^ +app_kind: desktop$/m);
  const pack = (files: { path: string; content: string }[]) => packSkill({ skill: DRIVER, files, origin: "https://app.example", appName: "Quake Map", madeOn: "ryzen", madeBy: "learn_api" });
  const pkg = await pack(spec);
  assert.equal(pkg.version, "0.2.3");
  assert.match(skillMd(pkg.files), /^app_kind: desktop$/m, "the package's driver text keeps the app kind (its name is a sharing token, so it is not parsed here)");
  const old = await pack(await driverFiles("legacy"));
  assert.deepEqual([old.version, old.uid, old.content_sha], [pkg.version, pkg.uid, pkg.content_sha]);

  const out = await unpackSkill(pkg, { origin: "https://other.example:8443" });
  const front = parseFront(skillMd(out.files)).frontmatter;
  assert.equal(front["version"], "0.2.3");
  assert.deepEqual(front["read_ops"], ["list"]);
  assert.equal(front["app_kind"], "desktop");
});
