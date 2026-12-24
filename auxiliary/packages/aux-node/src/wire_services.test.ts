// Card t_fc4168fa: paneAppHost reuses a task's pane per app; close(pane) closes one task's panes, owner panes stay.
// R68: a task's end closes nothing (the runner does not call close); only the owner's clean-up step does (closeMission).
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, test } from "node:test";
import { PaneController } from "../../pane/src/controller/pane.ts";
import { fakeCore } from "../../pane/src/controller/fake.ts";
import * as minion from "../../fleet/src/minion/index.ts";
import { createMissionRunner } from "../../mission/src/runner/index.ts";
import { paneAppHost } from "./wire_services.ts";

// Every pane gets its own browser stream (the fake core shares one, so closing a pane would end them all as "exited").
function isolatedApi() {
  const core = fakeCore();
  return { ...core.api, openStream: (m: string, ...rest: unknown[]) => (fakeCore().api.openStream as (...a: unknown[]) => Promise<never>)(m, ...rest) } as typeof core.api;
}

const open = (h: ReturnType<typeof paneAppHost>, task_id: string, url: string, mission_id = "m1") =>
  h.open({ agentId: "a", sessionId: "s", source: "web", url, mission_id, task_id });

describe("paneAppHost", () => {
  // v0.11.1 D48: one pane per app per MISSION, so another task of the same mission reuses it (mission_end_panes.test.ts); another mission gets its own
  test("reuses the task's pane for the same app, new pane for another mission's task", async () => {
    const ctl = new PaneController({ api: fakeCore().api });
    const h = paneAppHost(ctl);
    const a = await open(h, "t1", "https://shop.example.test/orders");
    const b = await open(h, "t1", "https://shop.example.test/other");
    const c = await open(h, "t2", "https://shop.example.test/orders", "m2");
    assert.equal(a.pane_id, b.pane_id);
    assert.notEqual(a.pane_id, c.pane_id);
    assert.equal(ctl.list().length, 2);
    await ctl.closeAll("stop");
  });

  test("task end closes its panes (host and agent-opened) but not owner panes or other tasks", async () => {
    const ctl = new PaneController({ api: fakeCore().api });
    const h = paneAppHost(ctl);
    const a = await open(h, "t1", "https://shop.example.test/");
    const agentOpened = await ctl.open({ agentId: "a", url: "https://shop.example.test/x", stamp: { mission_id: "m1", task_id: "t1" } });
    const owner = await ctl.open({ agentId: "a", url: "https://shop.example.test/", stamp: { mission_id: "m1", task_id: "t1", source: "owner_open_app" } });
    const other = await open(h, "t2", "https://shop.example.test/", "m2");
    await h.close(a.pane_id);
    const left = ctl.list().map((x) => x.pane_id).sort();
    assert.deepEqual(left, [owner.pane.pane_id, other.pane_id].sort());
    assert.ok(!left.includes(agentOpened.pane.pane_id));
    await ctl.closeAll("stop");
  });
});

