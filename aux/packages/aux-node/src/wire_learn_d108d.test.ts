// D108d: an approved explore starts from the app's START VIEW (the address loaded fresh through the guarded act), and an add-on tab is listed
// and approved once even when the pane list also holds a row for it.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { createLearnWiring, nodeExploreSession, type LearnPaneController } from "./wire_learn.ts";
import { RefStore, renderSnapshot, type SnapshotElementInput } from "../../pane/src/driver/snapshot.ts";

const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));
const APP = "http://map.test:8080";
const LAYERS = ["Live Flights", "Weather"];

/** A map page left on an open Layers panel; a navigate closes it (a fresh load). */
function fakePane(rowUrl?: string) {
  const scope = { paneId: "p1", leaseId: "l1", frameId: "main", documentGeneration: 1 };
  const store = new RefStore();
  let looks = 0;
  let panelOpen = true; // the tab was left on the overlay
  const on = new Set<string>();
  const navigated: string[] = [];
  const trace: string[] = [];
  const nodes = (): SnapshotElementInput[] => {
    if (looks <= 1) return [];
    const out: SnapshotElementInput[] = [{ backendDOMNodeId: 1, role: "button", name: "Layers", box: { x: 10, y: 10, w: 80, h: 30 } }];
    if (panelOpen) LAYERS.forEach((l, i) => out.push({ backendDOMNodeId: 10 + i, role: "button", name: `${l}: ${on.has(l) ? "ON" : "OFF"}`, box: { x: 10, y: 50 + i * 40, w: 160, h: 30 } }));
    return out;
  };
  const facts = { url: `${APP}/`, scripts: [], inlineScripts: [], addressKeys: [], storageKeys: [], globals: [], routes: [] };
  const page = {
    send: async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
      if (method !== "Runtime.evaluate") return {};
      const e = String(params?.["expression"] ?? "");
      if (e.includes("getEntriesByType")) return { result: { value: JSON.stringify(facts) } };
      return { result: { value: { status: 404, text: "", headers: {} } } };
    },
    on: (): (() => void) => () => undefined,
  };
  const clicked: string[] = [];
  const actor = {
    driver: {
      snapshot: async () => {
        looks++;
        const ns = nodes();
        trace.push(`snap:${panelOpen ? "open" : "closed"}:${ns.length}`);
        const minted = store.replace(scope, ns);
        if (!minted.ok) throw new Error("no refs");
        return renderSnapshot({ url: `${APP}/map`, title: "Fake Map", viewport: { w: 1280, h: 720 }, nodes: ns, headings: [], text: "" }, minted.refs, scope);
      },
    },
    act: async (req: unknown): Promise<{ ok: boolean; result?: string; summary: string }> => {
      const r = req as Record<string, unknown>;
      if (r["kind"] === "navigate") {
        navigated.push(String(r["url"]));
        trace.push("nav");
        looks = 0;
        panelOpen = false;
        on.clear();
        return { ok: true, result: "ok", summary: "done" };
      }
      if (r["kind"] === "click") {
        const ns = nodes();
        const hit = typeof r["text"] === "string" ? ns.find((n) => n.name === r["text"]) : undefined;
        const name = hit?.name ?? "";
        if (name === "") return { ok: false, result: "failed", summary: "not found" };
        clicked.push(name);
        if (name === "Layers") panelOpen = !panelOpen;
        const m = /^(.*): (ON|OFF)$/.exec(name);
        if (m) (on.has(m[1]!) ? on.delete(m[1]!) : on.add(m[1]!));
      }
      return { ok: true, result: "ok", summary: "done" };
    },
  };
  const pane = { app: APP, actor, page };
  const ctl: LearnPaneController = {
    list: (agent) => (agent && agent !== "coder" ? [] : [{ pane_id: "p1", title: "Fake Map", app: APP, ...(rowUrl ? { url: rowUrl } : {}), agent_id: "coder", source: "owner_open_app", in_canvas: "main" }]),
    get: (id) => (id === "p1" ? pane : undefined),
  };
  return { ctl, clicked, navigated, trace, isOpen: () => panelOpen };
}

function setup(rowUrl?: string) {
  delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "learn-d108d-"));
  const pane = fakePane(rowUrl);
  const approvals = createRunApprovals();
  const w = createLearnWiring({ controller: pane.ctl, downloadWaitMs: 5, stateDir, append: async () => {}, settleMs: 0, approvals, mode: () => "advisor", machine: () => "effibit01", closePollMs: 20 })!;
  assert.ok(w);
  const port = nodeExploreSession()!;
  const approve = async (): Promise<void> => {
    for (let i = 0; i < 100 && approvals.pending().length < 1; i++) await tick();
    assert.ok(approvals.decide(approvals.pending()[0]!.id, "approve", "owner"));
  };
  return { pane, w, port, approve };
}

