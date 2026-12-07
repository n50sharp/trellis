// R134 SHARE-3 (docs/design/2026-12-06-r134-use-source-code.md 1.4-1.6): a skill that arrives from another machine. The real
// createLearnWiring over the real node share (createNodeSkillShare: real adopter and change check, real packages, temp dirs);
// only the app pane is fake. No network.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { packSkill, validatePackage, type ShareFile, type SharePackage } from "../../mission/src/learn/share_pack.ts";
import { buildSkillText, parseSkillText } from "../../mission/src/learn/skillfile.ts";
import type { LearnedSkillData, LearnStep } from "../../mission/src/learn/types.ts";
import { setNodeSkillShare } from "../../mission/src/plan/skills_sync.ts";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { RefStore, renderSnapshot, type SnapshotElementInput } from "../../pane/src/driver/snapshot.ts";
import { scanText } from "../../skills/src/scan.ts";
import { SHARED_SKILLS_ENV } from "../../skills/src/skills.ts";
import { createNodeSkillShare } from "./wire_changes_minion.ts";
import { createLearnWiring, type LearnPaneController } from "./wire_learn.ts";

const APP = "Quake Map";
const HERE = "http://127.0.0.1:42000";
const THERE = "http://127.0.0.1:41999";
const LINT = fs.readFileSync(new URL("../../../../core/internal/gate/defaults/lint.json", import.meta.url), "utf8");
const SKILL = "learned-quake-map-show-earthquakes";

const nap = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(what: string, ok: () => unknown, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await nap(10);
  }
}

// ---- the fake app ---------------------------------------------------------------------------------------------------

function fakeApp() {
  const state = { open: true, navFails: false, pane: "p1" };
  let panesOpened = 1;
  /** closed and opened again: like a real pane it comes back under a new id */
  const reopen = (): void => {
    state.pane = `p${++panesOpened}`;
    state.open = true;
  };
  const acts: Array<{ kind?: string; url?: string; text?: string; ref?: string }> = [];
  /** every MCP request the app got ("call:<tool>" for a tool call), and every other thing asked of the page */
  const sent: string[] = [];
  const scope = { paneId: "p1", leaseId: "l1", frameId: "main", documentGeneration: 1 };
  const store = new RefStore();
  const nodes: SnapshotElementInput[] = ["Flights", "Vessels"].map((name, i) => ({ backendDOMNodeId: i + 1, role: "button", name, box: { x: 10 + i * 70, y: 10, w: 60, h: 30 } }));
  const page = {
    send: async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
      if (method !== "Runtime.evaluate") return {};
      const q = /const q = (\{.*\});/.exec(String(params?.["expression"] ?? ""));
      if (!q) return { result: { value: null } };
      const req = JSON.parse(q[1]!) as { url: string; method: string; body?: string };
      if (new URL(req.url, HERE).pathname !== "/mcp" || req.method !== "POST") return { result: { value: { status: 404, text: "", headers: {} } } };
      const rpc = JSON.parse(req.body ?? "{}") as { method?: string; id?: number; params?: { name?: string } };
      sent.push(rpc.method === "tools/call" ? `call:${rpc.params?.name}` : String(rpc.method));
      const result = rpc.method === "tools/call" ? { content: [{ type: "text", text: JSON.stringify([{ id: "ANSWER-VALUE-5531", magnitude: 6.77 }]) }] } : {};
      return { result: { value: { status: 200, text: JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }), headers: {} } } };
    },
    on: (): (() => void) => () => undefined,
  };
  const actor = {
    driver: {
      snapshot: async () => {
        const minted = store.replace(scope, nodes);
        if (!minted.ok) throw new Error("no refs");
        return renderSnapshot({ url: `${HERE}/map`, title: APP, viewport: { w: 1280, h: 720 }, nodes, headings: [], text: "" }, minted.refs, scope);
      },
    },
    act: async (req: unknown): Promise<{ ok: boolean; result?: string; summary: string }> => {
      const r = req as (typeof acts)[number];
      acts.push(r);
      if (state.navFails && r.kind === "navigate") return { ok: false, result: "error", summary: "net::ERR_CONNECTION_REFUSED" };
      return { ok: true, result: "ok", summary: "done" };
    },
  };
  /** R142: the hidden pane a test run opens (Trellis's own browser), and every open and close asked */
  const hidden = { id: "", opened: [] as Array<Record<string, unknown>>, closed: [] as string[] };
  const ctl: LearnPaneController = {
    list: (agent) => [
      ...(!state.open || (agent && agent !== "coder") ? [] : [{ pane_id: state.pane, title: APP, app: HERE, agent_id: "coder", source: "owner_open_app", in_canvas: "main" }]),
      ...(hidden.id && !agent ? [{ pane_id: hidden.id, title: APP, app: HERE, agent_id: String(hidden.opened.at(-1)?.["agentId"] ?? "overlord"), source: "mission_task", in_canvas: "none" }] : []),
    ],
    get: (id) => ((state.open && id === state.pane) || (hidden.id && id === hidden.id) ? { app: HERE, actor, page } : undefined),
  };
  const navigations = (): number => acts.filter((a) => a.kind === "navigate").length;
  return { ctl, acts, sent, state, reopen, navigations, hidden };
}