// R68 (v0.10.15): only the owner's clean-up step closes the apps a mission opened, on the overlord and on a minion alike.
describe("paneAppHost closeMission (R68)", () => {
  // one machine: a mission opens a pane (host) and the agent opens another (pane_open, no stamp, same turn) + an app the owner
  // opened earlier + an app of another mission + a pane that was open before the run (no mission at all)
  async function machine() {
    const ctl = new PaneController({ api: isolatedApi() });
    const h = paneAppHost(ctl);
    const owner = await ctl.open({ agentId: "a", url: "https://shop.example.test/owner", stamp: { mission_id: "m1", source: "owner_open_app", opened_by: "owner" } });
    const before = await ctl.open({ agentId: "x", url: "https://shop.example.test/before" });
    const otherMission = await h.open({ agentId: "a", sessionId: "s9", source: "web", url: "https://shop.example.test/o", mission_id: "m2", task_id: "t9" });
    const hostOpened = await open(h, "t1", "https://shop.example.test/");
    const agentOpened = await ctl.open({ agentId: "a", sessionId: "s", url: "https://shop.example.test/x" });
    return { ctl, h, owner: owner.pane.pane_id, before: before.pane.pane_id, otherMission: otherMission.pane_id, hostOpened: hostOpened.pane_id, agentOpened: agentOpened.pane.pane_id };
  }

  for (const where of ["overlord", "minion"]) {
    test(`${where}: 2 panes opened by the mission + 1 pre-existing: no clean-up step closes nothing, the clean-up step closes exactly the 2`, async () => {
      const m = await machine();
      assert.equal(m.ctl.list().length, 5, "no clean-up step: nothing closed");
      const closed = await m.h.closeMission!({ mission_id: "m1", sessions: [{ agent: "a", session_id: "s" }] });
      assert.deepEqual([...closed].sort(), [m.hostOpened, m.agentOpened].sort());
      const left = m.ctl.list().map((x) => x.pane_id).sort();
      assert.deepEqual(left, [m.owner, m.before, m.otherMission].sort(), "the owner's app, the pre-existing pane and another mission's app stay");
      assert.deepEqual(await m.h.closeMission!({ mission_id: "m1", sessions: [] }), [], "a second clean-up has nothing left to close");
      await m.ctl.closeAll("stop");
    });
  }

  test("an agent-opened pane of the mission's turn that inherited the task stamp is found by the stamp, without the session list", async () => {
    const ctl = new PaneController({ api: isolatedApi() });
    const h = paneAppHost(ctl);
    const a = await open(h, "t1", "https://shop.example.test/");
    const viaSession = await ctl.open({ agentId: "a", sessionId: "s", url: "https://shop.example.test/y" }); // inherits t1's stamp from the session
    assert.deepEqual([...(await h.closeMission!({ mission_id: "m1", sessions: [] }))].sort(), [a.pane_id, viaSession.pane.pane_id].sort());
    assert.equal(ctl.list().length, 0);
  });
});

// R68 end to end on one machine: the real mission runner, the real pane host and controller, a fake agent that opens a second pane.
describe("R68 runner + pane host", () => {
  async function run(withCleanup: boolean) {
    const ctl = new PaneController({ api: isolatedApi() });
    const preExisting = await ctl.open({ agentId: "a", url: "https://shop.example.test/attached", stamp: { source: "owner_open_app", opened_by: "owner", mission_id: "m1" } });
    const sender: minion.FleetSender = { send: async () => {} };
    const mr = createMissionRunner({
      stepPauseMs: 0, // R183: no 3 s pause between steps in tests
      host: paneAppHost(ctl),
      agent: {
        runTurn: async (req) => {
          await ctl.open({ agentId: req.agent, sessionId: req.session_id, url: "https://shop.example.test/agent" }); // pane_open in the turn
          return { stop_reason: "end", text: "done" };
        },
      },
      allowOrigin: () => true,
      storeBlob: async () => "sha256:x",
      sender,
    });
    const runner = new minion.TaskRunner({
      sender: mr.sender(sender),
      agents: mr.agents({ listAgents: async () => [{ agent: "a" }], runTurn: async () => ({ stop_reason: "end", text: "x" }), cancelTurn: async () => {} }),
      defaultAgent: "a",
      storeResult: mr.storeResult(async () => "sha256:plain"),
      scheduleEvery: () => () => {},
    });
    mr.install(runner);
    await runner.assign({ task_id: "t1", run_id: "r1", mission_id: "m1", app: { app_id: "shop", source: "web", origin: "https://shop.example.test" }, body: JSON.stringify({ mission_id: "m1", instruction: "look" }) } as never);
    await runner.idle();
    await new Promise((r) => setTimeout(r, 5));
    const afterTask = ctl.list().length;
    if (withCleanup) {
      await runner.assign({ task_id: "t2", run_id: "r2", mission_id: "m1", body: JSON.stringify({ mission_id: "m1", cleanup: true, instruction: "Step 2: clean up" }) } as never);
      await runner.idle();
      await new Promise((r) => setTimeout(r, 5));
    }
    const left = ctl.list().map((p) => p.pane_id);
    await ctl.closeAll("stop");
    return { afterTask, left, preExisting: preExisting.pane.pane_id };
  }

  test("no clean-up step: the mission's 2 panes and the owner's pane all stay open", async () => {
    const r = await run(false);
    assert.equal(r.afterTask, 3);
    assert.equal(r.left.length, 3);
  });

  test("a clean-up step closes the mission's 2 panes; the pane open before the run stays", async () => {
    const r = await run(true);
    assert.equal(r.afterTask, 3);
    assert.deepEqual(r.left, [r.preExisting]);
  });
});

