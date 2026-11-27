// Card t_fc4168fa: paneAppHost reuses a task's pane per app and closes the task's panes at task end; owner panes stay.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { PaneController } from "../../pane/src/controller/pane.ts";
import { fakeCore } from "../../pane/src/controller/fake.ts";
import { paneAppHost } from "./wire_services.ts";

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