/** R142: the owner's browser add-on with the app open in one attached tab; every look and act on it is counted. */
function fakeExt() {
  const state = { tabs: [] as Array<{ pane_id: string; url: string }> };
  const touched: string[] = [];
  const service = {
    isExtId: (id: string) => id.startsWith("x-"),
    list: () => state.tabs.map((t) => ({ ...t, title: APP, app: APP, in_canvas: "none" })),
    setLearnHandler: () => {},
    startWatchMe: async () => {},
    stopWatchMe: async () => {},
    startNetCapture: async () => {},
    stopNetCapture: async () => ({ seen: 0, dropped: {}, calls: [] }),
    snapshot: async () => {
      touched.push("snapshot");
      return { text: `Page: ${APP}`, url: `${HERE}/map`, title: APP };
    },
    act: async (_p: string, _as: string, req: Record<string, unknown>) => {
      touched.push(`act:${String(req["kind"])}`);
      return { ok: true, result: "ok", summary: "done" };
    },
  };
  return { service, state, touched };
}

// ---- this machine ---------------------------------------------------------------------------------------------------

function machine(
  t: TestContext,
  o: { gateLint?: string; ext?: ReturnType<typeof fakeExt>; canOpen?: boolean; /** the agent accounts this node has (default: overlord and coder) */ agents?: string[]; /** the node's default agent (what wire_services hands in) */ defaultAgent?: () => Promise<string | undefined> } = {},
) {
  const env = process.env[SHARED_SKILLS_ENV];
  delete process.env[SHARED_SKILLS_ENV];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "learn-arrival-"));
  const stateDir = path.join(root, "state");
  const configDir = path.join(root, "config");
  const skills = path.join(stateDir, "skills");
  fs.mkdirSync(skills, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  const app = fakeApp();
  if (o.canOpen) {
    app.ctl.open = async (params) => {
      // like core's validatePane -> findAgent (core/internal/proc/pane.go): a pane for an agent account that does not exist is refused
      if (!(o.agents ?? ["overlord", "coder"]).includes(String(params["agentId"]))) throw Object.assign(new Error(`proc: agent "${String(params["agentId"])}" does not exist`), { code: "E_NOT_FOUND" });
      app.hidden.opened.push(params);
      app.hidden.id = `h${app.hidden.opened.length}`;
      return { pane: { pane_id: app.hidden.id } };
    };
    app.ctl.close = async (id) => {
      app.hidden.closed.push(id);
      if (app.hidden.id === id) app.hidden.id = "";
    };
  }
  const events: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const append = async (e: unknown): Promise<unknown> => events.push(...(e as typeof events));
  const share = createNodeSkillShare({
    call: async (method) => (method === "gate.run" ? { run_id: "r1", kind: "t1", files: [{ name: "lint.json", content: o.gateLint ?? LINT }] } : { ok: true }),
    append,
    stateDir,
    configDir,
    machine: "here",
    panes: () => ({ list: () => (app.state.open ? [{ title: APP, app: HERE }] : []) }) as never,
  });
  setNodeSkillShare(share);
  const approvals = createRunApprovals();
  const w = createLearnWiring({ controller: app.ctl, browserExt: (o.ext?.service ?? null) as never, downloadWaitMs: 5, stateDir, append, settleMs: 0, approvals, mode: () => "advisor", machine: () => "here", closePollMs: 20, arrivalEveryMs: 20, ...(o.defaultAgent ? { defaultAgent: o.defaultAgent } : {}) })!;
  assert.ok(w);
  t.after(() => {
    w.close();
    setNodeSkillShare(null);
    if (env !== undefined) process.env[SHARED_SKILLS_ENV] = env;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const md = (skill = SKILL): string => fs.readFileSync(path.join(skills, skill, "SKILL.md"), "utf8");
  const data = (skill = SKILL): LearnedSkillData => parseSkillText({ id: skill, text: md(skill) })!.data;
  const entry = async (uid: string) => (await share.list()).skills.find((x) => x.uid === uid);
  const evidenceFile = (skill = SKILL): string => path.join(skills, skill, "references", "test-here.json");
  /** every file under the skills folder with its content, hidden folders too: "nothing was written" is a comparison of two of these */
  const tree = (): Record<string, string> => {
    const out: Record<string, string> = {};
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        const rel = path.relative(skills, p);
        if (e.isDirectory()) {
          if (e.name !== ".adopt-bak") out[`${rel}/`] = "";
          walk(p);
        } else out[rel] = fs.readFileSync(p, "utf8");
      }
    };
    walk(skills);
    return out;
  };
  /** a skill this machine learned itself and that works here */
  const localWorking = (button = "Flights"): void => {
    fs.mkdirSync(path.join(skills, SKILL), { recursive: true });
    fs.writeFileSync(path.join(skills, SKILL, "SKILL.md"), buildSkillText({ ...skillData(HERE, [click(button)]), test: { status: "working", at: "2026-12-01T00:00:00.000Z" } }, { id: SKILL }));
  };
  return { app, share, w, approvals, events, skills, stateDir, md, data, entry, evidenceFile, tree, localWorking };
}

