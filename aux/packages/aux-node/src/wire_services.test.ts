// Card t_fc4168fa: paneAppHost reuses a task's pane per app; close(pane) closes one task's panes, owner panes stay.
// R68: a task's end closes nothing (the runner does not call close); only the owner's clean-up step does (closeMission).
import assert from "node:assert/strict";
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

const open = (h: ReturnType<typeof paneAppHost>, task_id: string, url: string) =>
  h.open({ agentId: "a", sessionId: "s", source: "web", url, mission_id: "m1", task_id });

describe("paneAppHost", () => {
  test("reuses the task's pane for the same app, new pane for another app or task", async () => {
    const ctl = new PaneController({ api: fakeCore().api });
    const h = paneAppHost(ctl);
    const a = await open(h, "t1", "https://shop.example.test/orders");
    const b = await open(h, "t1", "https://shop.example.test/other");
    const c = await open(h, "t2", "https://shop.example.test/orders");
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
    const other = await open(h, "t2", "https://shop.example.test/");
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
