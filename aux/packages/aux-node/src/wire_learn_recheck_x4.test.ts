// v1.1.2 X4 (docs/e2e-effibit01/2026-12-11/explore-causes.md fix 3): the live explore session (start -> sweep -> finish -> recheck -> review,
// wire_learn.ts) re-checks the saved skills that cover items of the app's exploring journal: each runs its OWN saved test through the existing
// test path (service.verify in the same pane; no second runner, no model call), a pass keeps the item covered, a fail marks the skill not
// working; each re-check is a try in the journal (way recheck) and writes one X5 'explore try' line. A skill whose test would change data is
// never re-run, and the time limit still stops the re-checks. A fake app pane; no real app is named.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createLogger, type LogRecord } from "../../aux-sdk/src/log.ts";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { buildSkillText, skillId, type LearnedSkillData } from "../../mission/src/learn/index.ts";
import { exploreSkillId, exploreSkillText, JOURNAL_FILE, journalKey, parseMethod, type Journal } from "../../mission/src/learn/explore_skill.ts";
import { RefStore, renderSnapshot, type SnapshotElementInput } from "../../pane/src/driver/snapshot.ts";
import { createLearnWiring, nodeExploreSession, type LearnPaneController } from "./wire_learn.ts";

const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));
const ORIGIN = "http://fake.test:8080";
const APP = { name: "Fake Shop", origin: ORIGIN };
const BUTTONS = ["Weather", "Traffic", "Alerts", "Ships", "Planes", "Orders"];
/** feature on screen -> the saved skill that covers it and the control its steps press; "show planes" waits for a text the app no longer shows: its test fails */
const COVER: Record<string, { skill: string; press: string; gone?: string }> = {
  Weather: { skill: "show weather", press: "Weather" },
  Traffic: { skill: "show traffic", press: "Traffic" },
  Alerts: { skill: "show alerts", press: "Alerts" },
  Ships: { skill: "show ships", press: "Ships" },
  Planes: { skill: "show planes", press: "Planes", gone: "Planes radar shown" },
  Orders: { skill: "delete orders", press: "Delete orders" },
};

function fakePane() {
  const scope = { paneId: "p1", leaseId: "l1", frameId: "main", documentGeneration: 1 };
  const store = new RefStore();
  const nodes: SnapshotElementInput[] = BUTTONS.map((name, i) => ({ backendDOMNodeId: i + 1, role: "button", name, box: { x: 10, y: 10 + i * 40, w: 120, h: 30 } }));
  const facts = { url: `${ORIGIN}/`, scripts: [], inlineScripts: [], addressKeys: [], storageKeys: [], globals: [], routes: [] };
  const acts: Array<{ kind: string; text?: string }> = [];
  let refs: ReadonlyArray<{ ref: string; name?: string }> = [];
  const page = {
    send: async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
      if (method !== "Runtime.evaluate") return {};
      const e = String(params?.["expression"] ?? "");
      if (e.includes("getEntriesByType")) return { result: { value: JSON.stringify(facts) } };
      return { result: { value: { status: 404, text: "", headers: {} } } };
    },
    on: (): (() => void) => () => undefined,
  };
  const actor = {
    driver: {
      snapshot: async () => {
        const minted = store.replace(scope, nodes);
        if (!minted.ok) throw new Error("no refs");
        const view = renderSnapshot({ url: `${ORIGIN}/`, title: "Fake Shop", viewport: { w: 1280, h: 720 }, nodes, headings: [], text: "" }, minted.refs, scope);
        refs = view.refs;
        return view;
      },
    },
    act: async (req: unknown): Promise<{ ok: boolean; result?: string; summary: string }> => {
      const r = req as Record<string, unknown>;
      const kind = String(r["kind"]);
      const text = typeof r["text"] === "string" ? r["text"] : refs.find((x) => x.ref === r["ref"])?.name;
      acts.push({ kind, ...(text ? { text } : {}) });
      if (kind === "click" && !BUTTONS.includes(text ?? "")) return { ok: false, result: "failed", summary: "not found" };
      return { ok: true, result: "ok", summary: "done" };
    },
  };
  const pane = { app: ORIGIN, actor, page };
  const ctl: LearnPaneController = {
    list: (agent) => (agent && agent !== "coder" ? [] : [{ pane_id: "p1", title: "Fake Shop", app: ORIGIN, agent_id: "coder", source: "owner_open_app", in_canvas: "main" }]),
    get: (id) => (id === "p1" ? pane : undefined),
  };
  return { ctl, acts };
}