// ---- a skill packed on another machine ------------------------------------------------------------------------------

const click = (name: string): LearnStep => ({ kind: "click", target: { role: "button", name } });

function skillData(origin: string, steps: LearnStep[], extra: Partial<LearnedSkillData> = {}): LearnedSkillData {
  return {
    v: 1,
    app: { name: APP, origin },
    name: "show earthquakes",
    start_url: `${origin}/map`,
    steps,
    goal: { text: "show earthquakes", objective: "Earthquakes in the last day" },
    inputs: [],
    ...extra,
  };
}

async function remote(data: LearnedSkillData, o: { skill?: string; refs?: ShareFile[] } = {}): Promise<SharePackage> {
  const skill = o.skill ?? SKILL;
  return packSkill({ skill, files: [{ path: "SKILL.md", content: buildSkillText(data, { id: skill }) }, ...(o.refs ?? [])], madeOn: "there", madeBy: "explore" });
}
const clicks = (button: string, extra: Partial<LearnedSkillData> = {}): Promise<SharePackage> => remote(skillData(THERE, [click(button)], extra));

const commandData = (kind: "read" | "change", tool: string): LearnedSkillData =>
  skillData(THERE, [], { tool: { via: "mcp", endpoint: "/mcp", steps: [{ tool, args: { region: "zz-arg-value-91" }, kind }], fields: ["id", "magnitude"] } });

/** The version this machine has and the version that arrives. */
async function conflict(m: ReturnType<typeof machine>, theirs: SharePackage) {
  const mine = (await m.entry(theirs.uid))!;
  assert.ok(mine, "the local skill and the arriving one are the same skill");
  assert.notEqual(mine.content_sha, theirs.content_sha);
  return { localSha: mine.content_sha, history: [mine.content_sha, theirs.content_sha] };
}

// ---- a) this machine's own test of what arrived ----------------------------------------------------------------------

test("an arrived skill gets one test run here and its own status in SKILL.md, in the share list and in references/", async (t) => {
  const m = machine(t);
  // "working" on the other machine says nothing about this one: here the button is not there
  const pkg = await clicks("Not Here", { test: { status: "working", at: "2026-12-01T00:00:00.000Z" } });
  assert.deepEqual(await m.share.install(pkg, [pkg.content_sha]), { state: "installed", skill: SKILL });

  await until("the evidence of the test run", () => fs.existsSync(m.evidenceFile()));
  assert.equal(m.data().test?.status, "not_working");
  assert.match(m.data().test!.reason!, /Not Here/);
  assert.equal((await m.entry(pkg.uid))!.status, "not_working");
  assert.equal(m.app.navigations(), 1);

  // closing and opening the app again does not run it a second time
  m.app.reopen();
  await nap(150);
  assert.equal(m.app.navigations(), 1);
});

test("an arrived click skill that works is marked working; the evidence names the machine and the way", async (t) => {
  const m = machine(t);
  const pkg = await clicks("Flights");
  await m.share.install(pkg, [pkg.content_sha]);
  await until("the evidence of the test run", () => fs.existsSync(m.evidenceFile()));
  assert.equal(m.data().test?.status, "working");
  assert.equal((await m.entry(pkg.uid))!.status, "working");
  const doc = JSON.parse(fs.readFileSync(m.evidenceFile(), "utf8")) as Record<string, unknown>;
  assert.deepEqual([doc["machine"], doc["way"], doc["status"]], ["here", "clicks", "working"]);
  assert.equal(m.app.acts.filter((a) => a.kind === "click").length, 1);
  assert.equal(m.events.filter((e) => e.kind === "skill_share_test").length, 1);
});

