// D97 (Kheira v1.0.4): when an agent's run_skill hands the goal over (needs_agent) and the agent then reaches the goal another way, the
// agent's pane actions become the skill's new steps (version + 1, the old steps kept in the skill's folder). A fake app pane (the REAL
// pane driver snapshot shape), the real LearnService and skills store in a temp dir. God's Eye View is only the test app.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { buildSkillText, deriveGoal, type LearnStep } from "../../mission/src/learn/index.ts";
import { agentLearn, createLearnWiring, type LearnPaneController } from "./wire_learn.ts";
import { RefStore, renderSnapshot, type SnapshotElementInput } from "../../pane/src/driver/snapshot.ts";
import { type ActInterceptor } from "../../pane/src/controller/act.ts";

const NAME = "turn on live flight";
const ID = "learned-flights-app-turn-on-live-flight";
const tgt = (name: string) => ({ role: "button", name, point: { x: 10, y: 10 }, vw: 1280, vh: 720 });
const OLD: LearnStep[] = [
  { kind: "click", target: tgt("DATA LAYERS") },
  { kind: "click", target: tgt("Live Flights: OFF") },
  { kind: "click", target: tgt("DATA LAYERS") },
];

/** A map app whose switch was renamed since the skill was recorded: "All flights: OFF" (it was "Live Flights: OFF"). */
function fakeApp() {
  type Outcome = { ok: boolean; result?: string; summary: string };
  const app = "http://gev.test:8080";
  const scope = { paneId: "p1", leaseId: "l1", frameId: "main", documentGeneration: 1 };
  const store = new RefStore();
  const st = { open: false, flights: false, clicks: [] as string[] };
  let last: Array<{ ref: string; name: string }> = [];
  const names = (): string[] => ["DATA LAYERS", "Help", "Save settings", ...(st.open ? [`All flights: ${st.flights ? "ON" : "OFF"}`] : [])];
  const interceptors: Array<ActInterceptor<unknown, Outcome, unknown>> = [];
  const stats = { registered: 0, disposed: 0, ran: 0, active: () => interceptors.length };
  const driver = {
    snapshot: async () => {
      const nodes = names().map((n, i): SnapshotElementInput => ({ backendDOMNodeId: i + 1, role: "button", name: n, box: { x: 10 + i * 70, y: 10, w: 60, h: 30 } }));
      const minted = store.replace(scope, nodes);
      if (!minted.ok) throw new Error("no refs");
      const snap = renderSnapshot({ url: `${app}/map`, title: "God's Eye View", viewport: { w: 1280, h: 720 }, nodes, headings: [], text: "" }, minted.refs, scope);
      last = snap.refs.map((r) => ({ ref: r.ref, name: r.name }));
      for (const i of [...interceptors]) {
        try {
          i.onSnapshot?.(snap);
        } catch {
          // ignore snapshot observer errors like PaneActor
        }
      }
      return snap;
    },
  };
  const rawAct = async (req: Record<string, unknown>): Promise<Outcome> => {
    if (req["kind"] !== "click") return { ok: true, result: "ok", summary: "done" };
    if (last.length === 0) await driver.snapshot();
    const hit = last.find((r) => (req["ref"] ? r.ref === req["ref"] : r.name === req["text"]));
    if (!hit) return { ok: false, result: "failed", summary: "not found" };
    st.clicks.push(hit.name);
    if (hit.name === "DATA LAYERS") st.open = !st.open;
    if (hit.name.startsWith("All flights")) st.flights = !st.flights;
    return { ok: true, result: "ok", summary: `clicked ${hit.name}` };
  };
  const actor = {
    driver,
    use(i: ActInterceptor<unknown, Outcome, unknown>): () => void {
      interceptors.push(i);
      stats.registered++;
      let on = true;
      return () => {
        if (!on) return;
        on = false;
        const idx = interceptors.indexOf(i);
        if (idx >= 0) interceptors.splice(idx, 1);
        stats.disposed++;
      };
    },
    async act(req: unknown, opts: { intent?: string; signal?: AbortSignal } = {}): Promise<Outcome> {
      const call = { request: req, opts, act: (r: unknown) => rawAct(r as Record<string, unknown>) };
      const passed: Array<ActInterceptor<unknown, Outcome, unknown>> = [];
      let out: Outcome | undefined;
      for (const i of [...interceptors]) {
        stats.ran++;
        const r = await i.before?.(call);
        if (r) {
          out = r;
          break;
        }
        passed.push(i);
      }
      out ??= await rawAct(req as Record<string, unknown>);
      for (const i of passed.reverse()) out = (await i.after?.(call, out)) ?? out;
      return out;
    },
  };
  const original = actor.act;
  const page = { send: async (): Promise<unknown> => ({}), on: (): (() => void) => () => undefined };
  const ctl: LearnPaneController = {
    list: () => [{ pane_id: "p1", title: "Flights app", app, agent_id: "coder", source: "owner_open_app", in_canvas: "main" }],
    get: (id) => (id === "p1" ? { app, actor, page } : undefined),
  };
  return { ctl, actor, original, st, interceptors: stats };
}

