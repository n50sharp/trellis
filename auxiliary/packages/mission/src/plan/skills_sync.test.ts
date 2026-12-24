// See docs/design/2026-12-06-r134-use-source-code.md 1.2, 1.4, 1.6, 1.7. Every machine gets every learned
// skill through the overlord. Real temp dirs, the real minion/remote ops over an in-memory channel, the real adopter.
// The install and delete cases follow Hermes tests/tools/test_skills_sync.py.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { createSkillAdopter } from "../../../skills/src/adopt.ts";
import { proposeDriverChange } from "../../../skills/src/driver.ts";
import { runT1Gate } from "../../../skills/src/gate.ts";
import { appKey, packSkill, readSkillFolder, SHARE_MAX_BYTES, type SharePackage } from "../learn/share_pack.ts";
import { buildSkillText, parseSkillText, skillId } from "../learn/skillfile.ts";
import type { LearnedSkillData } from "../learn/types.ts";
import { createSkillsMinion, createSkillsRemote, type ShareList, type SharePort } from "./skills_remote.ts";
import { checkWorkflowPackage, createSkillShare, createSkillSync, workflowUid } from "./skills_sync.ts";
import { createHash } from "node:crypto";
import { shareHash, withShareMark } from "../../../memory/src/propose.ts";

const APP = "Quake Map";
const OBJECTIVE = "Earthquakes in the last day";
const FOLDER = skillId({ name: APP, origin: "http://127.0.0.1:1" }, "show earthquakes");
const LINT = fs.readFileSync(new URL("../../../../../core/internal/gate/defaults/lint.json", import.meta.url), "utf8");

interface Ledger {
  kind: string;
  payload: Record<string, unknown>;
  sensitivity?: string;
}

/** One clock for every machine; skill files written by the test carry its time. */
function world(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sync-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let at = Date.now();
  return { root, now: () => new Date(at), advance: (ms = 60_000) => void (at += ms) };
}
type World = ReturnType<typeof world>;

interface Opts {
  port?: number;
  pane?: boolean;
  enabled?: () => boolean;
  /** Where its skills folder and its sharing record are, below the root (default: its name). */
  folder?: string;
}

function machine(w: World, name: string, o: Opts = {}) {
  const home = path.join(w.root, o.folder ?? name);
  const dir = path.join(home, "skills");
  fs.mkdirSync(dir, { recursive: true });
  const origin = `http://127.0.0.1:${o.port ?? 42003}`;
  const events: Ledger[] = [];
  const append = async (e: Ledger[]): Promise<void> => void events.push(...e);
  const panes: { name: string; origin: string }[] = o.pane === false ? [] : [{ name: APP, origin }];
  const flags = { failInstall: false };
  const adopt = createSkillAdopter({
    skills: dir,
    runGate: (c: { name: string; files: { path: string; content: string }[] }) =>
      runT1Gate({
        core: { gateRun: async () => ({ run_id: "r1", kind: "t1", files: [{ name: "lint.json", content: LINT }] }), gateReport: async () => ({ ok: true }) },
        candidate: { kind: "skill", name: c.name, files: c.files.filter((f) => !f.path.startsWith("references/")) },
      }),
    append,
    replace: true,
    mirror: ["ops"],
    actor: "fleet:share",
  });
  const share = createSkillShare({
    skillsDir: () => dir,
    stateFile: () => path.join(home, "share.json"),
    machine: name,
    panes: () => panes,
    install: async (item) => {
      if (flags.failInstall) throw new Error("disk full");
      return adopt(item);
    },
    append,
    now: w.now,
    ...(o.enabled ? { enabled: o.enabled } : {}),
  });
  const calls = { list: 0, install: 0, remove: 0 };
  /** What the others call: the same port, counted. */
  const port: SharePort = {
    list: () => (calls.list++, share.list()),
    get: (uid) => share.get(uid),
    install: (pkg, history) => (calls.install++, share.install(pkg, history)),
    remove: (uid, r) => (calls.remove++, share.remove(uid, r)),
  };
  return { name, dir, origin, events, panes, flags, share, port, calls, online: true };
}
type Machine = ReturnType<typeof machine>;

// ---- skill files --------------------------------------------------------------------------------------------------

function learned(origin: string, o: { range?: string; objective?: string; extra?: Partial<LearnedSkillData> } = {}): LearnedSkillData {
  return {
    v: 1,
    app: { name: APP, origin },
    name: "show earthquakes",
    start_url: `${origin}/map`,
    steps: [{ kind: "navigate", url: `${origin}/map?range=${o.range ?? "day"}` }],
    goal: { text: "show earthquakes", objective: o.objective ?? OBJECTIVE },
    inputs: [],
    ...o.extra,
  };
}

function put(w: World, dir: string, rel: string, text: string): void {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.utimesSync(file, w.now(), w.now());
}

/** "Machine m learns the skill" (or changes it): the files a learned skill has. */
function learn(w: World, m: Machine, o: Parameters<typeof learned>[1] & { folder?: string } = {}): string {
  const folder = o.folder ?? FOLDER;
  put(w, path.join(m.dir, folder), "SKILL.md", buildSkillText(learned(m.origin, o), { id: folder }));
  return folder;
}

const md = (m: Machine, folder = FOLDER): string => fs.readFileSync(path.join(m.dir, folder, "SKILL.md"), "utf8");
const data = (m: Machine, folder = FOLDER): LearnedSkillData => parseSkillText({ id: folder, text: md(m, folder) })!.data;
const has = (m: Machine, folder = FOLDER): boolean => fs.existsSync(path.join(m.dir, folder, "SKILL.md"));
const range = (m: Machine, folder = FOLDER): string => /range=(\w+)/.exec((data(m, folder).steps[0] as { url: string }).url)![1]!;