test("an arrived read command is run once; references/test-<machine>.json holds field and argument names, never a value", async (t) => {
  const m = machine(t);
  const pkg = await remote(commandData("read", "list_quakes"));
  await m.share.install(pkg, [pkg.content_sha]);
  await until("the evidence of the test run", () => fs.existsSync(m.evidenceFile()));
  assert.equal(m.data().test?.status, "working", m.data().test?.reason);
  assert.deepEqual(m.app.sent.filter((s) => s.startsWith("call:")), ["call:list_quakes"]);
  const text = fs.readFileSync(m.evidenceFile(), "utf8");
  const doc = JSON.parse(text) as Record<string, unknown>;
  assert.deepEqual(doc["tool"], ["list_quakes"]);
  assert.deepEqual(doc["args"], [["region"]]);
  assert.deepEqual(doc["fields"], ["id", "magnitude"]);
  assert.doesNotMatch(text, /ANSWER-VALUE-5531|6\.77|zz-arg-value-91/);
});

test("with the app's pane closed an arrived skill says 'untested here: app not open' and is tried when the app opens", async (t) => {
  const m = machine(t);
  await m.share.list(); // the app's address was seen here once
  m.app.state.open = false;
  const pkg = await clicks("Flights");
  assert.equal((await m.share.install(pkg, [pkg.content_sha])).state, "installed");

  await until("the app-not-open reason", () => m.data().test?.reason === "untested here: app not open");
  await nap(100);
  assert.deepEqual(m.data().test, { status: "untested", reason: "untested here: app not open" });
  assert.equal((await m.entry(pkg.uid))!.status, "untested");
  assert.deepEqual(m.app.acts, []);
  assert.equal(fs.existsSync(m.evidenceFile()), false);

  m.app.state.open = true;
  await until("the test run", () => fs.existsSync(m.evidenceFile()));
  assert.equal(m.data().test?.status, "working");
});

test("a skill waiting because its app was never opened is installed and tried when the app opens", async (t) => {
  const m = machine(t);
  m.app.state.open = false;
  const pkg = await clicks("Flights");
  assert.equal((await m.share.install(pkg, [pkg.content_sha])).state, "waiting");
  const [waiting] = (await m.share.list()).skills as Array<{ state: string; title?: string; made_on?: string }>;
  assert.deepEqual([waiting!.state, waiting!.title, waiting!.made_on], ["waiting", "Quake Map: show earthquakes", "there"]);

  m.app.state.open = true;
  await until("the install and test run", () => fs.existsSync(m.evidenceFile()));
  assert.equal(m.data().test?.status, "working");
});

test("an app that is open but does not answer: untested here, and tried again when the open panes change", async (t) => {
  const m = machine(t);
  m.app.state.navFails = true;
  const pkg = await clicks("Flights");
  await m.share.install(pkg, [pkg.content_sha]);
  await until("the app-not-open reason", () => m.data().test?.reason === "untested here: app not open");
  await nap(100);
  assert.equal(m.app.navigations(), 1, "it is not asked again and again while nothing changed");

  m.app.state.navFails = false;
  m.app.reopen();
  await until("the test run", () => fs.existsSync(m.evidenceFile()));
  assert.equal(m.data().test?.status, "working");
});

test("an arrived command that changes something is never run: no tool call, no pane action, no approval asked", async (t) => {
  const m = machine(t);
  const pkg = await remote(commandData("change", "wipe_cache"));
  assert.equal((await m.share.install(pkg, [pkg.content_sha])).state, "installed");
  await until("the 'may change data' note", () => /may change data/.test(m.data().test?.reason ?? ""));
  m.app.reopen();
  await nap(150);
  assert.equal(m.data().test?.status, "untested");
  assert.deepEqual(m.app.sent, []);
  assert.deepEqual(m.app.acts, []);
  assert.deepEqual(m.approvals.pending(), []);
});

// ---- b) a newer version of a skill that works here --------------------------------------------------------------------

test("working local copy + a shared version that fails here: 'kept', the file is unchanged and the reason says what differs", async (t) => {
  const m = machine(t);
  m.localWorking();
  const pkg = await clicks("Not Here");
  const { localSha, history } = await conflict(m, pkg);
  const before = m.md();

  const answer = await m.share.install(pkg, history);
  assert.equal(answer.state, "kept");
  assert.equal(m.md(), before);

  await until("the failed staged run", async () => /failed here/.test((await m.entry(pkg.uid))?.reason ?? ""));
  const e = (await m.entry(pkg.uid))!;
  assert.match(e.reason!, /^kept local version, the shared one failed here:/);
  assert.match(e.reason!, /Not Here/);
  assert.match(e.reason!, /\(it differs in its steps\)$/);
  assert.deepEqual([e.content_sha, e.status], [localSha, "working"]);
  assert.equal(m.md(), before, "the staged run writes nothing into the local skill");
  assert.equal(fs.existsSync(m.evidenceFile()), false);
  assert.deepEqual(fs.readdirSync(m.skills).filter((n) => !n.startsWith(".")), [SKILL]);
  assert.ok(m.events.some((x) => x.kind === "skill_share_test" && x.payload["kept_local"] === true));

  // it is not tried again and again
  const navs = m.app.navigations();
  m.app.reopen();
  await nap(150);
  assert.equal(m.app.navigations(), navs);
});