function setup(opts: { steps?: LearnStep[] } = {}) {
  delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-d97-"));
  const pane = fakeApp();
  const w = createLearnWiring({ controller: pane.ctl, downloadWaitMs: 5, stateDir: state, append: async () => {}, settleMs: 0, approvals: createRunApprovals(), mode: () => "advisor", machine: () => "effibit01", closePollMs: 20 })!;
  assert.ok(w);
  const steps = opts.steps ?? OLD;
  const data = { v: 1 as const, app: { name: "Flights app", origin: "http://gev.test:8080" }, name: NAME, start_url: "http://gev.test:8080/map", steps, goal: deriveGoal(NAME, steps) };
  const dir = path.join(state, "skills", ID);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), buildSkillText(data));
  /** the agent's run_skill, as the node's skill runner runs it (the actor is busy with the run_skill act itself) */
  const run = () => w.runSkill({ name: NAME, pane_id: "p1", view: () => pane.actor.driver.snapshot() as never, step: (req: Record<string, unknown>) => pane.original(req) as never } as never);
  return { pane, w, state, dir, run };
}

test("D97: after a hand-over, the agent's confirmed finish updates the skill on disk (old version kept) and the owner gets one plain line", async () => {
  const t = setup();
  try {
    const r = await t.run();
    assert.equal(r.status, "failed");
    assert.match(r.message, /keep the steps you take/i);
    assert.equal(t.pane.actor.act, t.pane.original, "actor.act is never swapped by hand");
    assert.equal(t.pane.interceptors.active(), 1, "the hand-over registers an interceptor");
    // the agent works through the pane's own act (pane_act)
    const a = await t.pane.actor.act({ kind: "click", text: "All flights: OFF" });
    assert.equal(a.ok, true);
    assert.match(a.summary, /I updated the skill Flights app: turn on live flight: the page had changed\.$/);
    assert.equal(t.pane.actor.act, t.pane.original, "actor.act stays untouched");
    assert.ok(t.pane.interceptors.ran >= 1, "the repair interceptor ran");
    assert.equal(t.pane.interceptors.active(), 0, "the repair interceptor is disposed");
    assert.equal(t.pane.interceptors.disposed, 1);
    const file = fs.readFileSync(path.join(t.dir, "SKILL.md"), "utf8");
    assert.match(file, /Steps version: 2/);
    assert.match(file, /2\. Click button "All flights: OFF"/);
    assert.match(file, /Test run: working/);
    const kept = JSON.parse(fs.readFileSync(path.join(t.dir, "references", "steps-v1.json"), "utf8")) as { steps: LearnStep[] };
    assert.equal(kept.steps.length, 3);
    // the next run takes the new steps and says what it confirmed
    t.pane.st.open = false;
    t.pane.st.flights = false;
    t.pane.st.clicks.length = 0;
    const again = await t.run();
    assert.equal(again.status, "done", again.message);
    assert.match(again.message, /Confirmed: All flights: ON/);
    assert.deepEqual(t.pane.st.clicks, ["DATA LAYERS", "All flights: OFF"]);
  } finally {
    t.w.close();
  }
});

test("D97: no repair when the goal is not confirmed; the skill file stays as it was and the hand-over ends with the wiring", async () => {
  const t = setup();
  try {
    const before = fs.readFileSync(path.join(t.dir, "SKILL.md"), "utf8");
    await t.run();
    assert.equal(t.pane.actor.act, t.pane.original, "actor.act is never swapped by hand");
    assert.equal(t.pane.interceptors.active(), 1, "the hand-over registers an interceptor");
    const a = await t.pane.actor.act({ kind: "click", text: "Help" });
    assert.equal(a.summary, "clicked Help");
    assert.equal(fs.readFileSync(path.join(t.dir, "SKILL.md"), "utf8"), before);
    assert.equal(fs.existsSync(path.join(t.dir, "references")), false);
  } finally {
    t.w.close();
  }
  assert.equal(t.pane.actor.act, t.pane.original, "closing the wiring leaves actor.act untouched");
  assert.ok(t.pane.interceptors.ran >= 1, "the repair interceptor ran");
  assert.equal(t.pane.interceptors.active(), 0, "closing the wiring disposes the repair interceptor");
  assert.equal(t.pane.interceptors.disposed, 1);
});

