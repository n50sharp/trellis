// See docs/design/2026-12-06-r134-use-source-code.md 1.3-1.6. Delete (this machine / every machine) and the skills
// list over HTTP. Real handleLearnHttp and LearnService on a 127.0.0.1 server; two machines joined by the real wireUiOverlord and
// wireUiMinion over fake core ports (the harness of aux-node/src/wire_ui_skills_share.test.ts), real temp dirs. No network.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import type { FleetDelivery } from "../../../aux-node/src/fleet.ts";
import { createLearnWiring, learnStorePort, type LearnPaneController } from "../../../aux-node/src/wire_learn.ts";
import { wireUiMinion } from "../../../aux-node/src/wire_ui_minion.ts";
import { wireUiOverlord } from "../../../aux-node/src/wire_ui_overlord.ts";
import { RefStore, renderSnapshot, type SnapshotElementInput } from "../../../pane/src/driver/snapshot.ts";
import { SHARED_SKILLS_ENV } from "../../../skills/src/skills.ts";
import { nodeSkillShare, setNodeSkillShare, type SkillShare } from "../plan/skills_sync.ts";
import { handleLearnHttp } from "./http.ts";
import { LearnService } from "./service.ts";
import { packSkill } from "./share_pack.ts";
import { buildSkillText, parseSkillText } from "./skillfile.ts";
import type { LearnedSkillData } from "./types.ts";

const APP = "Quake Map";
const LINT = fs.readFileSync(new URL("../../../../../core/internal/gate/defaults/lint.json", import.meta.url), "utf8");
const OVER = "n_over";
const MIN = "n_min";
const QUAKES = "learned-quake-map-show-earthquakes";

const nap = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(what: string, ok: () => unknown, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await nap(10);
  }
}

// ---- two machines ---------------------------------------------------------------------------------------------------

type Sub = (d: FleetDelivery) => void;
type Ledger = { kind: string; payload: Record<string, unknown> };

function fakePort(onSend: (kind: string, payload: unknown, to: string | undefined) => void) {
  const subs: Array<{ kinds: string[]; cb: Sub }> = [];
  const events: Ledger[] = [];
  const port = {
    async call(method: string, params?: { kind?: string; to?: string; payload?: unknown }): Promise<unknown> {
      if (method === "fleet.send") {
        const payload = JSON.parse(JSON.stringify(params!.payload)) as unknown;
        setImmediate(() => onSend(params!.kind!, payload, params!.to));
        return {};
      }
      if (method === "gate.run") return { run_id: "r1", kind: "t1", files: [{ name: "lint.json", content: LINT }] };
      if (method === "gate.report") return { ok: true };
      if (method === "core.hello") return { node_id: OVER };
      return {};
    },
    subscribe(kinds: string[], cb: Sub) {
      const sub = { kinds, cb };
      subs.push(sub);
      return () => void subs.splice(subs.indexOf(sub), 1);
    },
    async ledgerAppend(e: Ledger[]) {
      events.push(...e);
      return e.map((_, i) => ({ event_id: `e${i}`, seq: i + 1, hash: "h" }));
    },
    async ledgerRead() { return []; },
    async ledgerReadImported() { return []; },
    async reply() {},
  };
  const deliver = (kind: string, payload: unknown, from: string): void => {
    for (const s of [...subs]) if (s.kinds.includes(kind)) s.cb({ from, envelope: { kind, payload, sender: from } } as unknown as FleetDelivery);
  };
  return { port, deliver, events };
}