test("working local copy + a shared version that passes here: it is installed, tested as working", async (t) => {
  const m = machine(t);
  m.localWorking();
  const pkg = await clicks("Vessels");
  const { history } = await conflict(m, pkg);
  assert.equal((await m.share.install(pkg, history)).state, "kept");

  await until("the install after the staged run", () => fs.existsSync(m.evidenceFile()));
  assert.deepEqual(m.data().steps, [click("Vessels")]);
  assert.equal(m.data().test?.status, "working");
  const e = (await m.entry(pkg.uid))!;
  assert.deepEqual([e.content_sha, e.status, e.reason], [pkg.content_sha, "working", undefined]);
  assert.equal(m.app.navigations(), 1, "the staged run is the one test run");
});

test("working local copy, app not open: the shared version stays held, the local file unchanged, until the app opens", async (t) => {
  const m = machine(t);
  m.localWorking();
  const pkg = await clicks("Vessels");
  const { localSha, history } = await conflict(m, pkg);
  m.app.state.open = false;
  const before = m.md();
  assert.equal((await m.share.install(pkg, history)).state, "kept");

  await until("the not-tested-yet reason", async () => /not tested here yet: app not open/.test((await m.entry(pkg.uid))?.reason ?? ""));
  await nap(100);
  assert.equal(m.md(), before);
  assert.equal((await m.entry(pkg.uid))!.content_sha, localSha);
  assert.deepEqual(m.app.acts, []);

  m.app.state.open = true;
  await until("the install after the staged run", () => fs.existsSync(m.evidenceFile()));
  assert.equal((await m.entry(pkg.uid))!.content_sha, pkg.content_sha);
});

test("working local copy + a shared version that changes something: never run, the local copy is kept and says why", async (t) => {
  const m = machine(t);
  m.localWorking();
  const pkg = await remote(commandData("change", "wipe_cache"));
  const { localSha, history } = await conflict(m, pkg);
  const before = m.md();
  assert.equal((await m.share.install(pkg, history)).state, "kept");

  await until("the kept reason", async () => /changes something/.test((await m.entry(pkg.uid))?.reason ?? ""));
  await nap(100);
  assert.match((await m.entry(pkg.uid))!.reason!, /^kept local version, the shared one changes something in the app, so it was not run here/);
  assert.equal(m.md(), before);
  assert.equal((await m.entry(pkg.uid))!.content_sha, localSha);
  assert.deepEqual([m.app.sent, m.app.acts, m.approvals.pending()], [[], [], []]);
});

test("a pinned local skill is never replaced by a shared one (Hermes test_skill_lock)", async (t) => {
  const m = machine(t);
  m.localWorking();
  fs.writeFileSync(path.join(m.skills, ".pinned"), `${SKILL}\n`);
  const pkg = await clicks("Vessels");
  const { localSha, history } = await conflict(m, pkg);
  const before = m.md();

  const answer = await m.share.install(pkg, history);
  assert.deepEqual([answer.state, answer.reason], ["kept", "this machine's copy is pinned"]);
  await nap(150);
  assert.equal(m.md(), before);
  assert.equal((await m.entry(pkg.uid))!.content_sha, localSha);
});

test("a skill pinned while the shared version was held is still not replaced", async (t) => {
  const m = machine(t);
  m.localWorking();
  const pkg = await clicks("Vessels");
  const { localSha, history } = await conflict(m, pkg);
  m.app.state.open = false;
  await m.share.install(pkg, history);
  fs.writeFileSync(path.join(m.skills, ".pinned"), `${SKILL}\n`);
  const before = m.md();

  m.app.state.open = true;
  await until("the staged run", () => m.app.navigations() >= 1);
  await nap(150);
  assert.equal(m.md(), before);
  assert.equal((await m.entry(pkg.uid))!.content_sha, localSha);
});

// ---- c) a refused or bad package ---------------------------------------------------------------------------------------

const KEY_REF: ShareFile = { path: "references/steps-v1.json", content: '{"note":"-----BEGIN RSA PRIVATE KEY-----"}\n' };
const DANGEROUS: Array<[string, () => Promise<SharePackage>, RegExp]> = [
  ["a private key header", () => remote(skillData(THERE, [click("Flights")]), { refs: [KEY_REF] }), /^the safety check refused it: holds a private key \(references\/steps-v1\.json line 1\)$/],
  ["/etc/passwd", () => clicks("Flights", { goal: { text: "read /etc/passwd", objective: "Earthquakes in the last day" } }), /^the safety check refused it: names the system password files \(SKILL\.md line \d+\)$/],
];