// B1 (card t_824855c4): prepareSkillsHome exports the shared skills folder, installs starters, upgrades old profiles.
test("prepareSkillsHome: shared folder env, starter skills, old toolsets upgraded and audited", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const pathMod = await import("node:path");
  const { prepareSkillsHome } = await import("./wire_services.ts");
  const root = fs.mkdtempSync(pathMod.join(os.tmpdir(), "trellis-b1-ws-"));
  const prev = process.env.TRELLIS_SHARED_SKILLS_DIR;
  try {
    const cfg = pathMod.join(root, "cfg");
    fs.mkdirSync(pathMod.join(cfg, "agents"), { recursive: true });
    fs.writeFileSync(pathMod.join(cfg, "agents", "worker.toml"), `toolsets = ["memory", "history", "pane"]\n`);
    const events: any[] = [];
    const errors: unknown[] = [];
    await prepareSkillsHome({ core: { ledgerAppend: async (e: any[]) => { events.push(...e); return []; } } as any, configDir: cfg, stateDir: pathMod.join(root, "state"), onError: (e) => errors.push(e) });
    assert.deepEqual(errors, []);
    assert.equal(process.env.TRELLIS_SHARED_SKILLS_DIR, pathMod.join(root, "state", "skills"));
    assert.ok(fs.existsSync(pathMod.join(root, "state", "skills", "plan-a-mission", "SKILL.md")));
    assert.match(fs.readFileSync(pathMod.join(cfg, "agents", "worker.toml"), "utf8"), /"skills"/);
    assert.equal(events.length, 1);
    assert.equal(events[0].payload.what, "agent_toolsets_upgrade");
  } finally {
    if (prev === undefined) delete process.env.TRELLIS_SHARED_SKILLS_DIR;
    else process.env.TRELLIS_SHARED_SKILLS_DIR = prev;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// R75-3 end to end on startServices: learn -> stop -> candidate ops, one check each inside the pane's own page -> review -> Keep -> Save.
async function learnFlow(mode: "stub" | "overlord"): Promise<void> {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { startServices } = await import("./wire_services.ts");
  const { agentLearn } = await import("./wire_learn.ts");
  const { runApprovals } = await import("../../mission/src/trust/run_approvals.ts");
  const { createAuxTurns } = await import("./wire_turns.ts");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r753-svc-"));
  type H = (p: Record<string, unknown>) => void;
  const handlers = new Map<string, Set<H>>();
  const bodies = new Map<string, string>();
  const evaluated: string[] = [];
  let seq = 0;
  const emit = (m: string, p: Record<string, unknown>): void => void handlers.get(m)?.forEach((h) => h(p));
  const base = "http://maps.test:8080";
  const page = {
    send: async (m: string, p: Record<string, unknown> = {}): Promise<unknown> => {
      if (m === "Network.getResponseBody") return { body: bodies.get(String(p["requestId"])) ?? "", base64Encoded: false };
      if (m === "Runtime.evaluate") {
        const expr = String(p["expression"]);
        evaluated.push(expr);
        const url = (JSON.parse(/const q = (\{.*\});/.exec(expr)![1]!) as { url: string }).url;
        const answer = url.includes("/api/places") ? { places: [{ name: "Oslo" }] } : { unexpected: true };
        return { result: { value: { ok: true, status: 200, type: "application/json", url, redirected: false, truncated: false, text: JSON.stringify(answer) } } };
      }
      return {};
    },
    on: (m: string, h: H): (() => void) => {
      if (!handlers.has(m)) handlers.set(m, new Set());
      handlers.get(m)!.add(h);
      return () => void handlers.get(m)?.delete(h);
    },
  };
  const xhr = (url: string, body: unknown, method = "GET"): void => {
    const id = `r${++seq}`;
    bodies.set(id, JSON.stringify(body));
    emit("Network.requestWillBeSent", { requestId: id, type: "XHR", request: { url, method, headers: {} } });
    emit("Network.responseReceived", { requestId: id, response: { status: 200, mimeType: "application/json", headers: {} } });
    emit("Network.loadingFinished", { requestId: id, encodedDataLength: 10 });
  };
  const ctl = {
    list: () => [{ pane_id: "p1", title: "World map" }],
    get: (id: string) => (id === "p1" ? { app: base, actor: { driver: { snapshot: async () => ({ url: base, title: "World map", viewport: { w: 1, h: 1 }, refs: [] }) }, act: async () => ({ ok: true, result: "ok", summary: "" }) }, page } : undefined),
  };
  runApprovals.setMissionMode("m-r753", "advisor");
  const ledger: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const proposals: Array<{ name: string; files: { path: string; content: string }[] }> = [];
  const core = { ledgerAppend: async (e: typeof ledger) => void ledger.push(...e), invoke: async () => ({ local: false, fleet: false }) };
  const gateFiles = [
    { name: "lint.json", content: JSON.stringify({ name_re: "^[a-z][a-z0-9-]*$", max_bytes: 65536, forbid_patterns: ["FORBIDDEN"], required_frontmatter: ["name", "description"] }), sha256: "" },
    { name: "prompt_snapshots.json", content: "{}", sha256: "" },
  ];
  // an overlord's core port: hello says overlord; gate.run serves the lint rules the real gate uses
  const overlordPort = {
    hello: async () => ({ role: "overlord" }),
    call: async (m: string) => (m === "gate.run" ? { run_id: "r1", kind: "t1", files: gateFiles } : m === "fleet.status" ? { nodes: [] } : { ok: true }),
    subscribe: () => () => {},
    ledgerAppend: async (e: typeof ledger) => void ledger.push(...e),
    ledgerRead: async () => [],
  };
  const services = await startServices({
    core: core as never,
    stateDir: path.join(dir, "state"),
    paneController: ctl as never,
    machine: () => "effibit01",
    learnSleep: async () => {},
    ...(mode === "stub"
      ? { proposeChange: async (c: { name: string; files: { path: string; content: string }[] }) => (proposals.push({ name: c.name, files: c.files }), { ok: true, message: "Sent for the usual check.", via: "change_proposal" as const }) }
      : { missionsCore: overlordPort as never }),
    connectTurns: () => createAuxTurns({ call: async () => ({}), onNotification: () => {} } as never),
  });
  try {
    await agentLearn({ action: "start", agent_id: "coder", pane_id: "p1" });
    assert.deepEqual(runApprovals.pending(), [], "Learn API starts with no approval card (R210)");
    xhr(`${base}/api/places?q=oslo`, { places: [{ name: "Oslo" }] });
    xhr(`${base}/api/places?q=rome`, { places: [{ name: "Rome" }] });
    xhr(`${base}/api/weather?city=oslo`, { temp: 4 });
    xhr(`${base}/api/pins`, { ok: true }, "POST");
    await new Promise((r) => setTimeout(r, 40));
    const out = (await agentLearn({ action: "stop", agent_id: "coder" })) as { message: string; review_id?: string };
    assert.match(out.message, /I found 2 things I can look up in World map and tried each once: 1 worked\./);
    assert.match(out.message, /1 action that change something; those are not saved/);
    assert.ok(out.review_id);
    assert.equal(evaluated.length, 2, "one check replay per op, inside the page");
    assert.ok(evaluated.every((e) => /credentials: "include"/.test(e)));

    const msgs = services.learnOps!.ops.messages();
    assert.equal(msgs.length, 1);
    const ops = msgs[0]!.review.ops;
    const places = ops.find((o) => /places/.test(o.title))!;
    const weather = ops.find((o) => /weather/.test(o.title))!;
    assert.equal(places.verify.state, "works");
    assert.equal(weather.verify.state, "failed");
    assert.match(msgs[0]!.text, /1 worked when I tried it, 1 did not\./);
    assert.equal(proposals.length, 0, "nothing is proposed before Save");
    const changeRows = (): { name: string; state: string; files_json: string }[] => {
      const { DatabaseSync } = require_sqlite();
      const db = new DatabaseSync(path.join(dir, "state", "fleet.db"));
      try {
        return db.prepare("SELECT name, state, files_json FROM change_proposals").all() as never;
      } catch {
        return [];
      } finally {
        db.close();
      }
    };
    if (mode === "overlord") assert.equal(changeRows().length, 0, "nothing is proposed before Save");

    services.learnOps!.ops.decide(out.review_id!, places.id, { action: "keep" });
    services.learnOps!.ops.decide(out.review_id!, weather.id, { action: "drop" });
    const saved = await services.learnOps!.ops.save(out.review_id!);
    assert.equal(saved.state, "saved");
    if (mode === "overlord") {
      // no change.propose bus method here: the overlord's own T1 intake took it (pending, owner approves), no skills folder written
      const rows = changeRows();
      assert.equal(rows.length, 1);
      assert.deepEqual([rows[0]!.name, rows[0]!.state], ["app-driver-maps-test", "pending"]);
      proposals.push({ name: rows[0]!.name, files: JSON.parse(rows[0]!.files_json) as never });
      assert.equal(fs.existsSync(path.join(dir, "state", "skills", "app-driver-maps-test")), false);
      assert.ok(ledger.some((e) => e.kind === "change_proposed"));
    }
    assert.equal(proposals.length, 1);
    assert.equal(proposals[0]!.name, "app-driver-maps-test");
    assert.deepEqual(proposals[0]!.files.map((f) => f.path).sort(), ["SKILL.md", `ops/${places.id}.json`]);
    // the version is set ONCE (by the review): the one in the proposed SKILL.md is the one the op_saved row records
    const proposedVersion = /^version:\s*(\S+)/m.exec(proposals[0]!.files.find((f) => f.path === "SKILL.md")!.content)![1];
    const savedRows = ledger.filter((e) => e.kind === "op_saved");
    assert.ok(savedRows.length > 0);
    assert.ok(savedRows.every((e) => e.payload["version"] === proposedVersion), `op_saved version ${JSON.stringify(savedRows.map((e) => e.payload["version"]))} = SKILL.md version ${proposedVersion}`);
    const kinds = ledger.map((e) => e.kind);
    for (const k of ["learn_api_started", "learn_api_stopped", "op_proposed", "op_verified", "op_saved"]) assert.ok(kinds.includes(k), k);
    assert.equal(kinds.filter((k) => k === "op_verified").length, 2);
    assert.equal(JSON.stringify(ledger).includes("oslo"), false, "no address or typed value in the ledger rows");
  } finally {
    await services.close();
  }
}

const require_sqlite = (): typeof import("node:sqlite") => createRequire(import.meta.url)("node:sqlite");

test("R75-3: a stopped Learn API session becomes ONE review card (works/failed shown); Keep + Save sends app-driver-<slug> with ops/ and the Watch-me steps through the change path", () => learnFlow("stub"));

test("R75-3: on the overlord the same Save lands as a pending change in the owner's change review (no change.propose bus method, no skills folder written)", () => learnFlow("overlord"));

test("R75-3 proposeThroughNode: a minion's learned ops pass the REAL change.propose classifier and gate (SKILL.md + ops/<op>.json are T1)", async () => {
  const { proposeThroughNode } = await import("./wire_services.ts");
  const { wireChangesMinion } = await import("./wire_changes_minion.ts");
  const { proposeDriverChange } = await import("../../skills/src/driver.ts");
  const op = { kind: "http", name: "search-places", description: "Search places (search text)", readOnly: true, auth: "pane-profile", params: { q: { type: "string", example: "x" } }, request: { method: "GET", url: "/api/places", query: { q: "{{q}}" } }, checks: [] };
  const cand = await proposeDriverChange({ app_origin: "https://maps.test", steps: ["Open the map."], ops: [op] });
  const sent: { kind: string; payload: Record<string, unknown> }[] = [];
  const ledger: { kind: string }[] = [];
  const port = {
    ledgerAppend: async (e: { kind: string }[]) => void ledger.push(...e),
    call: async (method: string, params: Record<string, unknown>) => {
      if (method === "gate.run") return { run_id: "r1", kind: "skill", result: "pass", checks: [] };
      if (method === "fleet.send") sent.push(params as never);
      return { ok: true };
    },
  };
  let bus: ((agent: string, params: unknown) => Promise<unknown>) | undefined;
  const dispose = wireChangesMinion({
    port,
    fleetmem: { dispose() {}, registerHandler() {}, pullNow: async () => {} } as never,
    config: { opt_out: [] },
    registerBus: (m, fn) => void (m === "change.propose" && (bus = fn)),
    pullEveryMs: 60_000,
  });
  try {
    const propose = proposeThroughNode({ bus: () => bus });
    const r = await propose({ kind: "skill", name: cand.name, files: cand.files, rationale: "learned" });
    assert.equal(r.ok, true, r.message);
    assert.equal(r.via, "change_proposal");
    assert.ok(r.proposal_id);
    assert.ok(ledger.some((e) => e.kind === "change_proposed"));
    assert.deepEqual(sent.map((m) => m.kind), ["change.propose"]);
    const files = (sent[0]!.payload["files"] as { path: string }[]).map((f) => f.path).sort();
    assert.deepEqual(files, ["SKILL.md", "ops/search-places.json"]);
    // a path outside the skill folder is still refused by the same classifier
    const bad = await propose({ kind: "skill", name: cand.name, files: [...cand.files, { path: "aux/x.ts", content: "x" }], rationale: "learned" });
    assert.equal(bad.ok, false);
    assert.match(bad.message, /^the change check said: tier T2, not T1/);
  } finally {
    await dispose();
  }
});

test("R75-3 proposeThroughNode: on the overlord (no change.propose bus method) the save goes to the SAME T1 intake; nothing is written to a skills folder", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { proposeThroughNode } = await import("./wire_services.ts");
  const { proposeDriverChange } = await import("../../skills/src/driver.ts");
  const { FleetMemoryStore } = await import("../../fleet/src/fleetmem/store.ts");
  const { createChanges } = await import("../../fleet/src/changes/decide.ts");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r753-ovl-"));
  const op = { kind: "http", name: "search-places", description: "Search places (search text)", readOnly: true, auth: "pane-profile", params: { q: { type: "string", example: "x" } }, request: { method: "GET", url: "/api/places", query: { q: "{{q}}" } }, checks: [] };
  const cand = await proposeDriverChange({ app_origin: "https://maps.test", steps: ["Open the map."], ops: [op] });
  const ledger: { kind: string; payload: Record<string, unknown> }[] = [];
  const memory = new FleetMemoryStore(":memory:");
  // the gate's lint rules as core serves them (gate.run); gate.report is accepted
  const core = {
    gateRun: async () => ({ run_id: "r1", kind: "t1", files: [
      { name: "lint.json", content: JSON.stringify({ name_re: "^[a-z][a-z0-9-]*$", max_bytes: 65536, forbid_patterns: ["FORBIDDEN"], required_frontmatter: ["name", "description"] }), sha256: "" },
      { name: "prompt_snapshots.json", content: "{}", sha256: "" },
    ] }),
    gateReport: async () => ({ ok: true }),
  };
  const mk = () => createChanges({ memory: new FleetMemoryStore(":memory:"), append: async (e) => void ledger.push(...(e as never)), core: core as never });
  try {
    const service = mk();
    const propose = proposeThroughNode({ bus: () => undefined, intake: () => service.intake, node: "overlord-1" });
    const r = await propose({ kind: "skill", name: cand.name, files: cand.files, rationale: "learned" });
    assert.equal(r.ok, true, r.message);
    assert.equal(r.via, "change_proposal");
    const pending = service.list({ state: "pending" });
    assert.equal(pending.length, 1);
    assert.equal(pending[0]!.proposal_id, r.proposal_id);
    assert.deepEqual(pending[0]!.files.map((f) => f.path).sort(), ["SKILL.md", "ops/search-places.json"]);
    assert.ok(ledger.some((e) => e.kind === "change_proposed"), "change_proposed is on the ledger");
    // the owner's approval is what puts it in fleet memory (and so on the machines); the intake itself writes no skill
    assert.equal(service.store.get(r.proposal_id!)!.state, "pending");
    assert.equal(fs.readdirSync(dir).length, 0, "no skills folder was written");

    // a gate that fails is said in plain words and nothing is left pending
    const failing = mk();
    const badCand = await proposeDriverChange({ app_origin: "https://maps.test", steps: ["Say FORBIDDEN."], ops: [op] });
    const f = await proposeThroughNode({ bus: () => undefined, intake: () => failing.intake })({ kind: "skill", name: badCand.name, files: badCand.files, rationale: "x" });
    assert.equal(f.ok, false);
    assert.match(f.message, /^the change check said: .*FORBIDDEN/);
    // a path the classifier does not take is refused by the intake
    const t2 = await propose({ kind: "skill", name: cand.name, files: [...cand.files, { path: "aux/x.ts", content: "x" }], rationale: "x" });
    assert.equal(t2.ok, false);
    assert.match(t2.message, /T2 change refused/);
    // no intake on this machine (not an overlord): refused, never a direct write
    const none = await proposeThroughNode({ bus: () => undefined, intake: () => null })({ kind: "skill", name: cand.name, files: cand.files, rationale: "x" });
    assert.deepEqual([none.ok, none.message], [false, "this machine has no change check to send it to"]);
  } finally {
    memory.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("cu44: skill test defaultAgent on a node without 'overlord' maps string agent names for nodePaneAgent", async () => {
  const { createAuxTurns, learnDefaultAgent } = await import("./wire_services.ts");
  const turns = await createAuxTurns({
    call: async (m: string) => (m === "agent.list" ? { agents: [{ agent: "coder" }] } : {}),
    onNotification: () => {},
  } as never);
  // Calls the real defaultAgent helper wired into startServices (wire_services.ts:616).
  // Without .map((agent) => ({ agent })), nodePaneAgent returns undefined and learn_trials.ts falls back to 'overlord'.
  assert.equal(await learnDefaultAgent({ listAgents: () => turns.listAgents() }), "coder");

  const multi = await createAuxTurns({
    call: async (m: string) => (m === "agent.list" ? { agents: [{ agent: "coder" }, { agent: "ops" }] } : {}),
    onNotification: () => {},
  } as never);
  assert.equal(
    await learnDefaultAgent({ listAgents: () => multi.listAgents(), configAgent: "ops" }),
    "ops",
  );
});
