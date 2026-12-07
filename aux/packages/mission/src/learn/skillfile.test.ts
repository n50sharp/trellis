// R134 sharing fields in a learned SKILL.md (docs/design/2026-12-06-r134-use-source-code.md 1.3, 1.4).
import test from "node:test";
import assert from "node:assert/strict";
import { buildSkillText, parseSkillText, renamePatches, sharePatches, skillJson } from "./skillfile.ts";
import { toolStepWords } from "./tool_way.ts";
import type { LearnedSkillData } from "./types.ts";

const META = { uid: "a".repeat(32), content_sha: "b".repeat(64), made_on: "ryzen", made_by: "explore" };
const base: LearnedSkillData = {
  v: 1,
  app: { name: "Quake Map", origin: "http://127.0.0.1:42003" },
  name: "show earthquakes",
  start_url: "http://127.0.0.1:42003/",
  steps: [{ kind: "key", key: "Enter" }],
  inputs: [],
};
const parse = (text: string) => parseSkillText({ id: "learned-x", text })!;

test("buildSkillText keeps the sharing fields and parseSkillText returns them on info", () => {
  const { info, data } = parse(buildSkillText({ ...base, ...META } as LearnedSkillData));
  for (const [k, v] of Object.entries(META)) {
    assert.equal((info as unknown as Record<string, unknown>)[k], v, `info.${k}`);
    assert.equal((data as unknown as Record<string, unknown>)[k], v, `data.${k}`);
  }
});

test("invalid sharing values are not exposed on info", () => {
  const bad = { uid: 5, content_sha: { x: 1 }, made_on: ["ryzen"], made_by: "magic" };
  const { info } = parse(buildSkillText({ ...base, ...bad } as unknown as LearnedSkillData));
  for (const k of Object.keys(bad)) assert.equal((info as unknown as Record<string, unknown>)[k], undefined, `info.${k}`);
});

test("buildSkillText with an id writes that frontmatter name", () => {
  const text = buildSkillText(base, { id: "learned-quake-map-original" });
  assert.match(text, /^---\nname: learned-quake-map-original\n/);
});

test("skillJson returns the raw JSON block, or null without one", () => {
  assert.equal(skillJson(buildSkillText(base)), JSON.stringify(base));
  assert.equal(skillJson("---\nname: x\n---\n\n# no machine steps\n"), null);
});

test("sharePatches adds the sharing fields to an existing skill text", () => {
  let text = buildSkillText(base);
  for (const p of sharePatches(base, META as never) as Array<{ from: string; to: string }>) {
    assert.equal(text.split(p.from).length, 2, `patch source is unique: ${p.from.slice(0, 60)}`);
    text = text.replace(p.from, () => p.to);
  }
  const { info } = parse(text);
  for (const [k, v] of Object.entries(META)) assert.equal((info as unknown as Record<string, unknown>)[k], v, `info.${k}`);
});

test("v1.0.12: made_by=source uses 'Read from the app's code' description and toolStepWords formats object args", () => {
  const src: LearnedSkillData = {
    v: 1,
    app: { name: "God's Eye View", origin: "http://127.0.0.1:42003" },
    name: "Aircraft in area",
    start_url: "http://127.0.0.1:42003/",
    steps: [],
    inputs: [{ name: "area", example: '{"lat":37.5013,"lon":-94.9984,"radius_km":1000.05}' }],
    tool: { via: "mcp", endpoint: "/mcp", steps: [{ tool: "aircraft_in_area", args: { area: { lat: 37.5013, lon: -94.9984, radius_km: 1000.05 } }, kind: "read" }] },
    made_by: "source",
  };
  const text = buildSkillText(src);
  assert.match(text, /^description: "Read from the app's code: God's Eye View: Aircraft in area\./m);
  assert.equal(text.includes("Learned by watching the owner"), false);
  assert.equal(text.includes("[object Object]"), false);
  assert.match(text, /area=\{"lat":37\.5013,"lon":-94\.9984,"radius_km":1000\.05\}/);
  assert.equal(toolStepWords(src.tool!.steps[0]!).includes("[object Object]"), false);

  let renamed = text;
  for (const p of renamePatches(src, "Planes nearby")) renamed = renamed.replace(p.from, () => p.to);
  assert.match(renamed, /^description: "Read from the app's code: God's Eye View: Planes nearby\./m);
});
