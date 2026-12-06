// R141 (CHANGELOG R141): on the node, (2) a skill saved into the skills folder is test-run right away and becomes "working" only when its
// run works (a skill that could change data is only marked, never clicked); (4) "delete all learned skills" from Agent Chat (app_learn
// delete_all) asks the owner on a card, writes the backup first, then deletes; a "no" deletes nothing. The fake app pane and setup are
// those of wire_learn_checkup.test.ts (the REAL pane driver snapshot shape); the real LearnService, skills store and approvals.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { buildSkillText, deriveGoal, skillId, type LearnedSkillData, type LearnStep } from "../../mission/src/learn/index.ts";
import { agentLearn, createLearnWiring, decodeLearnHint, type LearnPaneController } from "./wire_learn.ts";
import { RefStore, renderSnapshot, type SnapshotElementInput } from "../../pane/src/driver/snapshot.ts";

const ORIGIN = "http://gev.test:8080";
const hint = (h: Record<string, unknown>): string => `wl1:${JSON.stringify(h)}`;
const tgt = (name: string) => ({ role: "button", name, point: { x: 10, y: 10 }, vw: 1280, vh: 720 });
const click = (name: string): LearnStep => ({ kind: "click", target: tgt(name) });
const nap = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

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

function setup(o: { newSkillTestMs?: number } = {}) {
  delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-r141-"));
  const pane = fakeApp();
  const approvals = createRunApprovals();
  const w = createLearnWiring({ controller: pane.ctl, downloadWaitMs: 5, stateDir: state, append: async () => {}, settleMs: 0, approvals, mode: () => "advisor", machine: () => "effibit01", closePollMs: 20, newSkillTestMs: o.newSkillTestMs ?? 0, agentApprovalWaitMs: 5_000 })!;
  assert.ok(w);
  const put = (name: string, steps: LearnStep[]): string => {
    const app = { name: "Flights app", origin: ORIGIN };
    const data: LearnedSkillData = { v: 1, app, name, start_url: `${ORIGIN}/map`, steps, goal: deriveGoal(name, steps) };
    const id = skillId(app, name);
    fs.mkdirSync(path.join(state, "skills", id), { recursive: true });
    fs.writeFileSync(path.join(state, "skills", id, "SKILL.md"), buildSkillText(data));
    return id;
  };
  const read = (id: string): string => fs.readFileSync(path.join(state, "skills", id, "SKILL.md"), "utf8");
  return { pane, w, state, put, read, approvals, exists: (id: string) => fs.existsSync(path.join(state, "skills", id, "SKILL.md")) };
}

test("R141: a skill saved into the folder is test-run right away on the app's pane: working when it works; a risky one is only marked", async () => {
  const t = setup({ newSkillTestMs: 20 });
  try {
    const help = t.put("show help", [click("Help")]);
    const unsafe = t.put("save my settings", [click("DATA LAYERS"), click("Save settings")]);
    for (let i = 0; i < 300 && !/^Test run: working/m.test(t.read(help)); i++) await nap(20);
    assert.match(t.read(help), /^Test run: working/m);
    for (let i = 0; i < 100 && !/may change data/.test(t.read(unsafe)); i++) await nap(20);
    assert.match(t.read(unsafe), /^Test run: untested: may change data/m);
    assert.equal(t.pane.st.clicks.includes("Save settings"), false, "the risky skill was never run");
  } finally {
    t.w.close();
    fs.rmSync(t.state, { recursive: true, force: true });
  }
});

test("R141: 'delete all learned skills' from Agent Chat asks the owner first; yes writes the backup then deletes, no deletes nothing", async () => {
  const t = setup();
  try {
    const help = t.put("show help", [click("Help")]);
    const layers = t.put("open data layers", [click("DATA LAYERS")]);
    assert.deepEqual(decodeLearnHint(hint({ delete_all: true, scope: "here" })).hint, { delete_all: true, scope: "here" });
    // the owner says no
    const no = agentLearn({ action: "start", agent_id: "coder", pane_id: "*", app_name: hint({ delete_all: true }) }) as Promise<{ deleted: string[]; message: string }>;
    for (let i = 0; i < 200 && t.approvals.pending().length < 1; i++) await nap(5);
    const card = t.approvals.pending()[0]!;
    assert.match(card.what, /Delete all 2 learned skills on every machine\? A backup of every one is written first/);
    t.approvals.decide(card.id, "deny", "owner");
    assert.match((await no).message, /said no, so no skill was deleted/);
    assert.ok(t.exists(help) && t.exists(layers));
    // the owner says yes
    const yes = agentLearn({ action: "start", agent_id: "coder", pane_id: "*", app_name: hint({ delete_all: true }) }) as Promise<{ deleted: string[]; backup: string; message: string }>;
    for (let i = 0; i < 200 && t.approvals.pending().length < 1; i++) await nap(5);
    t.approvals.decide(t.approvals.pending()[0]!.id, "approve", "owner");
    const r = await yes;
    assert.deepEqual(r.deleted.sort(), [help, layers].sort());
    assert.ok(!t.exists(help) && !t.exists(layers), "no learned skill is left");
    assert.ok(fs.existsSync(path.join(r.backup, "skills", help, "SKILL.md")), "the backup holds each skill's folder");
    assert.ok(r.backup.startsWith(path.join(t.state, "learned-skills-backup")));
    assert.match(r.message, /deleted 2 learned skills/);
    // nothing left: no card
    const none = (await agentLearn({ action: "start", agent_id: "coder", pane_id: "*", app_name: hint({ delete_all: true }) })) as { message: string };
    assert.match(none.message, /no learned skills to delete/);
    assert.equal(t.approvals.pending().length, 0);
  } finally {
    t.w.close();
    fs.rmSync(t.state, { recursive: true, force: true });
  }
});