for (const [what, make, reason] of DANGEROUS) {
  test(`a package holding ${what} is refused for the finding, nothing is written, the ledger says skill_share_refused`, async (t) => {
    const m = machine(t);
    const pkg = await make();
    // the older checks alone let it through
    await validatePackage(pkg);
    for (const f of pkg.files) assert.deepEqual(scanText(f.content), { ok: true });
    const before = m.tree();

    const answer = await m.share.install(pkg, [pkg.content_sha]);
    assert.equal(answer.state, "refused");
    assert.match(answer.reason!, reason);
    await nap(100);
    assert.deepEqual(m.tree(), before);
    assert.deepEqual((await m.share.list()).skills, []);
    assert.deepEqual(m.app.acts, []);
    const refused = m.events.filter((e) => e.kind === "skill_share_refused");
    assert.equal(refused.length, 1);
    assert.deepEqual([refused[0]!.payload["skill"], refused[0]!.payload["content_hash"], refused[0]!.payload["extra"]], [SKILL, pkg.content_sha, answer.reason]);
  });
}

test("a refused update leaves the working local skill as it is and holds nothing", async (t) => {
  const m = machine(t);
  m.localWorking();
  const pkg = await remote(skillData(THERE, [click("Vessels")]), { refs: [KEY_REF] });
  const { history } = await conflict(m, pkg);
  const before = m.tree();
  assert.equal((await m.share.install(pkg, history)).state, "refused");
  await nap(100);
  assert.deepEqual(m.tree(), before);
  assert.equal((await m.entry(pkg.uid))!.reason, undefined);
  assert.deepEqual(m.app.acts, []);
});

test("a refused package for an app that is not open is refused, not kept waiting", async (t) => {
  const m = machine(t);
  m.app.state.open = false;
  const pkg = await remote(skillData(THERE, [click("Flights")]), { refs: [KEY_REF] });
  assert.equal((await m.share.install(pkg, [pkg.content_sha])).state, "refused");
  assert.deepEqual((await m.share.list()).skills, []);
});

test("a tampered package or one with a file outside the folder leaves no half folder (Hermes install isolation)", async (t) => {
  const m = machine(t);
  const good = await clicks("Flights");
  const bad: SharePackage[] = [
    { ...good, content_sha: "0".repeat(64) },
    { ...good, files: [...good.files, { path: "../outside.txt", content: "x" }] },
    { ...good, files: [...good.files, { path: "scripts/run.sh", content: "echo hi" }] },
  ];
  const before = m.tree();
  for (const pkg of bad) assert.equal((await m.share.install(pkg, [pkg.content_sha])).state, "refused");
  assert.deepEqual(m.tree(), before);
  assert.equal(fs.existsSync(path.join(m.stateDir, "outside.txt")), false);
  assert.equal(m.events.filter((e) => e.kind === "skill_share_refused").length, bad.length);
});

test("a package the change check refuses at install leaves no half folder", async (t) => {
  const m = machine(t, { gateLint: JSON.stringify({ name_re: "^[a-z0-9][a-z0-9-]{0,63}$", max_bytes: 10, required_frontmatter: ["name", "description"] }) });
  const pkg = await clicks("Flights");
  const answer = await m.share.install(pkg, [pkg.content_sha]);
  assert.equal(answer.state, "refused", answer.reason);
  assert.deepEqual(fs.readdirSync(m.skills).filter((n) => !n.startsWith(".")), []);
  assert.deepEqual((await m.share.list()).skills, []);
});

// ---- d) R142: the app open here only as the owner's attached tab ---------------------------------------------------------

/** The app's MCP endpoint as this machine's own fetch reaches it (a command through the owner's tab is sent from here, no cookies). */
function fakeAppFetch(t: TestContext): string[] {
  const sent: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string | URL, init?: RequestInit) => {
    assert.equal(new URL(String(url)).origin, HERE);
    const rpc = JSON.parse(String(init?.body ?? "{}")) as { method?: string; id?: number; params?: { name?: string } };
    sent.push(rpc.method === "tools/call" ? `call:${rpc.params?.name}` : String(rpc.method));
    const result = rpc.method === "tools/call" ? { content: [{ type: "text", text: JSON.stringify([{ id: "q1", magnitude: 6.77 }]) }] } : {};
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }), { status: 200, headers: { "content-type": "application/json" } });
  });
  return sent;
}

