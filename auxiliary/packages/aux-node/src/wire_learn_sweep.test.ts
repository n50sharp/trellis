// R110b (Kheira v1.0.4): exploring really sweeps the feature list at runtime. A fake app pane (the REAL pane driver snapshot shape) with 12
// clickable features: the running explore session builds the list from what it sees, nodeExploreSession().sweep presses each one through the
// guarded + recorded pane act and saves one skill per feature (real LearnService + skills store in temp dirs), and every path uses the
// 15 minute default / 30 minute max limit.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { openNodeDb } from "@trellis/memory";
import { exploreClosing, type SweepSummary } from "../../mission/src/assist/explore_chat.ts";
import { buildSkillText, skillId, type LearnedSkillData } from "../../mission/src/learn/index.ts";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { agentLearn, createLearnWiring, nodeExploreSession, type LearnPaneController } from "./wire_learn.ts";
import { RefStore, renderSnapshot, type SnapshotElementInput } from "../../pane/src/driver/snapshot.ts";

// D108j: exploring reads and puts back the site's saved state through the page session; this fake site has saved nothing
const savedNothing = async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
  if (method === "Network.getAllCookies") return { cookies: [] };
  const e = String(params?.["expression"] ?? "");
  return method === "Runtime.evaluate" ? { result: { value: e.includes("JSON.stringify") ? '{"local":[],"session":[]}' : true } } : {};
};

const hint = (h: Record<string, unknown>): string => `wl1:${JSON.stringify(h)}`;

const FEATURES = ["Flights", "Vessels", "Satellites", "Weather", "Stories", "Library", "Contacts", "Utilities", "Search tools", "Draw", "Layers", "Time line"];

function featurePane(names: readonly string[]) {
  const app = "http://gev.test:8080";
  const scope = { paneId: "p1", leaseId: "l1", frameId: "main", documentGeneration: 1 };
  const store = new RefStore();
  // two screens: the map (the features asked for) and a settings page (only reachable by its address)
  const screens: Record<string, { url: string; nodes: SnapshotElementInput[] }> = {
    map: {
      url: `${app}/map`,
      nodes: [
        ...names.map((n, i): SnapshotElementInput => ({ backendDOMNodeId: i + 1, role: i % 3 === 0 ? "switch" : "button", name: n, box: { x: 10 + i * 70, y: 10, w: 60, h: 30 } })),
        { backendDOMNodeId: 99, role: "button", name: "Delete everything", box: { x: 10, y: 80, w: 60, h: 30 } },
      ],
    },
    settings: {
      url: `${app}/settings`,
      nodes: [
        { backendDOMNodeId: 201, role: "button", name: "Theme", box: { x: 10, y: 10, w: 60, h: 30 } },
        { backendDOMNodeId: 202, role: "button", name: "Units", box: { x: 80, y: 10, w: 60, h: 30 } },
      ],
    },
  };
  let screen = "map";
  // R115: a press has to show something (a label that was not there) or exploring keeps no skill for it: a pressed feature shows "<name> details"
  let pressed: string | undefined;
  const page = { send: savedNothing, on: (): (() => void) => () => undefined };
  const acts: Array<Record<string, unknown>> = [];
  const actor = {
    driver: {
      snapshot: async () => {
        const sc = screens[screen]!;
        const nodes: SnapshotElementInput[] = pressed ? [...sc.nodes, { backendDOMNodeId: 500, role: "heading", name: `${pressed} details`, box: { x: 10, y: 140, w: 120, h: 30 } }] : sc.nodes;
        const minted = store.replace(scope, nodes);
        if (!minted.ok) throw new Error("no refs");
        return renderSnapshot({ url: sc.url, title: "God's Eye View", viewport: { w: 1280, h: 720 }, nodes, headings: [], text: "" }, minted.refs, scope);
      },
    },
    act: async (req: unknown): Promise<{ ok: boolean; result?: string; summary: string }> => {
      acts.push(req as Record<string, unknown>);
      const r = req as Record<string, unknown>;
      if (r["kind"] === "navigate") {
        screen = Object.keys(screens).find((k) => screens[k]!.url === r["url"]) ?? screen;
        pressed = undefined; // a fresh load
      }
      if (r["kind"] === "click" && typeof r["text"] === "string") pressed = pressed === r["text"] ? undefined : r["text"];
      return { ok: true, result: "ok", summary: "done" };
    },
  };
  const pane = { app, actor, page };
  const ctl: LearnPaneController = {
    list: (agent) => (agent && agent !== "coder" ? [] : [{ pane_id: "p1", title: "God's Eye View", app, agent_id: "coder", source: "owner_open_app", in_canvas: "main" }]),
    get: (id) => (id === "p1" ? pane : undefined),
  };
  return { ctl, acts, actor, goTo: (s: string): void => void (screen = s) };
}