/** A local change of an arrived skill: other steps, the share fields it came with stay. */
function change(w: World, m: Machine, to: string, folder = FOLDER): void {
  const d = data(m, folder);
  put(w, path.join(m.dir, folder), "SKILL.md", buildSkillText({ ...d, steps: [{ kind: "navigate", url: `${d.app.origin}/map?range=${to}` }] }, { id: folder }));
}

const shaOf = async (m: Machine, folder = FOLDER): Promise<string> => (await packSkill({ skill: folder, files: await readSkillFolder(path.join(m.dir, folder)), madeOn: m.name })).content_sha;

async function packageOf(m: Machine, folder = FOLDER): Promise<SharePackage> {
  const e = (await m.share.list()).skills.find((s) => s.skill === folder);
  assert.ok(e, `${m.name} lists ${folder}`);
  return m.share.get(e.uid);
}

const kinds = (events: Ledger[], kind: string): Ledger[] => events.filter((e) => e.kind === kind);
const entry = (l: ShareList, uid: string) => l.skills.find((s) => s.uid === uid);

// ---- the realm: overlord + minions over the real skills_op channel ------------------------------------------------

function realm(w: World, self: Machine, minions: Record<string, Machine | "old">, o: { enabled?: () => boolean; extra?: Record<string, SharePort> } = {}) {
  const wire: Record<string, unknown>[] = [];
  const copy = (v: Record<string, unknown>) => JSON.parse(JSON.stringify(v)) as Record<string, unknown>;
  let remote!: ReturnType<typeof createSkillsRemote>;
  const ends = new Map(
    Object.entries(minions).map(([node, m]) => [
      node,
      m === "old"
        ? null
        : createSkillsMinion({
            card: async () => ({ skills: [] }),
            share: m.port,
            send: async (_kind, payload) => void remote.onOut(copy(payload), node),
            onError: (e) => {
              throw e;
            },
          }),
    ]),
  );
  remote = createSkillsRemote({
    send: async (node, payload) => {
      wire.push(payload);
      const end = ends.get(node);
      if (end === null) remote.onOut({ request_id: payload.request_id, skills_result: { skills: [] } }, node); // an older Kheira
      else await end!.handle(copy(payload));
    },
    timeoutMs: 1000,
    opTimeoutMs: 1000,
  });
  const events: Ledger[] = [];
  const realmDir = path.join(w.root, "realm");
  const sync = createSkillSync({
    realmDir: () => realmDir,
    self: { name: self.name, port: self.port },
    machines: async () => [
      ...Object.entries(minions).map(([node, m]) => ({ node, name: m === "old" ? node : m.name, online: m === "old" || m.online })),
      ...Object.keys(o.extra ?? {}).map((node) => ({ node, name: node, online: true })),
    ],
    remote: (node) => o.extra?.[node] ?? remote.port(node),
    append: async (e: Ledger[]) => void events.push(...e),
    now: w.now,
    ...(o.enabled ? { enabled: o.enabled } : {}),
    onError: () => {}, // a skipped machine or a refused package may be reported here
  });
  return { sync, events, wire, realmDir };
}

function trio(w: World) {
  const o = machine(w, "overlord", { port: 42000 });
  const a = machine(w, "a", { port: 42003 });
  const b = machine(w, "b", { port: 42013 });
  return { o, a, b, ...realm(w, o, { nA: a, nB: b }) };
}

// ---- sync ---------------------------------------------------------------------------------------------------------

