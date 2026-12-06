// R110b (Kheira v1.0.4): exploring really sweeps the feature list at runtime. A fake app pane (the REAL pane driver snapshot shape) with 12
// clickable features: the running explore session builds the list from what it sees, nodeExploreSession().sweep presses each one through the
// guarded + recorded pane act and saves one skill per feature (real LearnService + skills store in temp dirs), and every path uses the
// 15 minute default / 30 minute max limit.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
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
const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));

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
  const approve = async (): Promise<void> => {
    for (let i = 0; i < 100 && approvals.pending().length < 1; i++) await tick();
    const cards = approvals.pending();
    assert.equal(cards.length, 1);
    assert.ok(approvals.decide(cards[0]!.id, "approve", "owner"));
  };
  return { pane, w, port, approve, approvals };
}

test("R110b: every start path uses 15 minutes by default and 30 at most, the owner's own minutes win inside that", async () => {
  for (const [minutes, want] of [[undefined, 15], [40, 30], [20, 20], [1, 1]] as const) {
    const t = setup();
    try {
      const p = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({ explore: true, ...(minutes !== undefined ? { minutes } : {}) }) }) as Promise<Record<string, any>>;
      await t.approve();
      const st = await p;
      const left = Date.parse(String(st["ends_at"])) - Date.now();
      assert.ok(Math.abs(left - want * 60_000) < 5_000, `minutes=${minutes}: ${left} ms left, wanted about ${want} min`);
    } finally {
      t.w.close();
    }
  }
});

test("R110b: the approval card says 15 minutes when nothing is asked", async () => {
  const t = setup();
  try {
    const p = t.port.start({ pane_id: "p1", minutes: 15, agent: "missioner" });
    for (let i = 0; i < 100 && t.approvals.pending().length < 1; i++) await tick();
    assert.match(t.approvals.pending()[0]!.what, /up to 15 minutes/);
    await t.approve();
    await p;
  } finally {
    t.w.close();
  }
});

test("R110b: the live explore session builds the feature list and the sweep saves one skill per feature (12 features -> 12 skills), never pressing Delete", async () => {
  const t = setup();
  try {
    const started = t.port.start({ pane_id: "p1", minutes: 15, agent: "missioner" });
    await t.approve();
    const st = await started;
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
    const started = t.port.start({ pane_id: "p1", minutes: 15, agent: "missioner" });
    await t.approve();
    const st = await started;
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
    const started = t.port.start({ pane_id: "p1", minutes: 15, agent: "missioner" });
    await t.approve();
    const st = await started;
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
    const started = t.port.start({ pane_id: "p1", minutes: 15, agent: "missioner" });
    await t.approve();
    const st = await started;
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