function setup(names: readonly string[] = FEATURES) {
  delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-r110b-"));
  const pane = featurePane(names);
  const approvals = createRunApprovals();
  const w = createLearnWiring({
    controller: pane.ctl,
    downloadWaitMs: 5,
    stateDir: state,
    append: async () => {},
    settleMs: 0,
    approvals,
    mode: () => "advisor",
    machine: () => "effibit01",
    closePollMs: 20,
  })!;
  assert.ok(w);
  const port = nodeExploreSession()!;
  assert.ok(port);
  return { pane, w, port, approvals };
}

/** K2: exploring that was not typed on this machine asks its owner first: approve the one card. */
async function approveCard(approvals: ReturnType<typeof createRunApprovals>): Promise<void> {
  for (let i = 0; i < 1000 && approvals.pending().length === 0; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(approvals.pending().length, 1, "one approval card");
  assert.ok(approvals.decide(approvals.pending()[0]!.id, "approve", "owner"));
}

test("R110b: every start path uses 15 minutes by default and 30 at most, the owner's own minutes win inside that", async () => {
  for (const [minutes, want] of [[undefined, 15], [40, 30], [20, 20], [1, 1]] as const) {
    const t = setup();
    try {
      const go = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({ explore: true, ...(minutes !== undefined ? { minutes } : {}) }) });
      await approveCard(t.approvals);
      const st = (await go) as Record<string, any>;
      assert.deepEqual(t.approvals.pending(), [], "the one card is answered (K2)");
      const left = Date.parse(String(st["ends_at"])) - Date.now();
      assert.ok(Math.abs(left - want * 60_000) < 5_000, `minutes=${minutes}: ${left} ms left, wanted about ${want} min`);
    } finally {
      t.w.close();
    }
  }
});

test("R110b: the live explore session builds the feature list and the sweep saves one skill per feature (12 features -> 12 skills), never pressing Delete", async () => {
  const t = setup();
  try {
    const st = await t.port.start({ asked_here: true, pane_id: "p1", minutes: 15, agent: "missioner" });
    assert.equal(typeof t.port.sweep, "function");
    const out = await t.port.sweep!(st.session_id, 15 * 60_000);
    assert.equal(out.saved.length, 12, out.message);
    assert.deepEqual(out.skipped, []);
    const pressed = t.pane.acts.filter((a) => a["kind"] === "click").map((a) => String(a["text"]));
    for (const n of FEATURES) assert.ok(pressed.includes(n), `${n} was pressed: ${pressed.join(",")}`);
    assert.ok(!pressed.some((n) => /Delete/.test(n)));
    const end = await t.port.finish(st.session_id);
    assert.equal(end.saved.length, 12, JSON.stringify(end.saved.map((s) => s.title)));
    assert.equal(new Set(end.saved.map((s) => s.title)).size, 12);
    assert.ok(end.saved.some((s) => s.title === "Gods Eye View: Use Vessels" || /Use Vessels$/.test(s.title)), JSON.stringify(end.saved.map((s) => s.title)));
  } finally {
    t.w.close();
  }
});

test("R110b: when the time is already up the sweep presses nothing and lists every feature as skipped", async () => {
  const t = setup();
  try {
    const st = await t.port.start({ asked_here: true, pane_id: "p1", minutes: 15, agent: "missioner" });
    const out = await t.port.sweep!(st.session_id, 0);
    assert.equal(out.saved.length, 0);
    assert.equal(out.timeUp, true);
    assert.equal(out.skipped.length, 12);
    assert.ok(out.skipped.every((s) => s.why === "the time was up"));
    assert.equal(t.pane.acts.filter((a) => a["kind"] === "click").length, 0);
    assert.match(out.message, /Flights/);
    await t.port.finish(st.session_id);
  } finally {
    t.w.close();
  }
});

test("R110b: a sweep for a session that is not running says nothing was swept", async () => {
  const t = setup();
  try {
    const out = await t.port.sweep!("no-such-session", 60_000);
    assert.deepEqual(out.saved, []);
    assert.deepEqual(out.skipped, []);
  } finally {
    t.w.close();
  }
});

