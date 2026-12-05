// D108 (Kheira v1.0.7): approved exploring always explores. A fake app pane (the REAL pane snapshot shape) that
//   - draws its controls late after every fresh load,
//   - keeps its "<Layer>: OFF" switches inside a collapsed panel (a fresh load closes it),
//   - changes only the switch's own name when pressed ("Weather: OFF" -> "Weather: ON").
// The agent calls stop in its very first turn (it "remembered" the app): Kheira's own pass still saves one skill per switch, each with the
// panel path (the skill starts with opening the panel) and the state check.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { agentLearn, createLearnWiring, nodeExploreSession, type LearnPaneController } from "./wire_learn.ts";
import { RefStore, renderSnapshot, type SnapshotElementInput } from "../../pane/src/driver/snapshot.ts";

const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));
const APP = "http://map.test:8080";
const LAYERS = ["Live Flights", "Weather", "Aircraft Labels"];

function fakePane(lateLooks = 3) {
  const scope = { paneId: "p1", leaseId: "l1", frameId: "main", documentGeneration: 1 };
  const store = new RefStore();
  let looks = 0;
  let panelOpen = false;
  const on = new Set<string>();
  const nodes = (): SnapshotElementInput[] => {
    if (looks <= lateLooks) return [];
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
        const minted = store.replace(scope, ns);
        if (!minted.ok) throw new Error("no refs");
        return renderSnapshot({ url: `${APP}/map`, title: "Fake Map", viewport: { w: 1280, h: 720 }, nodes: ns, headings: [], text: "" }, minted.refs, scope);
      },
    },
    act: async (req: unknown): Promise<{ ok: boolean; result?: string; summary: string }> => {
      const r = req as Record<string, unknown>;
      if (r["kind"] === "navigate") {
        looks = 0;
        panelOpen = false;
        on.clear();
        return { ok: true, result: "ok", summary: "done" };
      }
      if (r["kind"] === "click") {
        // by ref (the agent) or by words (the pass): the controls as they are drawn now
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
    list: (agent) => (agent && agent !== "coder" ? [] : [{ pane_id: "p1", title: "Fake Map", app: APP, agent_id: "coder", source: "owner_open_app", in_canvas: "main" }]),
    get: (id) => (id === "p1" ? pane : undefined),
  };
  return { ctl, clicked };
}

function setup() {
  delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "learn-d108-"));
  const pane = fakePane();
  const approvals = createRunApprovals();
  const w = createLearnWiring({ controller: pane.ctl, downloadWaitMs: 5, stateDir, append: async () => {}, settleMs: 0, approvals, mode: () => "advisor", machine: () => "effibit01", closePollMs: 20 })!;
  assert.ok(w);
  const port = nodeExploreSession()!;
  const approve = async (): Promise<void> => {
    for (let i = 0; i < 100 && approvals.pending().length < 1; i++) await tick();
    assert.ok(approvals.decide(approvals.pending()[0]!.id, "approve", "owner"));
  };
  return { pane, w, port, approve, stateDir };
}

test("D108: the agent stops at once; Kheira's pass still saves one skill per 'Layer: OFF' switch, from the panel path, with the state check", async () => {
  const t = setup();
  try {
    const started = t.port.start({ pane_id: "p1", minutes: 15, agent: "coder" });
    await t.approve();
    const st = await started;
    // the agent "remembers" the app and stops in its first turn, before it has pressed or even looked at anything
    const stopped = (await agentLearn({ action: "stop", agent_id: "coder", pane_id: "p1" })) as { stopped?: boolean };
    assert.equal(stopped.stopped, true);
    assert.equal(t.port.status(st.session_id).active, false, "the agent is done");
    // Kheira's own pass goes on regardless
    const out = await t.port.sweep!(st.session_id, 15 * 60_000);
    for (const l of LAYERS) assert.ok(out.saved.includes(`Turn ${l} on`), `${l}: ${out.message} ${JSON.stringify(out.skipped)}`);
    assert.ok(!out.skipped.some((s) => /could not find it again/.test(s.why)), JSON.stringify(out.skipped));
    const end = await t.port.finish(st.session_id);
    const all = await t.w.service.listWithData();
    for (const l of LAYERS) {
      const sk = all.find((x) => x.data.name === `Turn ${l} on`);
      assert.ok(sk, `${l} was saved: ${end.saved.map((x) => x.title).join(", ")}`);
      // the skill starts by opening the panel, then presses the switch
      assert.deepEqual(sk.data.steps.flatMap((s) => (s.kind === "click" ? [s.target.name] : [])), ["Layers", `${l}: OFF`]);
      // the state check: it ends on "<Layer>: ON"
      assert.equal(sk.data.goal?.end?.label, `${l}: ON`);
      assert.equal(sk.data.goal?.end?.state, "on");
    }
  } finally {
    t.w.close();
  }
});
