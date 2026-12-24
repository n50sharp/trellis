// D102 (Kheira v1.0.4): the agent's skill check-up on the node: app_learn start with the "checkup" hint (the tool's request) refiles,
// test-runs and merges the skills in the real skills store on disk, through the agent's own panes, and answers one plain summary.
// A fake app pane (the REAL pane driver snapshot shape), the real LearnService and skills store in a temp dir. "Flights app" is only
// the test app.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { buildSkillText, deriveGoal, skillId, type LearnedSkillData, type LearnStep } from "../../mission/src/learn/index.ts";
import { agentLearn, createLearnWiring, type LearnPaneController } from "./wire_learn.ts";
import { RefStore, renderSnapshot, type SnapshotElementInput } from "../../pane/src/driver/snapshot.ts";

const ORIGIN = "http://gev.test:8080";
const hint = (h: Record<string, unknown>): string => `wl1:${JSON.stringify(h)}`;
const tgt = (name: string) => ({ role: "button", name, point: { x: 10, y: 10 }, vw: 1280, vh: 720 });
const click = (name: string): LearnStep => ({ kind: "click", target: tgt(name) });

function fakeApp() {
  const scope = { paneId: "p1", leaseId: "l1", frameId: "main", documentGeneration: 1 };
  const store = new RefStore();
  const st = { open: false, clicks: [] as string[], navigated: [] as string[] };
  let last: Array<{ ref: string; name: string }> = [];
  const names = (): string[] => ["DATA LAYERS", "Help", "Save settings", ...(st.open ? ["Weather"] : [])];
  const driver = {
    snapshot: async () => {
      const nodes = names().map((n, i): SnapshotElementInput => ({ backendDOMNodeId: i + 1, role: "button", name: n, box: { x: 10 + i * 70, y: 10, w: 60, h: 30 } }));
      const minted = store.replace(scope, nodes);
      if (!minted.ok) throw new Error("no refs");
      const snap = renderSnapshot({ url: `${ORIGIN}/map`, title: "Flights app", viewport: { w: 1280, h: 720 }, nodes, headings: [], text: "" }, minted.refs, scope);
      last = snap.refs.map((r) => ({ ref: r.ref, name: r.name }));
      return snap;
    },
  };
  const actor = {
    driver,
    act: async (req: unknown): Promise<{ ok: boolean; result?: string; summary: string }> => {
      const r = req as Record<string, unknown>;
      if (r["kind"] === "navigate") {
        st.navigated.push(String(r["url"]));
        st.open = false;
        return { ok: true, result: "ok", summary: "opened" };
      }
      if (r["kind"] !== "click") return { ok: true, result: "ok", summary: "done" };
      if (last.length === 0) await driver.snapshot();
      const hit = last.find((x) => (r["ref"] ? x.ref === r["ref"] : x.name === r["text"]));
      if (!hit) return { ok: false, result: "failed", summary: "not found" };
      st.clicks.push(hit.name);
      if (hit.name === "DATA LAYERS") st.open = !st.open;
      return { ok: true, result: "ok", summary: `clicked ${hit.name}` };
    },
  };
  const page = { send: async (): Promise<unknown> => ({}), on: (): (() => void) => () => undefined };
  const ctl: LearnPaneController = {
    list: (agent) => (agent && agent !== "coder" ? [] : [{ pane_id: "p1", title: "Flights app", app: ORIGIN, agent_id: "coder", source: "owner_open_app", in_canvas: "main" }]),
    get: (id) => (id === "p1" ? { app: ORIGIN, actor, page } : undefined),
  };
  return { ctl, st };
}

function setup(o: { pane?: boolean } = {}) {
  delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-d102-"));
  const pane = fakeApp();
  const w = createLearnWiring({ controller: o.pane === false ? { list: () => [], get: () => undefined } : pane.ctl, downloadWaitMs: 5, stateDir: state, append: async () => {}, settleMs: 0, approvals: createRunApprovals(), mode: () => "advisor", machine: () => "effibit01", closePollMs: 20 })!;
  assert.ok(w);
  const put = (appName: string, name: string, steps: LearnStep[]): string => {
    const app = { name: appName, origin: ORIGIN };
    const data: LearnedSkillData = { v: 1, app, name, start_url: `${ORIGIN}/map`, steps, goal: deriveGoal(name, steps) };
    const id = skillId(app, name);
    const dir = path.join(state, "skills", id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "SKILL.md"), buildSkillText(data));
    return id;
  };
  const read = (id: string): string => fs.readFileSync(path.join(state, "skills", id, "SKILL.md"), "utf8");
  return { pane, w, state, put, read, exists: (id: string) => fs.existsSync(path.join(state, "skills", id, "SKILL.md")) };
}

const ask = (h: Record<string, unknown> = { checkup: true }) => agentLearn({ action: "start", agent_id: "coder", pane_id: "*", app_name: hint(h) }) as Promise<{ checkup: boolean; summary: string; refiled: unknown[]; merged: Array<{ alias: string }> }>;

test("D102: 'check my skills' on the node refiles, merges with an alias, test-runs the safe ones, never the unsafe, and answers one plain summary", async () => {
  const t = setup();
  try {
    const help = t.put("Flights app", "show help", [click("Help")]);
    const copy = t.put("gev.test:8080", "show the help", [click("Help")]);
    const unsafe = t.put("Flights app", "save my settings", [click("DATA LAYERS"), click("Save settings")]);
    const r = await ask();
    assert.equal(r.checkup, true);
    assert.equal(r.refiled.length, 1);
    assert.deepEqual(r.merged.map((m) => m.alias), ["show the help"]);
    assert.equal(t.exists(copy), false, "the copy left the active skills (the archive keeps it)");
    assert.match(t.read(help), /Also called: show the help/);
    assert.match(t.read(help), /Test run: working/);
    assert.match(t.read(unsafe), /Test run: untested: may change data/);
    assert.deepEqual(t.pane.st.clicks.filter((c) => c === "Save settings"), [], "the unsafe skill's button was never clicked");
    assert.ok(t.pane.st.navigated.length >= 1, "the skill was started from its start address");
    assert.match(r.summary, /Skill check-up for all your apps/);
    assert.match(r.summary, /Working \(1\)/);
    assert.match(r.summary, /Not tested because it could change something \(1\)/);
    assert.match(r.summary, /Nothing was deleted/);
  } finally {
    t.w.close();
  }
});

test("D102: without the app open the node tests nothing and names the app to open; merge:false merges nothing; the app name picks one app", async () => {
  const t = setup({ pane: false });
  try {
    const help = t.put("Flights app", "show help", [click("Help")]);
    const copy = t.put("Flights app", "help please", [click("Help")]);
    const r = await ask({ checkup: true, merge: false });
    assert.match(r.summary, /Open Flights app and ask me again/);
    assert.equal(t.exists(help) && t.exists(copy), true);
    assert.deepEqual(r.merged, []);
    const one = await ask({ checkup: true, app: "no such app" });
    assert.match(one.summary, /no learned skills to check/);
  } finally {
    t.w.close();
  }
});