async function realm(t: TestContext, o: { overlordToml?: string } = {}) {
  const env = process.env[SHARED_SKILLS_ENV];
  delete process.env[SHARED_SKILLS_ENV];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "share-http-"));
  const side = (name: string, port: number, toml?: string) => {
    const stateDir = path.join(root, name, "state");
    const configDir = path.join(root, name, "config");
    const skills = path.join(stateDir, "skills");
    fs.mkdirSync(skills, { recursive: true });
    fs.mkdirSync(configDir, { recursive: true });
    if (toml) fs.writeFileSync(path.join(configDir, "aux.toml"), toml);
    const origin = `http://127.0.0.1:${port}`;
    return { name, stateDir, configDir, skills, origin, panes: { list: () => [{ title: APP, app: origin }] } };
  };
  const over = side("overlord", 42000, o.overlordToml);
  const min = side("minion", 42003);

  const errors: unknown[] = [];
  const toMinion: unknown[] = [];
  const overEnd = fakePort((kind, payload, to) => {
    if (kind === "terminal.run" && to === MIN) {
      toMinion.push(payload);
      minEnd.deliver(kind, payload, OVER);
    }
  });
  const minEnd = fakePort((kind, payload) => {
    if (kind === "terminal.out") overEnd.deliver(kind, payload, MIN);
  });

  const minion = wireUiMinion({
    port: minEnd.port as never,
    agent: async () => "worker",
    onError: (e) => void errors.push(e),
    panes: min.panes as never,
    stateDir: min.stateDir,
    configDir: min.configDir,
    machineName: min.name,
  });
  // both wires of this one process set "this node's share": each machine's own is taken right after its wire
  const minShare = nodeSkillShare()!;
  const overlord = wireUiOverlord({
    port: overEnd.port as never,
    append: async (e: Ledger[]) => overEnd.port.ledgerAppend(e),
    router: {},
    ledger: overEnd.port as never,
    fleetStatus: async () => ({ node_id: OVER, nodes: [{ node_id: MIN, state: "active" }] }),
    config: {},
    onError: (e: unknown) => void errors.push(e),
    stateDir: over.stateDir,
    configDir: over.configDir,
    machineName: over.name,
    localPanes: over.panes,
  } as never);
  const overShare = nodeSkillShare()!;
  assert.ok(minShare && overShare && minShare !== overShare);
  t.after(async () => {
    await overlord();
    await minion();
    setNodeSkillShare(null);
    if (env !== undefined) process.env[SHARED_SKILLS_ENV] = env;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const sync = overlord.skillSync!;
  assert.ok(sync);
  const ticks = async (n = 3): Promise<void> => {
    for (let i = 0; i < n; i++) await sync.tick();
  };
  return { over: { ...over, share: overShare, end: overEnd }, min: { ...min, share: minShare, end: minEnd }, sync, ticks, toMinion, errors };
}

type Side = Awaited<ReturnType<typeof realm>>["over"];

/** "This machine learned a skill". `minutesAgo` orders two saves of the same skill. */
function learn(m: Side, button: string, o: { folder?: string; minutesAgo?: number; working?: boolean } = {}): void {
  const folder = o.folder ?? QUAKES;
  const objective = folder === QUAKES ? "Earthquakes in the last day" : folder;
  const data: LearnedSkillData = {
    v: 1,
    app: { name: APP, origin: m.origin },
    name: objective.toLowerCase(),
    start_url: `${m.origin}/map`,
    steps: [{ kind: "click", target: { role: "button", name: button } }],
    goal: { text: objective.toLowerCase(), objective },
    inputs: [],
    ...(o.working ? { test: { status: "working", at: "2026-12-01T00:00:00.000Z" } } : {}),
  };
  const file = path.join(m.skills, folder, "SKILL.md");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buildSkillText(data, { id: folder }));
  const when = new Date(Date.now() - (o.minutesAgo ?? 0) * 60_000);
  fs.utimesSync(file, when, when);
}

const folders = (m: Side): string[] => fs.readdirSync(m.skills).filter((n) => !n.startsWith(".")).sort();
const button = (m: Side, folder = QUAKES): string => (parseSkillText({ id: folder, text: fs.readFileSync(path.join(m.skills, folder, "SKILL.md"), "utf8") })!.data.steps[0] as { target: { name: string } }).target.name;
const pin = (m: Side, folder = QUAKES): void => fs.writeFileSync(path.join(m.skills, ".pinned"), `${folder}\n`);
const unpin = (m: Side): void => fs.rmSync(path.join(m.skills, ".pinned"));

// ---- the page's HTTP routes -----------------------------------------------------------------------------------------