test("D108d: a tab left on an overlay: start loads the app's start address once (origin + '/'), the overlay is closed, the pass finds the controls from the start view", async () => {
  const t = setup();
  try {
    const started = t.port.start({ pane_id: "p1", minutes: 15, agent: "coder" });
    await t.approve();
    const st = await started;
    assert.deepEqual(t.pane.navigated, [`${APP}/`]);
    assert.equal(t.pane.isOpen(), false, "the overlay is closed after start");
    const out = await t.port.sweep!(st.session_id, 15 * 60_000);
    for (const l of LAYERS) assert.ok(out.saved.includes(`Turn ${l} on`), `${l}: ${out.message} ${JSON.stringify(out.skipped)}`);
    await t.port.finish(st.session_id);
    const all = await t.w.service.listWithData();
    for (const l of LAYERS) {
      const sk = all.find((x) => x.data.name === `Turn ${l} on`);
      assert.ok(sk, `${l} was saved`);
      // reached through the Layers button, not from the leftover overlay
      assert.deepEqual(sk.data.steps.flatMap((s) => (s.kind === "click" ? [s.target.name] : [])), ["Layers", `${l}: OFF`]);
    }
  } finally {
    t.w.close();
  }
});

test("D108d: the pane's own address (hash dropped) is the start address when it is on the app's site", async () => {
  const t = setup(`${APP}/map#overlay`);
  try {
    const started = t.port.start({ pane_id: "p1", minutes: 15, agent: "coder" });
    await t.approve();
    await started;
    assert.deepEqual(t.pane.navigated, [`${APP}/map`]);
    assert.equal(t.pane.isOpen(), false);
  } finally {
    t.w.close();
  }
});

test("D108d: an address on another site starts from the app's home", async () => {
  const t = setup("http://elsewhere.test/x#h");
  try {
    const started = t.port.start({ pane_id: "p1", minutes: 15, agent: "coder" });
    await t.approve();
    await started;
    assert.deepEqual(t.pane.navigated, [`${APP}/`]);
  } finally {
    t.w.close();
  }
});

// ---- one add-on tab, also in the pane list ----
const URL0 = "https://mail.example/inbox";
function extSetup() {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-d108d-ext-"));
  const approvals = createRunApprovals();
  const acts: Array<Record<string, unknown>> = [];
  const fakeExt = {
    isExtId: (id: string) => id.startsWith("x-"),
    list: () => [{ pane_id: "x-11", title: "Inbox", app: "Inbox", url: URL0, in_canvas: "none" }],
    setLearnHandler: () => {},
    startWatchMe: async () => {},
    stopWatchMe: async () => {},
    startNetCapture: async () => {},
    stopNetCapture: async () => ({ seen: 0, dropped: {}, calls: [] }),
    snapshot: async () => ({ text: ["Page: Inbox", `URL: ${URL0}`, "Viewport: 1280x800 CSS px (x and y clicks use these units)", "", "Interactive elements:", '[e1] button "Compose"'].join("\n"), url: URL0, title: "Inbox" }),
    act: async (_p: string, _as: string, req: Record<string, unknown>) => {
      acts.push(req);
      return { ok: true, result: "ok", summary: "done" };
    },
  };
  // the pane list ALSO returns the add-on tab
  const controller: LearnPaneController = {
    list: () => [{ pane_id: "x-11", title: "Inbox", app: "https://mail.example", url: URL0, agent_id: "coder", source: "owner_open_app", in_canvas: "none" }],
    get: () => undefined,
  };
  const w = createLearnWiring({ controller, browserExt: fakeExt as never, stateDir: state, append: async () => {}, settleMs: 0, approvals, mode: () => "advisor", machine: () => "ryzen" })!;
  assert.ok(w);
  return { w, approvals, acts, port: nodeExploreSession()! };
}

test("D108d: an add-on tab also in the pane list is listed once (via_addon) and one explore needs exactly one approval", async () => {
  const t = extSetup();
  try {
    const rows = t.port.panes("coder").filter((r) => r.pane_id === "x-11");
    assert.equal(rows.length, 1, JSON.stringify(rows));
    assert.equal(rows[0]!.via_addon, true);
    assert.equal(t.port.panes().filter((r) => r.pane_id === "x-11").length, 1);
    const started = t.port.start({ pane_id: "x-11", minutes: 10, agent: "coder" });
    for (let i = 0; i < 100 && t.approvals.pending().length < 1; i++) await tick();
    assert.equal(t.approvals.pending().length, 1);
    await tick(30);
    assert.equal(t.approvals.pending().length, 1, "still one approval, not two");
    assert.ok(t.approvals.decide(t.approvals.pending()[0]!.id, "approve", "owner"));
    const st = await started;
    assert.equal(st.pane_id, "x-11");
    // the start view was loaded through the add-on's act
    const nav = t.acts.filter((a) => a["kind"] === "navigate");
    assert.equal(nav.length, 1);
    assert.equal(nav[0]!["url"], URL0);
  } finally {
    t.w.close();
  }
});
