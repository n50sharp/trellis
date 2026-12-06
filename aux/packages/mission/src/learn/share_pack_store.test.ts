// R134 SHARE-1: what unpackSkill() returns installs into the existing skills store (docs/design/2026-12-06-r134-use-source-code.md 1.2-1.4).
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseDriverSkill, proposeDriverChange } from "../../../skills/src/driver.ts";
import { SkillStore } from "../../../skills/src/skills.ts";
import { packSkill, readSkillFolder, unpackSkill, type UnpackedSkill } from "./share_pack.ts";
import { buildSkillText, parseSkillText, testPatches } from "./skillfile.ts";
import type { LearnedSkillData } from "./types.ts";

const SRC = "http://127.0.0.1:42003";
const DST = "http://127.0.0.1:42013";

// a node's shared folder in the environment would take the writes away from the temp home
delete process.env["TRELLIS_SHARED_SKILLS_DIR"];

/** Installs as learnStorePort (aux-node wire_learn.ts) writes: create SKILL.md, then write_file for the rest. */
async function install(t: TestContext, u: UnpackedSkill) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "share-store-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const store = new SkillStore({ home, append: async () => {} });
  await store.manage({ action: "create", name: u.skill, content: u.files.find((f) => f.path === "SKILL.md")!.content });
  for (const f of u.files) if (f.path !== "SKILL.md") await store.manage({ action: "write_file", name: u.skill, file_path: f.path, content: f.content });
  const dir = path.join(home, "skills", u.skill);
  const read = () => fs.readFileSync(path.join(dir, "SKILL.md"), "utf8");
  return { store, dir, read };
}

async function learnedRoundTrip(t: TestContext, skill: string, data: LearnedSkillData, extra: { path: string; content: string }[] = []) {
  const pkg = await packSkill({ skill, files: [{ path: "SKILL.md", content: buildSkillText(data) }, ...extra], madeOn: "ryzen", madeBy: "explore" });
  const out = await unpackSkill(pkg, { origin: DST });
  const at = await install(t, out);
  const parse = () => parseSkillText({ id: skill, text: at.read() })!;
  const repack = async () => packSkill({ skill, files: await readSkillFolder(at.dir), madeOn: "effibit01" });
  return { ...at, pkg, parse, repack };
}

test("a learned skill with tool and direct ways installs, takes a test result and repacks the same", async (t) => {
  const skill = "learned-quake-map-show-earthquakes";
  const data: LearnedSkillData = {
    v: 1,
    app: { name: "Quake Map", origin: SRC },
    name: "show earthquakes",
    start_url: `${SRC}/map`,
    steps: [{ kind: "navigate", url: `${SRC}/map?range=day` }],
    goal: { text: "show earthquakes", objective: "Earthquakes in the last day", check: { kind: "text", text: "Earthquakes" } },
    direct: { in: "query", key: "quakes", value: "1" },
    tool: { via: "mcp", endpoint: "/mcp", steps: [{ tool: "list_quakes", args: {}, kind: "read" }] },
    aliases: ["quakes today"],
    inputs: [],
  };
  const ref = { path: "references/steps-v1.json", content: JSON.stringify({ steps: [{ kind: "navigate", url: `${SRC}/old` }] }) };
  const s = await learnedRoundTrip(t, skill, data, [ref]);

  assert.equal((await s.store.list()).map((x) => x.name).join(), skill);
  const got = s.parse();
  assert.equal(got.data.app.origin, DST);
  assert.equal(got.data.start_url, `${DST}/map`);
  assert.deepEqual([got.data.tool, got.data.direct, got.data.aliases, got.data.goal?.check], [data.tool, data.direct, data.aliases, data.goal!.check]);
  assert.ok(fs.readFileSync(path.join(s.dir, ref.path), "utf8").includes(`${DST}/old`));

  for (const p of testPatches(got.data, { status: "working", at: "2026-12-06T01:00:00Z" })) await s.store.manage({ action: "patch", name: skill, old_string: p.from, new_string: p.to });
  assert.equal(s.parse().data.test?.status, "working");

  const again = await s.repack();
  assert.deepEqual([again.uid, again.content_sha], [s.pkg.uid, s.pkg.content_sha]);
});

test("a legacy learned skill without inputs keeps its content_sha through pack, install and repack", async (t) => {
  const s = await learnedRoundTrip(t, "learned-world-map-go-to-changi", {
    v: 1,
    app: { name: "World map", origin: SRC },
    name: "Go to Changi",
    start_url: `${SRC}/world`,
    steps: [{ kind: "type", target: { role: "textbox", name: "Search places", point: { x: 150, y: 35 }, vw: 1280, vh: 800 }, text: "Changi", chars: 6 }],
    goal: { text: "Go to Changi" },
  });
  assert.deepEqual(s.parse().data.inputs, [{ name: "place", example: "Changi", source: "type" }]);
  const again = await s.repack();
  assert.deepEqual([again.uid, again.content_sha], [s.pkg.uid, s.pkg.content_sha]);
});

test("an app-driver skill installs with both ops loadable and repacks the same", async (t) => {
  const op = (name: string) => ({ kind: "http", name, description: `Read ${name}`, readOnly: true, request: { method: "GET", url: `/api/${name}` } });
  const made = await proposeDriverChange({ app_origin: SRC, steps: `1. Open ${SRC}/map`, ops: [op("list"), op("status")] });
  const pkg = await packSkill({ skill: made.name, files: made.files, origin: SRC, appName: "Quake Map", madeOn: "ryzen", madeBy: "learn_api" });
  const out = await unpackSkill(pkg, { origin: DST });
  const { store, dir } = await install(t, out);

  const listed = (await store.list()).find((x) => x.name === out.skill);
  assert.ok(listed, "the store lists the skill");
  const loaded = parseDriverSkill(listed);
  assert.deepEqual(loaded.op_problems, []);
  assert.deepEqual(loaded.read_ops.map((o) => (o as { name: string }).name), ["list", "status"]);
  assert.deepEqual(loaded.app_origins, [DST]);

  const again = await packSkill({ skill: out.skill, files: await readSkillFolder(dir), madeOn: "effibit01" });
  assert.deepEqual([again.uid, again.content_sha], [pkg.uid, pkg.content_sha]);
});