test("D97: an agent that saved something on the way never repairs the skill from that turn", async () => {
  const t = setup();
  try {
    const before = fs.readFileSync(path.join(t.dir, "SKILL.md"), "utf8");
    await t.run();
    await t.pane.actor.act({ kind: "click", text: "Save settings" });
    const a = await t.pane.actor.act({ kind: "click", text: "All flights: OFF" });
    assert.equal(a.summary, "clicked All flights: OFF");
    assert.equal(t.pane.st.flights, true, "the goal was reached");
    assert.equal(fs.readFileSync(path.join(t.dir, "SKILL.md"), "utf8"), before);
  } finally {
    t.w.close();
  }
});

// D102 review fix: a skill whose check-up test run stops on a page that changed is handed to the agent like a run_skill is (D97).
const checkup = () => agentLearn({ action: "start", agent_id: "coder", pane_id: "*", app_name: `wl1:${JSON.stringify({ checkup: true })}` }) as Promise<{ summary: string; notWorking: Array<{ title: string }>; handOver: Array<{ title: string; pane_id: string }> }>;

test("D102: a check-up test run that cannot finish hands the goal to the agent, and its confirmed finish repairs the skill", async () => {
  const t = setup();
  try {
    const r = await checkup();
    assert.deepEqual(r.notWorking.map((x) => x.title), ["Flights app: turn on live flight"]);
    assert.deepEqual(r.handOver.map((x) => x.pane_id), ["p1"]);
    assert.match(r.summary, /I can mend "Flights app: turn on live flight" now/);
    assert.match(fs.readFileSync(path.join(t.dir, "SKILL.md"), "utf8"), /Test run: not working/);
    assert.equal(t.pane.actor.act, t.pane.original, "actor.act is never swapped by hand");
    assert.equal(t.pane.interceptors.active(), 1, "the check-up hand-over registers an interceptor");
    const a = await t.pane.actor.act({ kind: "click", text: "All flights: OFF" });
    assert.match(a.summary, /I updated the skill Flights app: turn on live flight: the page had changed\.$/);
    assert.equal(t.pane.actor.act, t.pane.original, "actor.act stays untouched");
    assert.ok(t.pane.interceptors.ran >= 1, "the repair interceptor ran");
    assert.equal(t.pane.interceptors.active(), 0, "the repair interceptor is disposed");
    assert.equal(t.pane.interceptors.disposed, 1);
    const file = fs.readFileSync(path.join(t.dir, "SKILL.md"), "utf8");
    assert.match(file, /Steps version: 2/);
    assert.match(file, /Test run: working/);
    assert.equal(fs.existsSync(path.join(t.dir, "references", "steps-v1.json")), true, "the old steps are kept");
  } finally {
    t.w.close();
  }
});

test("D102: a check-up repair follows the same rules: nothing is repaired when the agent saved something on the way", async () => {
  const t = setup();
  try {
    const before = fs.readFileSync(path.join(t.dir, "SKILL.md"), "utf8");
    await checkup();
    assert.equal(t.pane.actor.act, t.pane.original, "actor.act is never swapped by hand");
    assert.equal(t.pane.interceptors.active(), 1, "the hand-over registers an interceptor");
    await t.pane.actor.act({ kind: "click", text: "Save settings" });
    const b = await t.pane.actor.act({ kind: "click", text: "All flights: OFF" });
    assert.doesNotMatch(b.summary, /I updated/);
    const file = fs.readFileSync(path.join(t.dir, "SKILL.md"), "utf8");
    assert.match(file, /Test run: not working/);
    assert.doesNotMatch(file, /Steps version: 2/);
    assert.notEqual(file, before, "only the test result was written");
  } finally {
    t.w.close();
  }
  assert.equal(t.pane.actor.act, t.pane.original);
  assert.ok(t.pane.interceptors.ran >= 1);
  assert.equal(t.pane.interceptors.active(), 0);
  assert.equal(t.pane.interceptors.disposed, 1);
});

test("N16c: a hand-over repair runs through the interceptor, disposes itself when repairing() turns off, and never swaps actor.act by hand", async () => {
  const t = setup();
  try {
    await t.run();
    assert.equal(t.pane.actor.act, t.pane.original);
    assert.equal(t.pane.interceptors.active(), 1);
    t.w.service.stopRepair("p1");
    const a = await t.pane.actor.act({ kind: "click", text: "All flights: OFF" });
    assert.equal(a.ok, true);
    assert.equal(a.summary, "clicked All flights: OFF");
    assert.equal(t.pane.interceptors.active(), 0);
    assert.equal(t.pane.interceptors.disposed, 1);
    assert.equal(t.pane.actor.act, t.pane.original);
    assert.doesNotMatch(fs.readFileSync(path.join(t.dir, "SKILL.md"), "utf8"), /Steps version: 2/);
  } finally {
    t.w.close();
  }
});