/** Six saved skills that tested working, and the app's exploring skill whose journal says each feature is covered by one of them. */
function seedState(stateDir: string): { skillsDir: string; exploreId: string } {
  const skillsDir = path.join(stateDir, "skills");
  const at = "2026-12-10T10:00:00.000Z";
  for (const [, c] of Object.entries(COVER)) {
    const data: LearnedSkillData = {
      v: 1,
      app: APP,
      name: c.skill,
      start_url: `${ORIGIN}/`,
      steps: [{ kind: "navigate", url: `${ORIGIN}/` }, { kind: "click", target: { role: "button", name: c.press, point: { x: 20, y: 20 }, vw: 1280, vh: 720 } }],
      goal: { text: c.skill, ...(c.gone ? { check: { kind: "text" as const, text: c.gone } } : {}) },
      test: { status: "working", at },
    };
    const dir = path.join(skillsDir, skillId(APP, c.skill));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "SKILL.md"), buildSkillText(data));
  }
  const exploreId = exploreSkillId(APP);
  fs.mkdirSync(path.join(skillsDir, exploreId, "references"), { recursive: true });
  fs.writeFileSync(path.join(skillsDir, exploreId, "SKILL.md"), exploreSkillText(APP, exploreId, parseMethod(undefined)));
  const items: Journal["items"] = {};
  for (const [name, c] of Object.entries(COVER)) {
    items[journalKey("feature", name)] = { name, kind: "feature", last: "covered", skill: c.skill, runs: 1, first_run: 1, last_run: 1, ways: [{ way: "click", outcome: "covered", at, run: 1, presses: 1 }] };
  }
  const journal: Journal = { v: 1, app: APP.name, runs: 1, updated_at: at, items };
  fs.writeFileSync(path.join(skillsDir, exploreId, JOURNAL_FILE), JSON.stringify(journal));
  return { skillsDir, exploreId };
}

function setup() {
  delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "learn-x4-recheck-"));
  const files = seedState(stateDir);
  const pane = fakePane();
  const approvals = createRunApprovals();
  const records: LogRecord[] = [];
  const logger = createLogger({ sinks: [(r) => records.push(r)] });
  const w = createLearnWiring({ controller: pane.ctl, downloadWaitMs: 5, stateDir, append: async () => {}, settleMs: 0, approvals, mode: () => "advisor", machine: () => "testbox", closePollMs: 20, logger })!;
  assert.ok(w);
  const port = nodeExploreSession()!;
  const start = async () => {
    const started = port.start({ pane_id: "p1", minutes: 8, agent: "coder" });
    for (let i = 0; i < 100 && approvals.pending().length < 1; i++) await tick();
    assert.equal(approvals.pending().length, 1, "one approval for the whole run");
    assert.ok(approvals.decide(approvals.pending()[0]!.id, "approve", "owner"));
    return started;
  };
  const close = (): void => {
    w.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  };
  return { ...files, pane, port, start, records, close, approvals };
}

const journalAt = (t: ReturnType<typeof setup>): Journal => JSON.parse(fs.readFileSync(path.join(t.skillsDir, t.exploreId, JOURNAL_FILE), "utf8")) as Journal;

