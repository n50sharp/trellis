// D96 (Kheira v1.0.4): every skill an exploring session saved gets ONE test run in the same pane, from the skill's start address. It is
// marked working only when the goal was met, else "not working yet" with the plain reason; a skill that could change data is never run;
// the time limit counts (the skills not reached stay untested). A fake app pane (the REAL pane driver snapshot shape), the real
// LearnService and skills store in temp dirs. God's Eye View is only the test app: nothing here is specific to it.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { createLearnWiring, nodeExploreSession, type LearnPaneController } from "./wire_learn.ts";
import { RefStore, renderSnapshot, type SnapshotElementInput } from "../../pane/src/driver/snapshot.ts";

const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));
const NAMES = ["Flights", "Vessels", "Weather", "Upload files", "Layers"];

function fakeApp(names: readonly string[]) {
  const app = "http://gev.test:8080";
  const scope = { paneId: "p1", leaseId: "l1", frameId: "main", documentGeneration: 1 };
  const store = new RefStore();
  let nodes: SnapshotElementInput[] = names.map((n, i): SnapshotElementInput => ({ backendDOMNodeId: i + 1, role: "button", name: n, box: { x: 10 + i * 70, y: 10, w: 60, h: 30 } }));
  const page = { send: async (): Promise<unknown> => ({}), on: (): (() => void) => () => undefined };
  const acts: Array<Record<string, unknown>> = [];
  let pressedName: string | undefined;
  const actor = {
    driver: {
      snapshot: async () => {
        // R115: a press has to show something new or exploring keeps no skill for it (and the test run confirms it)
        const shown: SnapshotElementInput[] = pressedName ? [...nodes, { backendDOMNodeId: 90, role: "heading", name: `${pressedName} details`, box: { x: 10, y: 80, w: 100, h: 30 } }] : nodes;
        const minted = store.replace(scope, shown);
        if (!minted.ok) throw new Error("no refs");
        return renderSnapshot({ url: `${app}/map`, title: "God's Eye View", viewport: { w: 1280, h: 720 }, nodes: shown, headings: [], text: "" }, minted.refs, scope);
      },
    },
    act: async (req: unknown): Promise<{ ok: boolean; result?: string; summary: string }> => {
      acts.push(req as Record<string, unknown>);
      const rq = req as { kind?: string; text?: string; ref?: string };
      if (rq.kind === "navigate") pressedName = undefined;
      if (rq.kind === "click") pressedName = rq.text ?? (rq.ref ? nodes[Number(rq.ref.slice(1)) - 1]?.name : undefined);
      return { ok: true, result: "ok", summary: "done" };
    },
  };
  const ctl: LearnPaneController = {
    list: (agent) => (agent && agent !== "coder" ? [] : [{ pane_id: "p1", title: "God's Eye View", app, agent_id: "coder", source: "owner_open_app", in_canvas: "main" }]),
    get: (id) => (id === "p1" ? { app, actor, page } : undefined),
  };
  return { ctl, acts, start: `${app}/map`, hide: (name: string): void => void (nodes = nodes.filter((n) => n.name !== name)) };
}

function setup() {
  delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-d96-"));
  const pane = fakeApp(NAMES);
  const approvals = createRunApprovals();
  const w = createLearnWiring({ controller: pane.ctl, downloadWaitMs: 5, stateDir: state, append: async () => {}, settleMs: 0, approvals, mode: () => "advisor", machine: () => "effibit01", closePollMs: 20 })!;
  assert.ok(w);
  const port = nodeExploreSession()!;
  const approve = async (): Promise<void> => {
    for (let i = 0; i < 100 && approvals.pending().length < 1; i++) await tick();
    assert.ok(approvals.decide(approvals.pending()[0]!.id, "approve", "owner"));
  };
  /** explore, sweep, finish: what the chat does before the test pass */
  const explored = async () => {
    const started = port.start({ pane_id: "p1", minutes: 15, agent: "missioner" });
    await approve();
    const st = await started;
    const sw = await port.sweep!(st.session_id, 15 * 60_000);
    await port.finish(st.session_id);
    return { st, sw };
  };
  return { pane, w, port, explored, state };
}

/** the clicks of the test pass (an agent's step names its target by ref) */
const clicksSince = (acts: Array<Record<string, unknown>>, from: number): number => acts.slice(from).filter((a) => a["kind"] === "click").length;