test("R142: a read-only command arrives while the app is only the owner's tab: tested through the tab, the page is not touched", async (t) => {
  const sent = fakeAppFetch(t);
  const ext = fakeExt();
  const m = machine(t, { ext });
  await m.share.list(); // the app's address was seen here once
  m.app.state.open = false; // no Kheira pane of the app
  ext.state.tabs = [{ pane_id: "x-1", url: `${HERE}/map` }];
  const pkg = await remote(commandData("read", "list_quakes"));
  assert.equal((await m.share.install(pkg, [pkg.content_sha])).state, "installed");

  await until("the evidence of the test run", () => fs.existsSync(m.evidenceFile()));
  assert.equal(m.data().test?.status, "working", m.data().test?.reason ?? "");
  assert.ok(m.data().test?.at, "a real test run, no longer 'untested here: app not open'");
  assert.deepEqual(sent.filter((x) => x.startsWith("call:")), ["call:list_quakes"]);
  assert.deepEqual(ext.touched, [], "the owner's tab was neither looked at nor clicked nor navigated");
  assert.deepEqual([m.app.acts, m.app.hidden.opened], [[], []]);
  const doc = JSON.parse(fs.readFileSync(m.evidenceFile(), "utf8")) as Record<string, unknown>;
  assert.deepEqual([doc["way"], doc["where"], doc["status"]], ["command", "tab", "working"]);
});

test("R142: an arrival that waited 'untested here: app not open' is tried as soon as the owner attaches a tab of the app", async (t) => {
  fakeAppFetch(t);
  const ext = fakeExt();
  const m = machine(t, { ext });
  await m.share.list();
  m.app.state.open = false;
  const pkg = await remote(commandData("read", "list_quakes"));
  await m.share.install(pkg, [pkg.content_sha]);
  await until("the app-not-open reason", () => m.data().test?.reason === "untested here: app not open");
  await nap(100);
  assert.equal(m.data().test?.status, "untested");

  ext.state.tabs = [{ pane_id: "x-7", url: `${HERE}/` }];
  await until("the test run through the tab", () => fs.existsSync(m.evidenceFile()));
  assert.equal(m.data().test?.status, "working", m.data().test?.reason ?? "");
  assert.deepEqual(ext.touched, []);
});

test("R142: an arrived click skill while the app is only the owner's tab: a hidden Kheira pane is opened for the run and closed after", async (t) => {
  const ext = fakeExt();
  const m = machine(t, { ext, canOpen: true });
  await m.share.list();
  m.app.state.open = false;
  ext.state.tabs = [{ pane_id: "x-1", url: `${HERE}/map` }];
  const pkg = await clicks("Flights");
  await m.share.install(pkg, [pkg.content_sha]);

  await until("the evidence of the test run", () => fs.existsSync(m.evidenceFile()));
  assert.equal(m.data().test?.status, "working", m.data().test?.reason ?? "");
  assert.equal(m.app.hidden.opened.length, 1);
  const open = m.app.hidden.opened[0]!;
  // v1.0.12 (card t_13f3b8df item 7): opened on an agent that exists (core refuses "kheira-skill-test"); the test identity is in the stamp
  assert.deepEqual([open["url"], open["trellisOnly"], open["agentId"]], [`${HERE}/map`, true, "overlord"]);
  assert.equal((open["stamp"] as Record<string, string>)["opened_by"], "kheira-skill-test");
  assert.notEqual((open["stamp"] as Record<string, string>)["source"], "owner_open_app", "not shown as a pane the owner opened");
  assert.deepEqual(m.app.hidden.closed, ["h1"], "closed right after the run");
  assert.equal(m.app.acts.filter((a) => a.kind === "click").length, 1, "the click ran in the hidden pane");
  assert.deepEqual(ext.touched, [], "the owner's tab was not used");
  const doc = JSON.parse(fs.readFileSync(m.evidenceFile(), "utf8")) as Record<string, unknown>;
  assert.equal(doc["where"], "hidden pane");

  // one run: opening and closing its own pane does not start another
  await nap(150);
  assert.equal(m.app.hidden.opened.length, 1);
});

test("R142: a click skill with no Kheira pane and no tab of its app still waits (nothing is opened)", async (t) => {
  const ext = fakeExt();
  const m = machine(t, { ext, canOpen: true });
  await m.share.list();
  m.app.state.open = false;
  const pkg = await clicks("Flights");
  await m.share.install(pkg, [pkg.content_sha]);
  await until("the app-not-open reason", () => m.data().test?.reason === "untested here: app not open");
  await nap(100);
  assert.deepEqual([m.app.hidden.opened, m.app.acts, ext.touched], [[], [], []]);
});

test("R142: a hidden pane that does not open leaves 'untested here: app not open' and is not asked again until the open apps change", async (t) => {
  const ext = fakeExt();
  const m = machine(t, { ext, canOpen: true });
  let asked = 0;
  m.app.ctl.open = async () => {
    asked++;
    throw Object.assign(new Error("unreachable"), { paneId: "h-dead" });
  };
  await m.share.list();
  m.app.state.open = false;
  ext.state.tabs = [{ pane_id: "x-1", url: `${HERE}/map` }];
  const pkg = await clicks("Flights");
  await m.share.install(pkg, [pkg.content_sha]);
  await until("the app-not-open reason", () => m.data().test?.reason === "untested here: app not open" && asked === 1);
  await nap(150);
  assert.equal(asked, 1);
  assert.deepEqual(m.app.hidden.closed, ["h-dead"], "the pane an unreachable address left open is closed");
  assert.deepEqual(ext.touched, []);
});