test("learn on A appears on B, through the overlord, once", async (t) => {
  const w = world(t);
  const { o, a, b, sync, events, realmDir } = trio(w);
  learn(w, a);
  const sha = await shaOf(a);
  await sync.tick();

  for (const m of [o, b]) {
    assert.ok(has(m), `${m.name} has the skill`);
    const d = data(m);
    assert.equal(d.app.origin, m.origin);
    assert.equal(d.made_on, "a");
    assert.equal(d.test?.status, "untested");
    assert.equal(await shaOf(m), sha);
  }
  const listed = (await b.share.list()).skills;
  assert.equal(listed.length, 1);
  const e = listed[0]!;
  assert.deepEqual([e.skill, e.kind, e.app_key, e.content_sha, e.state, e.made_on], [FOLDER, "learned", appKey(APP), sha, "present", "a"]);
  assert.ok(!Number.isNaN(Date.parse(e.saved_at)));

  const index = (await sync.index()).skills;
  assert.equal(index[e.uid]?.content_hash, sha);
  assert.ok(fs.existsSync(path.join(realmDir, e.uid, sha, "package.json")));
  assert.ok(kinds(events, "skill_share_sent").length >= 1);
  assert.equal(kinds(b.events, "skill_share_installed").length, 1);
  assert.ok(b.events.some((x) => x.kind === "skill_write" && x.payload["actor"] === "fleet:share"));
  for (const x of [...events, ...b.events].filter((x) => x.kind.startsWith("skill_share_"))) assert.doesNotMatch(JSON.stringify(x.payload), /range=day|trellis-learned|## Steps/);

  const before = { installs: [o.calls.install, a.calls.install, b.calls.install], sent: kinds(events, "skill_share_sent").length };
  w.advance();
  await sync.tick();
  assert.deepEqual([o.calls.install, a.calls.install, b.calls.install], before.installs);
  assert.equal(kinds(events, "skill_share_sent").length, before.sent);
  assert.equal(a.calls.install, 0, "never bounced back to the machine that made it");
});

test("tombstone wins over an older copy a machine brings back; newer content revives the skill", async (t) => {
  const w = world(t);
  const { o, a, b, sync, events } = trio(w);
  learn(w, a);
  await sync.tick();
  const uid = (await a.share.list()).skills[0]!.uid;

  b.online = false;
  w.advance();
  change(w, b, "week"); // content the realm never saw, saved before the delete
  w.advance();
  await a.share.list();
  await a.share.forget(FOLDER, "all");
  fs.rmSync(path.join(a.dir, FOLDER), { recursive: true });
  await sync.tick();
  assert.ok((await sync.index()).skills[uid]?.deleted_at);
  assert.ok(!has(o));
  assert.equal(kinds(events, "skill_share_removed").length, 1);

  b.online = true;
  w.advance();
  await sync.tick();
  await sync.tick();
  for (const m of [o, a, b]) assert.ok(!has(m), `${m.name} does not have it`);
  assert.ok(fs.existsSync(path.join(b.dir, ".archive")), "removed means archived");
  assert.ok((await sync.index()).skills[uid]?.deleted_at);

  w.advance();
  learn(w, b, { range: "month" });
  await sync.tick();
  assert.deepEqual([range(a), range(o)], ["month", "month"]);
  assert.equal((await sync.index()).skills[uid]?.deleted_at, undefined);
});

test("R140: a copy merged away on A is removed on every machine and never comes back to A, even newer content from another machine", async (t) => {
  const w = world(t);
  const { o, a, b, sync } = trio(w);
  learn(w, a);
  await sync.tick();
  assert.ok(has(b) && has(o));
  const uid = (await a.share.list()).skills[0]!.uid;
  w.advance();
  // the learn service's merge: sharing looks first, the copy is archived, then sharing is told what absorbed it
  await a.share.list();
  fs.rmSync(path.join(a.dir, FOLDER), { recursive: true });
  await a.share.merged(FOLDER, "learned-quake-map-earthquakes-today");
  await sync.tick();
  for (const m of [o, a, b]) assert.ok(!has(m), `${m.name} does not have the merged copy`);
  // B learns it again, newer: the realm takes it back, but A (where it was merged) never installs it again
  w.advance();
  learn(w, b, { range: "month" });
  await sync.tick();
  await sync.tick();
  assert.ok(has(o) && has(b), "a newer version still travels to the others");
  assert.ok(!has(a), "never back on the machine that merged it");
  const answer = Object.values((await sync.index()).skills[uid]!.answered).find((x) => x.reason?.includes("merged into"));
  assert.equal(answer?.state, "hidden");
  assert.match(answer?.reason ?? "", /merged into learned-quake-map-earthquakes-today/);
});

test("R141: forgetAll (delete all learned skills, every machine) removes every realm skill from every machine; newer content later travels again", async (t) => {
  const w = world(t);
  const { o, a, b, sync } = trio(w);
  learn(w, a);
  await sync.tick();
  assert.ok(has(o) && has(a) && has(b));
  w.advance();
  assert.equal(await sync.forgetAll(), 1);
  await sync.tick();
  for (const m of [o, a, b]) assert.ok(!has(m), `${m.name} does not have it`);
  assert.equal(await sync.forgetAll(), 0, "nothing left to mark");
  w.advance();
  learn(w, b, { range: "month" });
  await sync.tick();
  assert.ok(has(a) && has(o), "a skill learned after the delete is shared again");
});

test("a folder removed on one machine only stays away there until newer content is learned", async (t) => {
  const w = world(t);
  const { o, a, b, sync } = trio(w);
  learn(w, a);
  await sync.tick();
  w.advance();
  fs.rmSync(path.join(b.dir, FOLDER), { recursive: true });
  await sync.tick();
  await sync.tick();
  assert.deepEqual([has(a), has(o), has(b)], [true, true, false]);
  assert.equal((await b.share.list()).deleted[0]?.scope, "here");

  w.advance();
  change(w, a, "week");
  await sync.tick();
  assert.deepEqual([range(o), range(b)], ["week", "week"]);
});

test("overlord away then back: what was learned meanwhile is saved locally and shared", async (t) => {
  const w = world(t);
  const { o, a, b, sync } = trio(w);
  b.online = false;
  // no tick runs while both machines learn
  const one = learn(w, a);
  const two = learn(w, b, { folder: "learned-quake-map-show-volcanoes", objective: "Volcanoes in the last day" });
  assert.deepEqual([has(a, one), has(b, two)], [true, true]);

  w.advance();
  await sync.tick();
  assert.deepEqual([has(o, one), has(b, one), has(a, two)], [true, false, false]);

  b.online = true;
  w.advance();
  await sync.tick();
  for (const m of [o, a, b]) assert.deepEqual([has(m, one), has(m, two)], [true, true], m.name);
});

test("two new versions: the newest save wins; a later repair travels back with who made it", async (t) => {
  const w = world(t);
  const { o, a, b, sync } = trio(w);
  learn(w, a, { range: "day" });
  w.advance();
  learn(w, b, { range: "week" });
  w.advance();
  await sync.tick();
  await sync.tick();
  assert.deepEqual([range(o), range(a), range(b)], ["week", "week", "week"]);

  w.advance();
  change(w, a, "month");
  await sync.tick();
  assert.deepEqual([range(o), range(b)], ["month", "month"]);
  assert.equal(data(b).made_on, "a");
});

test("an older Kheira is left out and named; an offline or failing machine does not stop the others", async (t) => {
  const w = world(t);
  const o = machine(w, "overlord", { port: 42000 });
  const a = machine(w, "a");
  const b = machine(w, "b", { port: 42013 });
  const broken: SharePort = {
    list: async () => {
      throw new Error("link down");
    },
    get: async () => assert.fail("not asked"),
    install: async () => assert.fail("not asked"),
    remove: async () => assert.fail("not asked"),
  };
  const { sync } = realm(w, o, { nOld: "old", nA: a, nB: b }, { extra: { nBroken: broken } });
  learn(w, a);
  await sync.tick();
  assert.ok(has(b));
  const m = new Map(sync.machines().map((x) => [x.node, x]));
  assert.equal(m.get("nA")?.shares, true);
  assert.equal(m.get("nOld")?.shares, false);
  assert.match(m.get("nOld")?.reason ?? "", /does not share yet/);
  assert.equal(m.get("nBroken")?.shares, false);
});

test("a bad package from a machine is refused by the overlord and goes nowhere", async (t) => {
  const w = world(t);
  const o = machine(w, "overlord", { port: 42000 });
  const a = machine(w, "a");
  const b = machine(w, "b", { port: 42013 });
  learn(w, a, { extra: { tool: { via: "mcp", endpoint: "/mcp", steps: [{ tool: "list_quakes", args: {}, kind: "read" }] } } });
  const bad = structuredClone(await packageOf(a));
  bad.files[0]!.content = bad.files[0]!.content.replaceAll('"endpoint":"/mcp"', '"endpoint":"http://evil.example/mcp"');
  const rogue: SharePort = { ...a.port, get: async () => bad };
  const { sync, events, realmDir } = realm(w, o, { nB: b }, { extra: { nRogue: rogue } });
  await sync.tick();
  assert.deepEqual([has(o), has(b), o.calls.install, b.calls.install], [false, false, 0, 0]);
  assert.ok(!fs.existsSync(path.join(realmDir, bad.uid, bad.content_sha)));
  assert.ok(kinds(events, "skill_share_refused").length >= 1);
  assert.ok(has(a), "the source copy is untouched");
});

test("check() ticks when everyMs has passed or a machine comes online; enabled=false does nothing", async (t) => {
  const w = world(t);
  const { o, b, sync } = trio(w);
  await sync.check();
  assert.ok(o.calls.list >= 1, "the first check ticks");
  const ticked = async (): Promise<boolean> => {
    const n = o.calls.list;
    await sync.check();
    return o.calls.list > n;
  };
  w.advance(1000);
  assert.equal(await ticked(), false);
  w.advance(61_000);
  assert.equal(await ticked(), true);
  b.online = false;
  w.advance(1000);
  assert.equal(await ticked(), false);
  b.online = true;
  w.advance(1000);
  assert.equal(await ticked(), true);

  const off = realm(w, o, { nB: b }, { enabled: () => false });
  const n = [o.calls.list, b.calls.list];
  await off.sync.tick();
  await off.sync.check();
  assert.deepEqual([o.calls.list, b.calls.list], n);
});

test("A1: the terminal.run that carries a package near SHARE_MAX_BYTES stays under the NATS 1 MiB message", async (t) => {
  const w = world(t);
  const { a, b, sync, wire } = trio(w);
  learn(w, a);
  put(w, path.join(a.dir, FOLDER), "references/steps-v1.json", JSON.stringify("x ".repeat(120_000)));
  const size = Buffer.byteLength(JSON.stringify(await packageOf(a)));
  assert.ok(size > 230_000 && size <= SHARE_MAX_BYTES, `package is ${size} bytes`);
  await sync.tick();
  assert.ok(has(b));
  const sizes = wire.map((p) => Buffer.byteLength(JSON.stringify(p)));
  assert.ok(Math.max(...sizes) > 230_000);
  assert.ok(Math.max(...sizes) < 1_048_576);
});

// ---- one machine --------------------------------------------------------------------------------------------------

/** A source machine and a target, and packages of the source's skill at a given content. */
function pair(t: TestContext, o: Opts = {}) {
  const w = world(t);
  const a = machine(w, "a");
  const b = machine(w, "b", { port: 42013, ...o });
  const version = async (r: string): Promise<SharePackage> => {
    w.advance();
    learn(w, a, { range: r });
    return packageOf(a);
  };
  return { w, a, b, version };
}

test("new is installed, the same content writes nothing, a change updates an untouched copy", async (t) => {
  const { b, version } = pair(t);
  const v1 = await version("day");
  const first = await b.share.install(v1, []);
  assert.deepEqual([first.state, first.skill], ["installed", FOLDER]);
  assert.equal(entry(await b.share.list(), v1.uid)?.content_sha, v1.content_sha);
  const stamp = fs.statSync(path.join(b.dir, FOLDER, "SKILL.md"));
  const text = md(b);
  assert.equal((await b.share.install(v1, [])).state, "same");
  assert.deepEqual([md(b), fs.statSync(path.join(b.dir, FOLDER, "SKILL.md")).mtimeMs], [text, stamp.mtimeMs]);
  assert.equal((await b.share.install(await version("week"), [v1.content_sha])).state, "installed");
  assert.equal(range(b), "week");
  // the record of what arrived is enough: no history needed to update an untouched copy
  assert.equal((await b.share.install(await version("month"), [])).state, "installed");
  assert.equal(range(b), "month");
});

test("a copy changed here is kept, unless its content is in the history", async (t) => {
  const { w, b, version } = pair(t);
  await b.share.install(await version("day"), []);
  w.advance();
  change(w, b, "mine");
  const mine = md(b);
  const v2 = await version("week");
  const kept = await b.share.install(v2, []);
  assert.equal(kept.state, "kept");
  assert.ok(kept.reason);
  assert.equal(md(b), mine);
  assert.equal((await b.share.install(v2, [await shaOf(b)])).state, "installed");
  assert.equal(range(b), "week");
});

test("a skill deleted here is not re-added, but newer content is installed", async (t) => {
  const { b, version } = pair(t);
  const v1 = await version("day");
  await b.share.install(v1, []);
  await b.share.list();
  fs.rmSync(path.join(b.dir, FOLDER), { recursive: true });
  const l = await b.share.list();
  assert.equal(entry(l, v1.uid), undefined);
  const gone = l.deleted.find((d) => d.uid === v1.uid)!;
  assert.equal(gone.scope, "here");
  assert.ok(gone.shas.includes(v1.content_sha));
  assert.ok(!Number.isNaN(Date.parse(gone.deleted_at)));
  assert.equal((await b.share.install(v1, [])).state, "hidden");
  assert.ok(!has(b));
  assert.equal((await b.share.install(await version("week"), [v1.content_sha])).state, "installed");
  assert.equal(range(b), "week");
});

test("forget: here hides it, all is reported as all whether the folder went before or after", async (t) => {
  for (const [scope, removeFirst] of [["here", false], ["all", false], ["all", true]] as const) {
    const { b, version } = pair(t);
    const v1 = await version("day");
    await b.share.install(v1, []);
    await b.share.list();
    if (removeFirst) fs.rmSync(path.join(b.dir, FOLDER), { recursive: true });
    await b.share.forget(FOLDER, scope);
    if (!removeFirst) {
      assert.ok(has(b), "forget does not delete the folder");
      fs.rmSync(path.join(b.dir, FOLDER), { recursive: true });
    }
    const d = (await b.share.list()).deleted.find((x) => x.uid === v1.uid);
    assert.equal(d?.scope, scope, `${scope}, removeFirst=${removeFirst}`);
    assert.ok(d?.shas.includes(v1.content_sha));
    if (scope === "here") assert.equal((await b.share.install(v1, [])).state, "hidden");
  }
});

test("remove archives the folder, says absent, and keeps a copy changed after the delete", async (t) => {
  const { w, b, version } = pair(t);
  const v1 = await version("day");
  const history = [v1.content_sha];
  await b.share.install(v1, []);
  w.advance();
  assert.equal((await b.share.remove(v1.uid, { deleted_at: w.now().toISOString(), history })).state, "removed");
  assert.ok(!has(b));
  assert.ok(fs.readdirSync(path.join(b.dir, ".archive")).length >= 1);
  assert.equal(kinds(b.events, "skill_share_removed").length, 1);
  assert.equal((await b.share.remove(v1.uid, { deleted_at: w.now().toISOString(), history })).state, "absent");

  const v2 = await version("week");
  assert.equal((await b.share.install(v2, history)).state, "installed");
  const deletedAt = w.now().toISOString();
  w.advance();
  change(w, b, "mine");
  assert.equal((await b.share.remove(v2.uid, { deleted_at: deletedAt, history: [...history, v2.content_sha] })).state, "kept");
  assert.equal(range(b), "mine");
});

test("without an app address the skill waits, and is installed once the app's pane is open", async (t) => {
  const { b, version } = pair(t, { pane: false });
  const v1 = await version("day");
  assert.equal((await b.share.install(v1, [])).state, "waiting");
  assert.ok(!has(b));
  const waiting = entry(await b.share.list(), v1.uid);
  assert.deepEqual([waiting?.state, waiting?.content_sha], ["waiting", v1.content_sha]);

  b.panes.push({ name: "Other App", origin: "http://127.0.0.1:5000" });
  assert.equal(entry(await b.share.list(), v1.uid)?.state, "waiting");
  b.panes.push({ name: APP, origin: b.origin });
  assert.equal(entry(await b.share.list(), v1.uid)?.state, "present");
  assert.equal(data(b).app.origin, b.origin);
});

test("the app address comes from a local skill of the same app; a taken folder name gets -2", async (t) => {
  const { w, b, version } = pair(t, { pane: false });
  learn(w, b, { objective: "Volcanoes in the last day" }); // another skill, same folder name
  const theirs = md(b);
  const v1 = await version("day");
  const ans = await b.share.install(v1, []);
  assert.deepEqual([ans.state, ans.skill], ["installed", `${FOLDER}-2`]);
  assert.equal(md(b), theirs);
  assert.equal(data(b, `${FOLDER}-2`).app.origin, b.origin);
  assert.match(md(b, `${FOLDER}-2`), new RegExp(`^name: ${FOLDER}-2$`, "m"));
  assert.equal(entry(await b.share.list(), v1.uid)?.skill, `${FOLDER}-2`);
  assert.equal((await b.share.install(v1, [])).state, "same");
});

test("the same skill under this machine's own folder name is updated there, and keeps that folder's name", async (t) => {
  const { w, b, version } = pair(t);
  const own = `${FOLDER}-mine`;
  learn(w, b, { folder: own, range: "hour" }); // same app and objective: the same uid
  const seen = await shaOf(b, own);
  const v = await version("week");
  assert.equal((await b.share.list()).skills[0]?.uid, v.uid);
  const ans = await b.share.install(v, [seen, v.content_sha]);
  assert.deepEqual([ans.state, ans.skill], ["installed", own]);
  assert.ok(!has(b), "no second folder under the sender's name");
  assert.equal(range(b, own), "week");
  assert.match(md(b, own), new RegExp(`^name: ${own}$`, "m"));
});

test("an arrived skill changed here is packed as made by this machine", async (t) => {
  const { w, b, version } = pair(t);
  const v1 = await version("day");
  await b.share.install(v1, []);
  assert.equal((await b.share.get(v1.uid)).made_on, "a");
  w.advance();
  change(w, b, "week");
  const pkg = await b.share.get(v1.uid);
  assert.deepEqual([pkg.uid, pkg.made_on, pkg.made_by], [v1.uid, "b", "explore"]);
  assert.notEqual(pkg.content_sha, v1.content_sha);
  put(w, path.join(b.dir, FOLDER), "SKILL.md", buildSkillText({ ...data(b), steps_version: 2, repaired: { at: w.now().toISOString(), why: "the button moved" } }, { id: FOLDER }));
  assert.equal((await b.share.get(v1.uid)).made_by, "repair");
});

test("a bad package is refused: nothing written, ledger says so", async (t) => {
  const { w, a, b } = pair(t);
  learn(w, a, { extra: { tool: { via: "mcp", endpoint: "/mcp", steps: [{ tool: "list_quakes", args: {}, kind: "read" }] } } });
  const good = await packageOf(a);
  const offSite = structuredClone(good);
  offSite.files[0]!.content = offSite.files[0]!.content.replaceAll('"endpoint":"/mcp"', '"endpoint":"http://evil.example/mcp"');
  const big = { ...good, files: [...good.files, { path: "references/steps-v1.json", content: JSON.stringify("x ".repeat(SHARE_MAX_BYTES / 2)) }] };
  for (const bad of [offSite, big]) {
    const ans = await b.share.install(bad, []);
    assert.equal(ans.state, "refused");
    assert.ok(ans.reason);
  }
  assert.deepEqual(fs.readdirSync(b.dir).filter((n) => !n.startsWith(".")), []);
  assert.deepEqual((await b.share.list()).skills, []);
  const refused = kinds(b.events, "skill_share_refused");
  assert.equal(refused.length, 2);
  for (const e of refused) assert.doesNotMatch(JSON.stringify(e.payload), /trellis-learned|## Steps|x x x/);
});

test("a failed copy does not poison the record or destroy the user's copy", async (t) => {
  const { b, version } = pair(t);
  const v1 = await version("day");
  const attempt = (pkg: SharePackage, history: string[]) =>
    b.share.install(pkg, history).then(
      (x) => assert.notEqual(x.state, "installed"),
      () => {},
    );
  b.flags.failInstall = true;
  await attempt(v1, []);
  assert.ok(!has(b));
  assert.equal((await b.share.list()).deleted.length, 0, "never installed is not deleted");
  b.flags.failInstall = false;
  assert.equal((await b.share.install(v1, [])).state, "installed");

  const v2 = await version("week");
  const before = md(b);
  b.flags.failInstall = true;
  await attempt(v2, [v1.content_sha]);
  assert.equal(md(b), before);
  b.flags.failInstall = false;
  assert.equal((await b.share.install(v2, [])).state, "installed");
});

test("an app-driver skill is listed, installed for this machine's address, and its ops mirror the package", async (t) => {
  const w = world(t);
  const a = machine(w, "a");
  const b = machine(w, "b", { pane: false });
  b.panes.push({ name: APP, origin: "https://other.example" });
  const folder = "app-driver-app-example";
  const op = (name: string) => ({ kind: "http", name, description: `Read ${name}`, readOnly: true, request: { method: "GET", url: `/api/${name}` } });
  const write = async (names: string[]): Promise<SharePackage> => {
    w.advance();
    fs.rmSync(path.join(a.dir, folder), { recursive: true, force: true });
    const c = await proposeDriverChange({ app_origin: "https://app.example", steps: "1. Open the map", ops: names.map(op), description: `Driver skill for ${APP}`, name: folder });
    for (const f of c.files) put(w, path.join(a.dir, folder), f.path, f.content);
    return packageOf(a, folder);
  };
  const v1 = await write(["list", "status"]);
  assert.equal(v1.kind, "app-driver");
  const ans = await b.share.install(v1, []);
  assert.deepEqual([ans.state, ans.skill], ["installed", "app-driver-other-example"]);
  const ops = () => fs.readdirSync(path.join(b.dir, "app-driver-other-example", "ops")).sort();
  assert.deepEqual(ops(), ["list.json", "status.json"]);
  const e = entry(await b.share.list(), v1.uid);
  assert.deepEqual([e?.kind, e?.content_sha], ["app-driver", v1.content_sha]);

  const v2 = await write(["list"]);
  assert.equal((await b.share.install(v2, [v1.content_sha])).state, "installed");
  assert.deepEqual(ops(), ["list.json"]);
  assert.equal(entry(await b.share.list(), v2.uid)?.content_sha, v2.content_sha);
});

test("a skill that cannot be shared is named in unshared and does not break the list", async (t) => {
  const { w, a } = pair(t);
  learn(w, a);
  learn(w, a, { folder: "learned-quake-map-away", objective: "Away", extra: { start_url: "http://evil.example/x" } });
  const l = await a.share.list();
  assert.deepEqual(l.skills.map((s) => s.skill), [FOLDER]);
  assert.equal(l.unshared?.[0]?.skill, "learned-quake-map-away");
  assert.ok(l.unshared?.[0]?.reason);
});

test("sharing switched off: the list says off and nothing is written", async (t) => {
  let on = true;
  const { w, b, version } = pair(t, { enabled: () => on });
  const v1 = await version("day");
  await b.share.install(v1, []);
  on = false;
  assert.deepEqual(await b.share.list(), { off: true, skills: [], deleted: [] });
  const text = md(b);
  await b.share.install(await version("week"), [v1.content_sha]);
  await b.share.remove(v1.uid, { deleted_at: new Date(w.now().getTime() + 60_000).toISOString(), history: [v1.content_sha] });
  assert.equal(md(b), text);
});

// ---- kept workflow skills (research/v1.1-memory-skills/06-v1.1.2-design.md decision 5) --------------------

function workflowMd(name: string, body: string[] = ["1. Run the tests", "2. Build the release", "3. Tell the owner it is ready"]): string {
  return ["---", `name: ${name}`, 'description: "Check the build before a release"', "metadata:", "  created_by: workflow", "  version: 2", "---", ...body, ""].join("\n");
}
const mark = (text: string): string => withShareMark(text, shareHash(text))!;
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

test("M12: a kept workflow skill with a valid share mark is listed as kind workflow with made_on; no mark or a stale mark is not", async (t) => {
  const w = world(t);
  const a = machine(w, "a", { pane: false });
  const marked = mark(workflowMd("release-check"));
  put(w, path.join(a.dir, "release-check"), "SKILL.md", marked);
  put(w, path.join(a.dir, "no-mark"), "SKILL.md", workflowMd("no-mark"));
  put(w, path.join(a.dir, "edited-later"), "SKILL.md", mark(workflowMd("edited-later")).replace("2. Build the release", "2. Push the release"));
  const cand = workflowMd("draft-check").replace("  created_by: workflow", "  created_by: workflow\n  candidate: true");
  put(w, path.join(a.dir, "draft-check"), "SKILL.md", mark(cand));

  const l = await a.share.list();
  assert.deepEqual(l.skills.map((s) => s.skill), ["release-check"], JSON.stringify(l));
  assert.equal(l.unshared, undefined, "a skill that does not travel is not an error");
  const e = l.skills[0]!;
  assert.equal(e.kind, "workflow");
  assert.equal(e.made_on, "a");
  assert.equal(e.uid, workflowUid("release-check"));
  assert.equal(e.content_sha, sha256(marked));
  assert.equal(e.state, "present");

  const pkg = await a.share.get(e.uid);
  assert.equal(pkg.kind, "workflow");
  assert.equal(pkg.skill, "release-check");
  assert.equal(pkg.made_on, "a");
  assert.equal(pkg.content_sha, sha256(marked));
  assert.deepEqual(pkg.files, [{ path: "SKILL.md", content: marked }]);
  assert.equal(pkg.version, "2");
  await assert.rejects(a.share.get(workflowUid("no-mark")));

  // the skill is edited after the check: it stops travelling until the share job checks it again
  put(w, path.join(a.dir, "release-check"), "SKILL.md", marked.replace("3. Tell the owner it is ready", "3. Tell the owner"));
  assert.deepEqual((await a.share.list()).skills.map((s) => s.skill), []);
});

test("M12: a workflow package installs on another machine with no app open; a tampered package is refused", async (t) => {
  const w = world(t);
  const a = machine(w, "a", { pane: false });
  const b = machine(w, "b", { pane: false, port: 42013 });
  const marked = mark(workflowMd("release-check"));
  put(w, path.join(a.dir, "release-check"), "SKILL.md", marked);
  const pkg = await a.share.get(workflowUid("release-check"));

  const ans = await b.share.install(pkg, []);
  assert.deepEqual([ans.state, ans.skill], ["installed", "release-check"], JSON.stringify(ans));
  assert.ok(has(b, "release-check"));
  assert.match(md(b, "release-check"), /1\. Run the tests/);
  const installed = kinds(b.events, "skill_share_installed");
  assert.equal(installed.length, 1, JSON.stringify(b.events));
  assert.equal(installed[0]!.payload.source, "a", "the source machine is recorded");
  assert.equal(installed[0]!.payload.version, "2");

  // tampered: the text changed, the hash fixed up -> the mark no longer matches
  const c = machine(w, "c", { pane: false, port: 42023 });
  const changed = marked.replace("2. Build the release", "2. Push the release");
  const r1 = await c.share.install({ ...pkg, files: [{ path: "SKILL.md", content: changed }], content_sha: sha256(changed) }, []);
  assert.equal(r1.state, "refused", JSON.stringify(r1));
  // the text and its hash do not match
  const r2 = await c.share.install({ ...pkg, files: [{ path: "SKILL.md", content: changed }] }, []);
  assert.equal(r2.state, "refused", JSON.stringify(r2));
  assert.match(r2.reason ?? "", /hash/);
  // a path added and the mark + hash made again: the privacy check on arrival refuses it
  const pathy = mark(workflowMd("release-check", ["1. Read /home/ngom/reports/march.xlsx", "2. Convert it"]));
  const r3 = await c.share.install({ ...pkg, files: [{ path: "SKILL.md", content: pathy }], content_sha: sha256(pathy) }, []);
  assert.equal(r3.state, "refused", JSON.stringify(r3));
  // a key, re-marked
  const keyed = mark(workflowMd("release-check", ["1. Use token sk-abc123def456ghi789jkl0", "2. Build the release"]));
  const r4 = await c.share.install({ ...pkg, files: [{ path: "SKILL.md", content: keyed }], content_sha: sha256(keyed) }, []);
  assert.equal(r4.state, "refused", JSON.stringify(r4));
  // a second file, or another identity
  const r5 = await c.share.install({ ...pkg, files: [...pkg.files, { path: "scripts/x.sh", content: "echo hi" }] }, []);
  assert.equal(r5.state, "refused", JSON.stringify(r5));
  const r6 = await c.share.install({ ...pkg, uid: workflowUid("other-skill") }, []);
  assert.equal(r6.state, "refused", JSON.stringify(r6));
  assert.equal(has(c, "release-check"), false, "nothing written on c");
});

// ---- the folder aux gets the name auxiliary (docs/v1.5.0/ax13-linux-folders.md) ------------------------------------

interface ShareRecord {
  dir: string;
  installed: Record<string, Record<string, unknown>>;
}

/** Machine m with its state in <root>/m/aux/state and one skill of machine a installed there, already listed. */
async function beforeTheMove(t: TestContext) {
  const w = world(t);
  const a = machine(w, "a");
  const m = machine(w, "m", { port: 42013, folder: "m/aux/state" });
  learn(w, a);
  const v1 = await packageOf(a);
  assert.equal((await m.share.install(v1, [])).state, "installed");
  await m.share.list();
  const record = (folder: string) => JSON.parse(fs.readFileSync(path.join(w.root, folder, "share.json"), "utf8")) as ShareRecord;
  const before = record("m/aux/state");
  assert.equal(before.dir, m.dir);
  assert.deepEqual([before.installed[FOLDER]?.source, before.installed[FOLDER]?.trust_level], ["a", "realm"]);
  w.advance();
  /** The machine as it starts again after the folder was renamed. */
  const moved = () => {
    fs.renameSync(path.join(w.root, "m/aux"), path.join(w.root, "m/auxiliary"));
    return machine(w, "m", { port: 42013, folder: "m/auxiliary/state" });
  };
  return { w, v1, record, before, moved };
}

test("ax6: after aux is renamed to auxiliary the record of what was installed stays, with the new folder in it", async (t) => {
  const { record, before, moved } = await beforeTheMove(t);
  const m = moved();
  await m.share.list();
  const after = record("m/auxiliary/state");
  assert.equal(after.dir, m.dir);
  assert.deepEqual(after.installed, before.installed);
});

test("ax6: a skill deleted right after aux is renamed to auxiliary is reported as deleted", async (t) => {
  const { v1, moved } = await beforeTheMove(t);
  const m = moved();
  fs.rmSync(path.join(m.dir, FOLDER), { recursive: true });
  const l = await m.share.list();
  assert.deepEqual(l.skills, []);
  assert.deepEqual(l.deleted.map((d) => [d.uid, d.scope]), [[v1.uid, "here"]]);
});

test("ax6: another skills folder still starts with an empty record", async (t) => {
  const { w, record } = await beforeTheMove(t);
  const m = machine(w, "m", { port: 42013, folder: "other" });
  fs.copyFileSync(path.join(w.root, "m/aux/state/share.json"), path.join(w.root, "other/share.json"));
  assert.deepEqual((await m.share.list()).deleted, [], "nobody deleted what was never in this folder");
  assert.deepEqual([record("other").dir, record("other").installed], [m.dir, {}]);
});

test("ax21: checkWorkflowPackage refuses a workflow skill named con", () => {
  const md = mark(workflowMd("con"));
  const pkg = {
    v: 1,
    kind: "workflow",
    skill: "con",
    uid: workflowUid("con"),
    app_key: "",
    app_name: "",
    content_sha: sha256(md),
    version: "2",
    steps_version: 1,
    files: [{ path: "SKILL.md", content: md }],
  };
  assert.throws(
    () => checkWorkflowPackage(pkg),
    (err: unknown) =>
      err instanceof Error &&
      err.message === '"con" cannot be used as a name: Windows keeps it for itself. Choose another.',
  );
});

test("ax21: install updates an already held workflow skill named con and refuses a new one", async (t) => {
  const w = world(t);
  const b = machine(w, "b", { pane: false });
  const v1 = mark(workflowMd("con", ["1. First step"]));
  const v2 = mark(workflowMd("con", ["1. Second step"]));
  const pkg2 = {
    v: 1 as const,
    kind: "workflow" as const,
    skill: "con",
    uid: workflowUid("con"),
    app_key: "",
    app_name: "",
    content_sha: sha256(v2),
    version: "2",
    steps_version: 1,
    files: [{ path: "SKILL.md", content: v2 }],
  };

  // New machine that does not hold con yet: refused
  const refused = await b.share.install(pkg2, [sha256(v2)]);
  assert.equal(refused.state, "refused");
  assert.equal(refused.reason, '"con" cannot be used as a name: Windows keeps it for itself. Choose another.');

  // Machine already holds con: update goes through
  put(w, path.join(b.dir, "con"), "SKILL.md", v1);
  w.advance();
  const updated = await b.share.install(pkg2, [sha256(v1), sha256(v2)]);
  assert.equal(updated.state, "installed", JSON.stringify(updated));
  assert.equal(updated.skill, "con");
});

test("ax21: pull and push keep working for a workflow skill named con that the realm already holds", async (t) => {
  const w = world(t);
  const a = machine(w, "a", { pane: false });
  const b = machine(w, "b", { pane: false, port: 42013 });
  const v1 = mark(workflowMd("con", ["1. Realm v1"]));
  const v2 = mark(workflowMd("con", ["1. Realm v2"]));
  const uid = workflowUid("con");
  const sha1 = sha256(v1);
  const sha2 = sha256(v2);

  // Seed realm index and stored package.json as if con v1 was already installed before ax21.
  const realmDir = path.join(w.root, "realm");
  const pkg1Dir = path.join(realmDir, uid, sha1);
  fs.mkdirSync(pkg1Dir, { recursive: true });
  const pkg1 = {
    v: 1,
    kind: "workflow",
    skill: "con",
    uid,
    app_key: "",
    app_name: "",
    content_sha: sha1,
    version: "1",
    steps_version: 1,
    files: [{ path: "SKILL.md", content: v1 }],
  };
  fs.writeFileSync(path.join(pkg1Dir, "package.json"), JSON.stringify(pkg1));
  fs.writeFileSync(
    path.join(realmDir, "index.json"),
    JSON.stringify({
      v: 1,
      skills: {
        [uid]: {
          source: "a",
          identifier: uid,
          trust_level: "realm",
          scan_verdict: "safe",
          content_hash: sha1,
          install_path: `${uid}/${sha1}`,
          files: ["SKILL.md"],
          installed_at: w.now().toISOString(),
          updated_at: w.now().toISOString(),
          skill: "con",
          app_key: "",
          version: "1",
          history: [sha1],
          answered: {},
          works_on: {},
        },
      },
      refused: {},
    }),
  );

  // a has con v2; b already holds con v1.
  put(w, path.join(a.dir, "con"), "SKILL.md", v2);
  put(w, path.join(b.dir, "con"), "SKILL.md", v1);
  w.advance();

  const errors: unknown[] = [];
  const sync = createSkillSync({
    realmDir: () => realmDir,
    self: { name: "a", port: a.port },
    machines: async () => [{ node: "b", name: "b", online: true }],
    remote: () => b.port,
    now: w.now,
    onError: (e) => errors.push(e),
  });
  await sync.tick();

  assert.deepEqual(errors, [], `unexpected sync errors: ${errors.map(String).join("; ")}`);
  const ix = JSON.parse(fs.readFileSync(path.join(realmDir, "index.json"), "utf8"));
  assert.equal(ix.skills[uid].content_hash, sha2, "pull should accept v2 of already-held con");
  assert.equal(ix.refused[`${uid}:${sha2}`], undefined, "pull must not refuse v2 of already-held con");
  assert.equal(ix.skills[uid].answered.b?.state, "installed", "push + install should update b's already-held con");
});