test("X4: 5 covered features with working skills give 5 re-check tries through the skill test path (4 pass, 1 fails -> not working); the change-data skill is not re-run", async () => {
  const t = setup();
  try {
    const st = await t.start();
    assert.ok(st.method, "the app's exploring skill was read");
    const sw = await t.port.sweep!(st.session_id, 5 * 60_000);
    assert.equal(t.pane.acts.filter((a) => a.kind === "click").length, 0, `nothing is pressed in the pass: ${JSON.stringify(t.pane.acts)}`);
    assert.deepEqual((sw as { rechecks?: Array<{ name: string }> }).rechecks?.map((r) => r.name).sort(), [...BUTTONS].sort());
    await t.port.finish(st.session_id);
    const from = t.pane.acts.length;
    const runs = await t.port.recheck!(st.session_id, 60_000);
    const by = new Map(runs.map((r) => [r.name, r]));
    for (const n of ["Weather", "Traffic", "Alerts", "Ships"]) assert.equal(by.get(n)?.result, "works", `${n}: ${JSON.stringify(by.get(n))}`);
    assert.equal(by.get("Planes")?.result, "failed", JSON.stringify(by.get("Planes")));
    assert.equal(by.get("Orders")?.result, "unsafe", JSON.stringify(by.get("Orders")));
    const during = t.pane.acts.slice(from);
    assert.ok(during.some((a) => a.kind === "click" && a.text === "Weather"), "the saved test really ran in the pane");
    assert.ok(!during.some((a) => a.text === "Delete orders"), "a skill whose test would change data is never re-run");

    // one X5 'explore try' line per re-check that ran (way recheck), with the origin only
    const tries = t.records.filter((r) => r.msg === "explore try" && r.way === "recheck");
    assert.equal(tries.length, 5, JSON.stringify(tries));
    assert.equal(tries.filter((r) => r.outcome === "covered").length, 4);
    assert.equal(tries.filter((r) => r.outcome === "failed").length, 1);
    assert.ok(tries.every((r) => r.origin === ORIGIN && r.presses === 0 && typeof r.seconds === "number"));

    // the failed one: the skill is "not working" (as a test run marks it)
    const planes = fs.readFileSync(path.join(t.skillsDir, skillId(APP, "show planes"), "SKILL.md"), "utf8");
    assert.match(planes, /not_working/);

    // the review: each re-check is a try in the journal (way recheck); the closing counts
    const c = await t.port.review!(st.session_id, []);
    assert.deepEqual(c?.tries, { tries: 5, newItems: 0, rechecks: 5, stillWork: 4, failed: 1, notReached: 0, unsafe: 1 });
    const j = journalAt(t);
    for (const n of ["Weather", "Traffic", "Alerts", "Ships"]) {
      const e = j.items[journalKey("feature", n)]!;
      assert.equal(e.last, "covered", n);
      assert.deepEqual(e.ways.map((a) => [a.way, a.outcome]), [["click", "covered"], ["recheck", "covered"]], n);
    }
    assert.equal(j.items[journalKey("feature", "Planes")]!.last, "failed");
    assert.equal(j.items[journalKey("feature", "Orders")]!.last, "covered");
    assert.deepEqual(j.items[journalKey("feature", "Orders")]!.ways.map((a) => a.way), ["click"], "the change-data skill got no try");
    assert.equal(t.approvals.pending().length, 0, "no second approval");
  } finally {
    t.close();
  }
});

test("X4: the time limit still stops the run: with no time left the re-checks are not run and the journal is unchanged", async () => {
  const t = setup();
  try {
    const before = journalAt(t);
    const st = await t.start();
    await t.port.sweep!(st.session_id, 5 * 60_000);
    await t.port.finish(st.session_id);
    const from = t.pane.acts.length;
    const runs = await t.port.recheck!(st.session_id, 0);
    assert.equal(t.pane.acts.slice(from).length, 0, "nothing ran");
    assert.deepEqual(runs.map((r) => r.result).sort(), ["not_reached", "not_reached", "not_reached", "not_reached", "not_reached", "unsafe"]);
    assert.equal(t.records.filter((r) => r.msg === "explore try" && r.way === "recheck").length, 0);
    const c = await t.port.review!(st.session_id, []);
    assert.equal(c?.tries?.rechecks, 0);
    assert.equal(c?.tries?.notReached, 5);
    const j = journalAt(t);
    for (const n of BUTTONS) assert.deepEqual(j.items[journalKey("feature", n)]!.ways, before.items[journalKey("feature", n)]!.ways, n);
  } finally {
    t.close();
  }
});