// R150: on a minion the only agent is e.g. "coder" ("overlord" is not an account there): core refuses a pane for an agent that does not exist
// (E_NOT_FOUND), so the hidden test pane fell back to "overlord", never opened, and every shared click skill stayed 'untested here: app not open'.
const withTab = async (m: ReturnType<typeof machine>, ext: ReturnType<typeof fakeExt>) => {
  await m.share.list();
  m.app.state.open = false; // no Kheira pane of the app is open here
  ext.state.tabs = [{ pane_id: "x-1", url: `${HERE}/map` }];
};

test("R150: on a minion whose only agent is 'coder' and with no pane open, an arrived click skill gets its hidden test pane for 'coder' and is tested", async (t) => {
  const ext = fakeExt();
  const m = machine(t, { ext, canOpen: true, agents: ["coder"], defaultAgent: async () => "coder" });
  await withTab(m, ext);
  const pkg = await clicks("Flights");
  await m.share.install(pkg, [pkg.content_sha]);

  await until("the evidence of the test run", () => fs.existsSync(m.evidenceFile()));
  assert.equal(m.data().test?.status, "working", m.data().test?.reason ?? "");
  assert.deepEqual(m.app.hidden.opened.map((o) => o["agentId"]), ["coder"]);
  assert.deepEqual(m.app.hidden.closed, ["h1"], "closed right after the run");
  assert.equal((JSON.parse(fs.readFileSync(m.evidenceFile(), "utf8")) as Record<string, unknown>)["where"], "hidden pane");
});

test("R150: an arrived skill with clicks and a read command needs a pane, not only the tab: its hidden pane goes to 'coder' too", async (t) => {
  const ext = fakeExt();
  const m = machine(t, { ext, canOpen: true, agents: ["coder"], defaultAgent: async () => "coder" });
  await withTab(m, ext);
  // a skill with both clicks and a read command: it needs a pane, not only the tab
  const pkg = await remote(skillData(THERE, [click("Flights")], { tool: { via: "mcp", endpoint: "/mcp", steps: [{ tool: "list_quakes", args: {}, kind: "read" }], fields: ["id"] } }));
  await m.share.install(pkg, [pkg.content_sha]);
  await until("the evidence of the test run", () => fs.existsSync(m.evidenceFile()));
  assert.notEqual(m.data().test?.reason, "untested here: app not open");
  assert.deepEqual(m.app.hidden.opened.map((o) => o["agentId"]), ["coder"]);
});

test("R150: an agent that already holds a pane here is still the one the hidden pane goes to", async (t) => {
  const ext = fakeExt();
  const m = machine(t, { ext, canOpen: true, agents: ["coder", "ops"], defaultAgent: async () => "coder" });
  await withTab(m, ext);
  const list = m.app.ctl.list;
  m.app.ctl.list = (agent) => [...list(agent), ...(agent ? [] : [{ pane_id: "q9", title: "Other", app: "http://127.0.0.1:49999", agent_id: "ops", source: "mission_task", in_canvas: "none" }])];
  const pkg = await clicks("Flights");
  await m.share.install(pkg, [pkg.content_sha]);
  await until("the evidence of the test run", () => fs.existsSync(m.evidenceFile()));
  assert.deepEqual(m.app.hidden.opened.map((o) => o["agentId"]), ["ops"]);
});

test("R150: on the overlord node 'overlord' is still the agent of the hidden test pane", async (t) => {
  const ext = fakeExt();
  const m = machine(t, { ext, canOpen: true, agents: ["overlord"], defaultAgent: async () => "overlord" });
  await withTab(m, ext);
  const pkg = await clicks("Flights");
  await m.share.install(pkg, [pkg.content_sha]);
  await until("the evidence of the test run", () => fs.existsSync(m.evidenceFile()));
  assert.equal(m.data().test?.status, "working", m.data().test?.reason ?? "");
  assert.deepEqual(m.app.hidden.opened.map((o) => o["agentId"]), ["overlord"]);
});

test("R150: a minion that has no default agent to give still tries 'overlord' (as before) and says 'app not open' when core refuses", async (t) => {
  const ext = fakeExt();
  const m = machine(t, { ext, canOpen: true, agents: ["coder"], defaultAgent: async () => undefined });
  let asked = 0;
  const open = m.app.ctl.open!;
  m.app.ctl.open = async (p) => {
    asked++;
    return open(p);
  };
  await withTab(m, ext);
  const pkg = await clicks("Flights");
  await m.share.install(pkg, [pkg.content_sha]);
  await until("the app-not-open reason", () => m.data().test?.reason === "untested here: app not open" && asked === 1);
});