test("R110b: the agent stops as its prompt tells it: the session stays open, the sweep still saves one skill per feature, and the closing lists them", async () => {
  const t = setup();
  try {
    const st = await t.port.start({ asked_here: true, pane_id: "p1", minutes: 15, agent: "missioner" });
    // the agent looks around (its own snapshot) and then does what explorePrompt says: app_learn stop
    await t.pane.actor.driver.snapshot();
    assert.equal(t.port.status(st.session_id).active, true);
    const said = (await agentLearn({ action: "stop", agent_id: "coder", pane_id: "p1" })) as Record<string, any>;
    assert.match(String(said["message"]), /go through|every/i);
    // the chat sees the agent is done (so it does not ask for another turn), yet Kheira still holds the session
    assert.equal(t.port.status(st.session_id).active, false);
    const out = await t.port.sweep!(st.session_id, 15 * 60_000);
    assert.equal(out.saved.length, 12, out.message);
    assert.equal(out.notRun, undefined);
    const end = await t.port.finish(st.session_id);
    assert.equal(end.saved.length, 12, JSON.stringify(end.saved.map((s) => s.title)));
  } finally {
    t.w.close();
  }
});

test("R110b: features on a screen the agent only LOOKED at (pane_snapshot) or landed on by navigating join the sweep", async () => {
  const t = setup();
  try {
    const st = await t.port.start({ asked_here: true, pane_id: "p1", minutes: 15, agent: "missioner" });
    // the agent opens the settings page and only reads it (no click there), then goes back to the map
    t.pane.goTo("settings");
    await t.pane.actor.driver.snapshot();
    t.pane.goTo("map");
    const out = await t.port.sweep!(st.session_id, 15 * 60_000);
    const pressed = t.pane.acts.filter((a) => a["kind"] === "click").map((a) => String(a["text"]));
    assert.ok(pressed.includes("Theme") && pressed.includes("Units"), `settings features pressed: ${pressed.join(",")}`);
    assert.equal(out.saved.length, 14, out.message);
    await t.port.finish(st.session_id);
  } finally {
    t.w.close();
  }
});

test("R110b: a sweep for a session that already ended says it did not run (the closing must not claim every feature was covered)", async () => {
  const t = setup();
  try {
    const out = await t.port.sweep!("no-such-session", 60_000);
    assert.equal(typeof out.notRun, "string");
    assert.ok(String(out.notRun).length > 0);
  } finally {
    t.w.close();
  }
});

function k1Pane(buttons: readonly string[]) {
  const app = "http://gev.test:8080";
  const scope = { paneId: "p1", leaseId: "l1", frameId: "main", documentGeneration: 1 };
  const store = new RefStore();
  const nodes: SnapshotElementInput[] = buttons.map((name, i) => ({
    backendDOMNodeId: i + 1,
    role: "button",
    name,
    box: { x: 10 + i * 70, y: 10, w: 60, h: 30 },
  }));
  let detailsShown = false;
  let refs: ReadonlyArray<{ ref: string; name?: string }> = [];
  const page = { send: savedNothing, on: (): (() => void) => () => undefined };
  const acts: Array<Record<string, unknown>> = [];
  const actor = {
    driver: {
      snapshot: async () => {
        const cur: SnapshotElementInput[] = detailsShown
          ? [...nodes, { backendDOMNodeId: 500, role: "heading", name: "Flights details", box: { x: 10, y: 140, w: 120, h: 30 } }]
          : nodes;
        const minted = store.replace(scope, cur);
        if (!minted.ok) throw new Error("no refs");
        const view = renderSnapshot({ url: `${app}/map`, title: "God's Eye View", viewport: { w: 1280, h: 720 }, nodes: cur, headings: [], text: "" }, minted.refs, scope);
        refs = view.refs;
        return view;
      },
    },
    act: async (req: unknown): Promise<{ ok: boolean; result?: string; summary: string }> => {
      const r = req as Record<string, unknown>;
      acts.push(r);
      const text = typeof r["text"] === "string" ? r["text"] : refs.find((x) => x.ref === r["ref"])?.name;
      if (r["kind"] === "navigate") {
        detailsShown = String(r["url"] ?? "").endsWith("/flights");
      }
      if (r["kind"] === "click" && (text === "Flights" || text === "Old btn")) {
        detailsShown = true;
      }
      return { ok: true, result: "ok", summary: "done" };
    },
  };
  const pane = { app, actor, page };
  const ctl: LearnPaneController = {
    list: (agent) => (agent && agent !== "coder" ? [] : [{ pane_id: "p1", title: "God's Eye View", app, agent_id: "coder", source: "owner_open_app", in_canvas: "main", url: `${app}/map` }]),
    get: (id) => (id === "p1" ? pane : undefined),
  };
  return { app, ctl, acts };
}