test("D96: each saved skill is test-run once from its start address; a working one is marked working, a failing one 'not working yet' with the reason", async () => {
  const t = setup();
  try {
    const { st } = await t.explored();
    assert.equal(typeof t.port.verify, "function");
    // the app changed since the skills were saved: one of the buttons is gone
    t.pane.hide("Weather");
    const before = t.pane.acts.length;
    const runs = await t.port.verify!(st.session_id, 60_000);
    const by = (title: RegExp) => runs.find((r) => title.test(r.title))!;
    assert.equal(by(/Use Flights$/).status, "working");
    // R115: an exploring skill has a done-check ("Flights details" shows), and the test run confirmed it
    assert.equal(by(/Use Flights$/).words, "working");
    assert.equal(by(/Use Vessels$/).status, "working");
    const weather = by(/Use Weather$/);
    assert.equal(weather.status, "not_working");
    assert.match(weather.words, /^not working yet: Step 1: Weather not found on the page/);
    assert.match(weather.words, /The page shows: button "Flights"/); // what the page showed, in role and name
    assert.doesNotMatch(weather.words, /pane_snapshot|pane_act|Finish the goal yourself/); // the owner's words, not the agent hand-over
    // one test run each: every safe skill was started from its start address, and its own button was pressed once
    const after = t.pane.acts.slice(before);
    assert.equal(after.filter((a) => a["kind"] === "navigate" && a["url"] === t.pane.start).length, runs.filter((r) => r.status !== "untested").length);
    // Flights, Vessels and Layers ran their one click; Weather found nothing to click; Upload files was never run
    assert.equal(clicksSince(t.pane.acts, before), 3);
    // the result is kept in the skill's own file, and the learn list shows it
    const list = await fetchList(t);
    assert.equal(list.find((s) => /Use Flights$/.test(s.title))!.test_words.startsWith("working"), true);
    assert.match(list.find((s) => /Use Weather$/.test(s.title))!.test_words, /^not working yet: Step 1/);
  } finally {
    t.w.close();
  }
});

test("D96: a skill that could save, send, delete, upload or type into a password field is never test-run: untested, may change data", async () => {
  const t = setup();
  try {
    const { st } = await t.explored();
    const before = t.pane.acts.length;
    const runs = await t.port.verify!(st.session_id, 60_000);
    const up = runs.find((r) => /Use Upload files$/.test(r.title))!;
    assert.equal(up.status, "untested");
    assert.match(up.words, /^untested: may change data/);
    // the other four skills ran (one click each); the fifth (Upload files) was never pressed
    assert.equal(clicksSince(t.pane.acts, before), 4);
    const list = await fetchList(t);
    assert.match(list.find((s) => /Use Upload files$/.test(s.title))!.test_words, /^untested: may change data/);
  } finally {
    t.w.close();
  }
});

test("D96: the test runs count inside the time limit: with no time left the skills stay untested, and unsafe ones still say may change data", async () => {
  const t = setup();
  try {
    const { st } = await t.explored();
    const before = t.pane.acts.length;
    const runs = await t.port.verify!(st.session_id, 0);
    assert.equal(t.pane.acts.length, before, "nothing was run");
    const flights = runs.find((r) => /Use Flights$/.test(r.title))!;
    assert.equal(flights.status, "untested");
    assert.equal(flights.words, "untested: the time was up");
    assert.match(runs.find((r) => /Use Upload files$/.test(r.title))!.words, /may change data/);
  } finally {
    t.w.close();
  }
});

test("D96: an agent that runs a skill that is not working yet is told to say so; a working skill needs no note", async () => {
  const t = setup();
  try {
    const { st } = await t.explored();
    t.pane.hide("Weather");
    await t.port.verify!(st.session_id, 60_000);
    const list = await fetchList(t);
    const ok = list.find((s) => /Use Flights$/.test(s.title))!;
    assert.equal(ok.test.status, "working");
    const file = await readSkill(t, /Use Weather$/);
    assert.match(file, /Test run: not working yet: Step 1: Weather not found/);
    assert.match(file, /Tell the owner so when you use it/);
    const okFile = await readSkill(t, /Use Flights$/);
    assert.match(okFile, /Test run: working/);
    assert.match(okFile, /you may run it without asking/);
  } finally {
    t.w.close();
  }
});

// ---- the learned skills of the test node, read back through the real store ----
async function fetchList(t: ReturnType<typeof setup>): Promise<Array<{ title: string; test: { status: string }; test_words: string }>> {
  return (await t.w.service.list()) as never;
}
async function readSkill(t: ReturnType<typeof setup>, title: RegExp): Promise<string> {
  const hit = (await t.w.service.list()).find((s) => title.test(s.title))!;
  const stack = [t.state];
  while (stack.length) {
    const d = stack.pop()!;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (p.endsWith(path.join(hit.id, "SKILL.md"))) return fs.readFileSync(p, "utf8");
    }
  }
  throw new Error(`no skill file for ${hit.id}`);
}