const service = (m: Side): LearnService =>
  new LearnService({
    panes: { view: async () => assert.fail("no pane"), app: () => null, exec: async () => ({ ok: false, error: "no pane" }) },
    store: learnStorePort({ stateDir: m.stateDir, append: async () => {} }),
  });

async function serve(t: TestContext, svc: LearnService) {
  const server = http.createServer((req, res) => {
    void handleLearnHttp(svc, req, res).then((handled) => {
      if (!handled) res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mission/api/learn/skills`;
  return async (method: "GET" | "DELETE", rest = "") => {
    const res = await fetch(`${base}${rest}`, { method });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
}

/** The real learn wiring (with the arrival rules) on one machine, with its app open or closed. */
function learnWiring(m: Side) {
  const state = { open: true };
  const scope = { paneId: "p1", leaseId: "l1", frameId: "main", documentGeneration: 1 };
  const store = new RefStore();
  const nodes: SnapshotElementInput[] = ["Flights", "Vessels"].map((name, i) => ({ backendDOMNodeId: i + 1, role: "button", name, box: { x: 10 + i * 70, y: 10, w: 60, h: 30 } }));
  const actor = {
    driver: {
      snapshot: async () => {
        const minted = store.replace(scope, nodes);
        if (!minted.ok) throw new Error("no refs");
        return renderSnapshot({ url: `${m.origin}/map`, title: APP, viewport: { w: 1280, h: 720 }, nodes, headings: [], text: "" }, minted.refs, scope);
      },
    },
    act: async (): Promise<{ ok: boolean; result?: string; summary: string }> => ({ ok: true, result: "ok", summary: "done" }),
  };
  const page = { send: async (): Promise<unknown> => ({}), on: (): (() => void) => () => undefined };
  const ctl: LearnPaneController = {
    list: () => (state.open ? [{ pane_id: "p1", title: APP, app: m.origin, agent_id: "coder", source: "owner_open_app", in_canvas: "main" }] : []),
    get: (id) => (state.open && id === "p1" ? { app: m.origin, actor, page } : undefined),
  };
  // the wiring hooks "this node's share": this machine's
  setNodeSkillShare(m.share);
  const w = createLearnWiring({ controller: ctl, browserExt: null, stateDir: m.stateDir, append: async (e) => m.end.port.ledgerAppend(e as never), settleMs: 0, downloadWaitMs: 5, closePollMs: 20, arrivalEveryMs: 20, machine: () => m.name })!;
  assert.ok(w);
  return { w, state };
}

// ---- d) Delete ------------------------------------------------------------------------------------------------------

test("DELETE scope=all removes the skill from both machines and it never comes back; no scope means all", async (t) => {
  const { over, min, sync, ticks, errors } = await realm(t);
  learn(min, "Flights");
  learn(min, "Vessels", { folder: "learned-quake-map-show-vessels" });
  await ticks(2);
  assert.deepEqual(folders(over), [QUAKES, "learned-quake-map-show-vessels"]);
  const call = await serve(t, service(over));

  assert.deepEqual(await call("DELETE", `/${QUAKES}?scope=all`), { status: 200, body: { ok: true, scope: "all" } });
  assert.deepEqual(await call("DELETE", "/learned-quake-map-show-vessels"), { status: 200, body: { ok: true, scope: "all" } });
  await ticks(4);

  assert.deepEqual(errors, []);
  assert.deepEqual(folders(over), []);
  assert.deepEqual(folders(min), []);
  assert.deepEqual(Object.values((await sync.index()).skills).map((e) => !!e.deleted_at), [true, true]);
});

test("DELETE scope=all on the other machine removes it from the overlord too", async (t) => {
  const { over, min, ticks, errors } = await realm(t);
  learn(over, "Flights");
  await ticks(2);
  assert.deepEqual(folders(min), [QUAKES]);
  setNodeSkillShare(min.share);
  const call = await serve(t, service(min));

  assert.equal((await call("DELETE", `/${QUAKES}?scope=all`)).status, 200);
  await ticks(4);
  assert.deepEqual(errors, []);
  assert.deepEqual([folders(over), folders(min)], [[], []]);
});

test("DELETE scope=here removes it only here and it is not installed here again", async (t) => {
  const { over, min, sync, ticks, errors } = await realm(t);
  learn(min, "Flights");
  await ticks(2);
  const call = await serve(t, service(over));

  assert.deepEqual(await call("DELETE", `/${QUAKES}?scope=here`), { status: 200, body: { ok: true, scope: "here" } });
  await ticks(4);
  assert.deepEqual(errors, []);
  assert.deepEqual(folders(over), []);
  assert.deepEqual(folders(min), [QUAKES]);
  assert.deepEqual(Object.values((await sync.index()).skills).map((e) => !!e.deleted_at), [false]);
});

/** `keeper` has a working version A; `other` saved a newer version B (which becomes the realm's current one). */
async function twoVersions(t: TestContext, side: "overlord" | "minion", theirButton: string) {
  const r = await realm(t);
  const [keeper, other] = side === "overlord" ? [r.over, r.min] : [r.min, r.over];
  learn(keeper, "Flights", { minutesAgo: 60, working: true });
  learn(other, theirButton);
  const wiring = learnWiring(keeper);
  const uid = async (): Promise<string> => (await keeper.share.list()).skills[0]!.uid;
  const reason = async (): Promise<string> => (await keeper.share.list()).skills[0]?.reason ?? "";
  const current = async (): Promise<string> => Object.values((await r.sync.index()).skills)[0]!.content_hash;
  const sha = async (m: Side): Promise<string> => (await m.share.list()).skills[0]!.content_sha;
  return { ...r, keeper, other, ...wiring, uid, reason, current, sha };
}

for (const side of ["overlord", "minion"] as const) {
  test(`the ${side} kept its own version (the shared one failed here): DELETE scope=all still removes it everywhere`, async (t) => {
    const r = await twoVersions(t, side, "Nowhere");
    try {
      await r.ticks(1);
      await until("the failed staged run", async () => /failed here/.test(await r.reason()));
      await r.ticks(2);
      assert.deepEqual([button(r.keeper), button(r.other)], ["Flights", "Nowhere"]);
      assert.equal(await r.current(), await r.sha(r.other), "the realm's current version is the one the keeper never installed");
      const call = await serve(t, r.w.service);
      const listed = await call("GET");
      assert.match(listed.body["skills"][0].share_note, /^kept local version, the shared one failed here: .*it differs in its steps/);

      assert.deepEqual(await call("DELETE", `/${QUAKES}?scope=all`), { status: 200, body: { ok: true, scope: "all" } });
      await r.ticks(4);
      await nap(100);
      assert.deepEqual(r.errors, []);
      assert.deepEqual([folders(r.over), folders(r.min)], [[], []]);
    } finally {
      r.w.close();
    }
  });
}

test("a version held because the app is closed: DELETE scope=all removes it everywhere and opening the app brings nothing back", async (t) => {
  const r = await twoVersions(t, "overlord", "Vessels");
  try {
    r.state.open = false;
    await r.ticks(1);
    await until("the held note", async () => /not tested here yet: app not open/.test(await r.reason()));
    const call = await serve(t, r.w.service);

    assert.equal((await call("DELETE", `/${QUAKES}?scope=all`)).status, 200);
    r.state.open = true;
    await nap(150);
    await r.ticks(4);
    await nap(100);
    assert.deepEqual(r.errors, []);
    assert.deepEqual([folders(r.over), folders(r.min)], [[], []]);
  } finally {
    r.w.close();
  }
});

test("kept its own version, DELETE scope=here: gone here only, and the realm's version is not installed here", async (t) => {
  const r = await twoVersions(t, "overlord", "Nowhere");
  try {
    await r.ticks(1);
    await until("the failed staged run", async () => /failed here/.test(await r.reason()));
    const shared = await r.current();
    const call = await serve(t, r.w.service);

    assert.equal((await call("DELETE", `/${QUAKES}?scope=here`)).status, 200);
    await r.ticks(4);
    assert.deepEqual(r.errors, []);
    assert.deepEqual([folders(r.over), folders(r.min)], [[], [QUAKES]]);
    assert.ok((await r.over.share.list()).deleted[0]!.shas.includes(shared), "the version it did not take is hidden here too");
  } finally {
    r.w.close();
  }
});

test("kept its own PINNED copy, later unpinned: DELETE scope=all removes it everywhere", async (t) => {
  const r = await twoVersions(t, "overlord", "Vessels");
  try {
    pin(r.over);
    await r.ticks(2);
    await nap(100);
    assert.equal(button(r.over), "Flights", "the pinned copy was kept");
    assert.equal(await r.current(), await r.sha(r.min));
    unpin(r.over);
    const call = await serve(t, r.w.service);

    assert.equal((await call("DELETE", `/${QUAKES}?scope=all`)).status, 200);
    await r.ticks(4);
    assert.deepEqual(r.errors, []);
    assert.deepEqual({ overlord: folders(r.over), minion: folders(r.min) }, { overlord: [], minion: [] });
  } finally {
    r.w.close();
  }
});

test("a DELETE that fails (the skill is pinned) removes nothing, on this machine or any other", async (t) => {
  const { over, min, ticks } = await realm(t);
  learn(min, "Flights");
  await ticks(2);
  pin(over);
  const call = await serve(t, service(over));

  const answer = await call("DELETE", `/${QUAKES}?scope=all`);
  assert.notEqual(answer.status, 200);
  assert.match(answer.body["error"].message, /pinned/);
  await ticks(4);
  assert.deepEqual({ overlord: folders(over), minion: folders(min) }, { overlord: [QUAKES], minion: [QUAKES] });
});

// ---- e) the routes --------------------------------------------------------------------------------------------------

test("a scope that is not 'all' or 'here' is 400 and nothing is removed or marked", async (t) => {
  const { over, min, ticks } = await realm(t);
  learn(min, "Flights");
  await ticks(2);
  const call = await serve(t, service(over));

  for (const scope of ["everywhere", "", "ALL"]) {
    const answer = await call("DELETE", `/${QUAKES}?scope=${scope}`);
    assert.equal(answer.status, 400, `scope=${scope}`);
    assert.equal(answer.body["error"].code, "E_BAD_REQUEST");
  }
  await ticks(2);
  assert.deepEqual([folders(over), folders(min)], [[QUAKES], [QUAKES]]);
  assert.deepEqual((await over.share.list()).deleted, []);
});

test("DELETE of an unknown skill is 404 and leaves no tombstone", async (t) => {
  const { over, min, ticks } = await realm(t);
  learn(min, "Flights");
  await ticks(2);
  const call = await serve(t, service(over));

  const answer = await call("DELETE", "/learned-quake-map-nothing?scope=all");
  assert.equal(answer.status, 404);
  assert.equal(answer.body["error"].code, "E_NOT_FOUND");
  assert.deepEqual((await over.share.list()).deleted, []);
  await ticks(2);
  assert.deepEqual([folders(over), folders(min)], [[QUAKES], [QUAKES]]);
});

test("GET skills without sharing is exactly {skills}", async (t) => {
  const { over } = await realm(t);
  learn(over, "Flights");
  const svc = service(over);
  const call = await serve(t, svc);
  setNodeSkillShare(null);
  const answer = await call("GET");
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.body, JSON.parse(JSON.stringify({ skills: await svc.list() })));
  assert.equal(answer.body["skills"].length, 1);
});

test("GET skills with sharing switched off is exactly {skills}", async (t) => {
  const { over } = await realm(t, { overlordToml: "[skills]\nshare = false\n" });
  learn(over, "Flights");
  const call = await serve(t, service(over));
  assert.deepEqual(Object.keys((await call("GET")).body), ["skills"]);
});

/** A skill of an app the overlord has not opened, as another machine sends it. */
async function volcanoes() {
  const origin = "http://127.0.0.1:41999";
  const skill = "learned-volcano-watch-volcanoes-today";
  const data: LearnedSkillData = { v: 1, app: { name: "Volcano Watch", origin }, name: "show volcanoes", start_url: `${origin}/`, steps: [], goal: { text: "show volcanoes", objective: "Volcanoes today" }, inputs: [] };
  return packSkill({ skill, files: [{ path: "SKILL.md", content: buildSkillText(data, { id: skill }) }], madeOn: "there", madeBy: "explore" });
}

test("GET skills with sharing adds sharing:true, the waiting skills with plain titles, and share_note", async (t) => {
  const { over } = await realm(t);
  learn(over, "Flights");
  const { w } = learnWiring(over);
  try {
    const call = await serve(t, w.service);
    const first = await call("GET");
    assert.deepEqual([first.body["sharing"], first.body["waiting"]], [true, []]);
    assert.equal("share_note" in first.body["skills"][0], false);

    const pkg = await volcanoes();
    assert.equal((await over.share.install(pkg, [pkg.content_sha])).state, "waiting");
    const answer = await call("GET");
    assert.equal(answer.body["skills"].length, 1);
    assert.deepEqual(answer.body["waiting"], [
      { skill: "learned-volcano-watch-volcanoes-today", title: "Volcano Watch: show volcanoes", reason: "waiting for the app on this machine", made_on: "there", made_by: "explore" },
    ]);
  } finally {
    w.close();
  }
});

test("GET skills names a waiting skill from its folder when no plain title was kept", async (t) => {
  const { over } = await realm(t);
  const pkg = await volcanoes();
  assert.equal((await over.share.install(pkg, [pkg.content_sha])).state, "waiting");
  const call = await serve(t, service(over));
  assert.equal((await call("GET")).body["waiting"][0].title, "volcano watch volcanoes today");
});

// ---- Group 19 (mission half, from aux-node/src/wire_ui_skills_share.test.ts) --------------------------------------

function learnNavSkill(m: Side, folder: string, objective: string): void {
  const data: LearnedSkillData = {
    v: 1,
    app: { name: APP, origin: m.origin },
    name: objective.toLowerCase(),
    start_url: `${m.origin}/map`,
    steps: [{ kind: "navigate", url: `${m.origin}/map?range=day` }],
    goal: { text: objective.toLowerCase(), objective },
    inputs: [],
  };
  fs.mkdirSync(path.join(m.skills, folder), { recursive: true });
  fs.writeFileSync(path.join(m.skills, folder, "SKILL.md"), buildSkillText(data, { id: folder }));
}
const arrived = (m: Side, folder: string): LearnedSkillData => parseSkillText({ id: folder, text: fs.readFileSync(path.join(m.skills, folder, "SKILL.md"), "utf8") })!.data;
const VOLCANOES = "learned-quake-map-show-volcanoes";

test("one tick copies a skill from the minion to the overlord and one from the overlord to the minion", async (t) => {
  const { over, min, sync, errors } = await realm(t);
  learnNavSkill(min, QUAKES, "Earthquakes in the last day");
  learnNavSkill(over, VOLCANOES, "Volcanoes in the last day");
  await sync.tick();

  assert.deepEqual(errors, []);
  assert.deepEqual(sync.machines().map((m) => [m.node, m.shares]).sort(), [[MIN, true], ["self", true]]);
  assert.deepEqual(folders(over), [QUAKES, VOLCANOES]);
  assert.deepEqual(folders(min), [QUAKES, VOLCANOES]);
  const onOver = arrived(over, QUAKES);
  assert.deepEqual([onOver.app.origin, onOver.made_on], [over.origin, "minion"]);
  const onMin = arrived(min, VOLCANOES);
  assert.deepEqual([onMin.app.origin, onMin.made_on], [min.origin, "overlord"]);
  for (const end of [over.end, min.end]) assert.equal(end.events.filter((e) => e.kind === "skill_share_installed").length, 1);
});

test("[skills] share = false in the overlord's aux.toml: nothing is asked and nothing is copied", async (t) => {
  const { over, min, sync, toMinion, errors } = await realm(t, { overlordToml: "[skills]\nshare = false\n" });
  learnNavSkill(min, QUAKES, "Earthquakes in the last day");
  learnNavSkill(over, VOLCANOES, "Volcanoes in the last day");
  await sync.tick();

  assert.deepEqual(errors, []);
  assert.deepEqual(toMinion, []);
  assert.deepEqual(folders(over), [VOLCANOES]);
  assert.deepEqual(folders(min), [QUAKES]);
});