test("K1 SQLite node.db skill_runs wired into createLearnWiring: failed v1 run in node.db replaces without duel across restart", async () => {
  delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-k1-db-"));
  const pane = k1Pane(["Flights", "Layers"]);
  const makeWiring = () =>
    createLearnWiring({
      controller: pane.ctl,
      downloadWaitMs: 5,
      stateDir: state,
      append: async () => {},
      settleMs: 0,
      approvals: createRunApprovals(),
      mode: () => "advisor",
      machine: () => "effibit01",
      closePollMs: 20,
    })!;

  const w1 = makeWiring();
  let id = "";
  try {
    const s1 = await w1.service.start({ name: "Show flights", pane_id: "p1" });
    await w1.service.events(s1.id, [{ type: "tap", x: 30, y: 20 }]);
    await pane.ctl.get("p1")!.actor.act({ kind: "click", text: "Flights" });
    const c1 = await w1.service.cut(s1.id, "Show flights", { objective: "Show flights", check: { kind: "text", text: "Flights details" } });
    await w1.service.stop(s1.id, false);
    id = c1.skill.id;
    const vt = await w1.service.verify(id, "p1");
    assert.equal(vt.status, "working", vt.reason);
  } finally {
    w1.close();
  }

  // Insert a failed skill_run row for steps_version = 1 directly into node.db skill_runs
  const db = openNodeDb(path.join(state, "node.db"), { vectors: false });
  try {
    db.stmt(
      "INSERT INTO skill_runs(run_id, skill, seq, at, skill_kind, steps_version, skill_hash, via, result, judged, fp, event_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run("run-fail-1", id, 1, "2026-12-14T00:00:00Z", "learned", 1, null, "agent", "failed", "failed", "fp-1", "ev-1");
  } finally {
    await db.close();
  }

  // Fresh wiring simulates a node restart with empty in-memory runHistory
  const w2 = makeWiring();
  try {
    const s2 = await w2.service.start({ name: "Show flights", pane_id: "p1" });
    await w2.service.events(s2.id, [{ type: "tap", x: 100, y: 20 }]);
    await pane.ctl.get("p1")!.actor.act({ kind: "click", text: "Layers" });
    await w2.service.events(s2.id, [{ type: "tap", x: 30, y: 20 }]);
    await pane.ctl.get("p1")!.actor.act({ kind: "click", text: "Flights" });
    pane.acts.length = 0;

    const res = await w2.service.cut(s2.id, "Show flights", { objective: "Show flights", check: { kind: "text", text: "Flights details" } });
    await w2.service.stop(s2.id, false);
    assert.notEqual(res.kept, true);
    assert.equal(res.updated, true);
    assert.equal(pane.acts.length, 0, "no duel verify runs should execute when node.db skill_runs has a failed v1 run");
    assert.equal((await w2.service.get(id)).data.steps_version, 2);
  } finally {
    w2.close();
  }
});

test("K1 explore port closing + continuedFrom + no 3rd verify: old wins keeps skill unchanged, new wins skips 3rd verify", async () => {
  delete process.env["TRELLIS_SHARED_SKILLS_DIR"];

  // Case 1: old wins duel (address/navigate rank > click rank)
  {
    const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-k1-port-old-"));
    const db = openNodeDb(path.join(state, "node.db"), { vectors: false });
    await db.close();
    const pane = k1Pane(["Flights"]);
    const appInfo = { name: "Gods Eye View", origin: pane.app };
    const id = skillId(appInfo, "Show live flights");
    const oldData: LearnedSkillData = {
      v: 1,
      app: appInfo,
      name: "Show live flights",
      start_url: `${pane.app}/map`,
      steps: [{ kind: "navigate", url: `${pane.app}/flights` }],
      goal: { text: "Show live flights", objective: "Show live flights", check: { kind: "text", text: "Flights details" } },
      test: { status: "working", at: "2026-12-10T10:00:00.000Z" },
    };
    const skillPath = path.join(state, "skills", id, "SKILL.md");
    fs.mkdirSync(path.dirname(skillPath), { recursive: true });
    fs.writeFileSync(skillPath, buildSkillText(oldData));
    const beforeBytes = fs.readFileSync(skillPath, "utf8");

    let tick = Date.parse("2026-12-14T00:00:00Z");
    const w = createLearnWiring({
      controller: pane.ctl,
      downloadWaitMs: 5,
      stateDir: state,
      append: async () => {},
      settleMs: 0,
      now: () => (tick += 10),
      approvals: createRunApprovals(),
      mode: () => "advisor",
      machine: () => "effibit01",
      closePollMs: 20,
    })!;
    const port = nodeExploreSession()!;
    try {
      const st = await port.start({ asked_here: true, pane_id: "p1", minutes: 15, agent: "missioner" });
      const sweep = (await port.sweep!(st.session_id, 15 * 60_000)) as SweepSummary & { kept?: string[]; keptSummary?: string[] };
      assert.equal(fs.readFileSync(skillPath, "utf8"), beforeBytes, "SKILL.md bytes must remain unchanged");
      assert.ok(sweep.kept?.includes("Show live flights"), JSON.stringify(sweep));
      assert.ok((sweep.keptSummary?.length ?? 0) >= 1 && /Kept .*Show live flights as it is/.test(sweep.keptSummary![0]!), JSON.stringify(sweep));
      assert.ok(!sweep.updated?.includes("Show live flights"), JSON.stringify(sweep));

      const end = await port.finish(st.session_id);
      assert.ok(!end.saved.some((s) => s.title.includes("Show live flights") || s.name === "Show live flights"), JSON.stringify(end.saved));
      const tests = await port.verify!(st.session_id, 60_000);
      const cont = await port.review!(st.session_id, tests);
      assert.equal(cont?.kept, 1, JSON.stringify(cont));
      assert.equal(cont?.newSkills, 0, JSON.stringify(cont));

      const closing = exploreClosing(st.app, end, "", undefined, sweep, tests, undefined, cont);
      assert.ok(closing.includes(sweep.keptSummary![0]!), closing);
      assert.ok(closing.includes("1 working skill kept as-is"), closing);
      assert.doesNotMatch(closing, /I updated/);
    } finally {
      w.close();
    }
  }

  // Case 2: new wins duel (1-step Flights beats 2-step Old btn) -> steps_version === 2, no 3rd verify in port.verify
  {
    const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-k1-port-new-"));
    const db = openNodeDb(path.join(state, "node.db"), { vectors: false });
    await db.close();
    const pane = k1Pane(["Flights", "Old btn"]);
    const appInfo = { name: "Gods Eye View", origin: pane.app };
    const id = skillId(appInfo, "Show live flights");
    const oldData: LearnedSkillData = {
      v: 1,
      app: appInfo,
      name: "Show live flights",
      start_url: `${pane.app}/map`,
      steps: [
        { kind: "click", target: { role: "button", name: "Old btn", point: { x: 80, y: 10 }, vw: 1280, vh: 720 } },
        { kind: "click", target: { role: "button", name: "Old btn", point: { x: 80, y: 10 }, vw: 1280, vh: 720 } },
      ],
      goal: { text: "Show live flights", objective: "Show live flights", check: { kind: "text", text: "Flights details" } },
      test: { status: "working", at: "2026-12-10T10:00:00.000Z" },
    };
    const skillPath = path.join(state, "skills", id, "SKILL.md");
    fs.mkdirSync(path.dirname(skillPath), { recursive: true });
    fs.writeFileSync(skillPath, buildSkillText(oldData));

    let tick = Date.parse("2026-12-14T00:00:00Z");
    const w = createLearnWiring({
      controller: pane.ctl,
      downloadWaitMs: 5,
      stateDir: state,
      append: async () => {},
      settleMs: 0,
      now: () => (tick += 10),
      approvals: createRunApprovals(),
      mode: () => "advisor",
      machine: () => "effibit01",
      closePollMs: 20,
    })!;
    const port = nodeExploreSession()!;
    try {
      const st = await port.start({ asked_here: true, pane_id: "p1", minutes: 15, agent: "missioner" });
      await port.sweep!(st.session_id, 15 * 60_000);
      const updated = await w.service.get(id);
      assert.equal(updated.data.steps_version, 2);
      assert.equal(updated.data.test?.status, "working");
      assert.match(updated.data.test?.reason ?? "", /duel/i);

      await port.finish(st.session_id);
      const actsBeforeVerify = pane.acts.length;
      const tests = await port.verify!(st.session_id, 60_000);
      assert.equal(pane.acts.length - actsBeforeVerify, 0, "port.verify must not re-run service.verify a 3rd time for duel winner");
      assert.ok(tests.some((t) => t.status === "working"), JSON.stringify(tests));
    } finally {
      w.close();
    }
  }
});
