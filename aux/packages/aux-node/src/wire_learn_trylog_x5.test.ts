import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createLogger, type LogRecord } from "../../aux-sdk/src/log.ts";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { RefStore, renderSnapshot, type SnapshotElementInput } from "../../pane/src/driver/snapshot.ts";
import { createLearnWiring, nodeExploreSession, type LearnPaneController } from "./wire_learn.ts";

const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));
const APP = "http://fake.test:8080";
const SECRET_URL = `${APP}/secret-path?token=supersecret123`;
const T0 = Date.parse("2026-12-11T04:00:00Z");

function fakePane(limitMs: number) {
  const scope = { paneId: "p1", leaseId: "l1", frameId: "main", documentGeneration: 1 };
  const store = new RefStore();
  const base: SnapshotElementInput[] = [
    { backendDOMNodeId: 1, role: "button", name: "Orders", box: { x: 10, y: 10, w: 60, h: 30 } },
    { backendDOMNodeId: 2, role: "button", name: "Help", box: { x: 80, y: 10, w: 60, h: 30 } },
  ];
  let ordersOpen = false;
  let clock = T0;

  const facts = {
    url: SECRET_URL,
    scripts: ["/app.js"],
    inlineScripts: [],
    addressKeys: ["layer"],
    storageKeys: [],
    globals: [],
    routes: [],
  };

  const page = {
    send: async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
      if (method !== "Runtime.evaluate") return {};
      const e = String(params?.["expression"] ?? "");
      if (e.includes("getEntriesByType")) return { result: { value: JSON.stringify(facts) } };
      const q = /const q = (\{.*\});/.exec(e);
      if (!q) return { result: { value: null } };
      const req = JSON.parse(q[1]!) as { url: string; method: string; body?: string };
      const u = new URL(req.url, APP);
      if (u.pathname === "/app.js") {
        return { result: { value: { status: 200, text: `params.get("layer");`, headers: {} } } };
      }
      return { result: { value: { status: 404, text: "", headers: {} } } };
    },
    on: (): (() => void) => () => undefined,
  };

  const actor = {
    driver: {
      snapshot: async () => {
        const nodes: SnapshotElementInput[] = ordersOpen
          ? [...base, { backendDOMNodeId: 9, role: "heading", name: "Order list", box: { x: 10, y: 60, w: 100, h: 30 } }]
          : base;
        const minted = store.replace(scope, nodes);
        if (!minted.ok) throw new Error("no refs");
        return renderSnapshot(
          {
            url: SECRET_URL,
            title: "Fake Shop",
            viewport: { w: 1280, h: 720 },
            nodes,
            headings: [],
            text: "PRIVATE_PAGE_TEXT SECRET_TYPED_VAL",
          },
          minted.refs,
          scope,
        );
      },
    },
    act: async (req: unknown): Promise<{ ok: boolean; result?: string; summary: string }> => {
      const r = req as Record<string, unknown>;
      clock += 100;
      if (r["kind"] === "navigate") ordersOpen = false;
      if (r["kind"] === "click" && r["text"] === "Orders") {
        ordersOpen = true;
        clock += limitMs + 1000;
      }
      return { ok: true, result: "ok", summary: "done" };
    },
  };

  const pane = { app: APP, actor, page };
  const ctl: LearnPaneController = {
    list: (agent) => (agent && agent !== "coder" ? [] : [{ pane_id: "p1", title: "Fake Shop", app: APP, agent_id: "coder", source: "owner_open_app", in_canvas: "main" }]),
    get: (id) => (id === "p1" ? pane : undefined),
  };

  return { ctl, now: () => clock };
}

test("v1.1.2 X5: createLearnWiring logs 3 'explore try' records during sweep with origin only and no secret leakage", async (t) => {
  delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "learn-x5-trylog-"));
  const limitMs = 60_000;
  const pane = fakePane(limitMs);
  const approvals = createRunApprovals();
  const records: LogRecord[] = [];
  const logger = createLogger({ sinks: [(r) => records.push(r)] });

  const w = createLearnWiring({
    controller: pane.ctl,
    downloadWaitMs: 5,
    stateDir,
    append: async () => {},
    settleMs: 0,
    approvals,
    mode: () => "advisor",
    machine: () => "effibit01",
    closePollMs: 20,
    now: pane.now,
    logger,
  })!;
  assert.ok(w);

  t.after(() => {
    w.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  });

  const port = nodeExploreSession()!;
  const started = port.start({ pane_id: "p1", minutes: 15, agent: "missioner" });
  for (let i = 0; i < 100 && approvals.pending().length < 1; i++) await tick();
  assert.ok(approvals.decide(approvals.pending()[0]!.id, "approve", "owner"));
  const st = await started;

  await port.sweep!(st.session_id, limitMs);

  const tryRecords = records.filter((r) => r.msg === "explore try");
  assert.equal(tryRecords.length, 3, JSON.stringify(tryRecords));

  for (const r of tryRecords) {
    assert.equal(r.level, "info");
    assert.equal(r.origin, APP);
    assert.equal(typeof r.item, "string");
    assert.equal(typeof r.outcome, "string");
    assert.ok(typeof r.seconds === "number" && r.seconds >= 0, JSON.stringify(r));
    assert.equal(typeof r.presses, "number");
  }

  assert.ok(tryRecords.some((r) => r.way === "click" && r.outcome === "covered"), JSON.stringify(tryRecords));
  assert.ok(tryRecords.some((r) => r.way === "address" && r.outcome === "left_alone"), JSON.stringify(tryRecords));
  assert.ok(tryRecords.some((r) => r.outcome === "not_reached"), JSON.stringify(tryRecords));

  const serialized = JSON.stringify(tryRecords);
  assert.equal(serialized.includes("secret-path"), false);
  assert.equal(serialized.includes("supersecret123"), false);
  assert.equal(serialized.includes("PRIVATE_PAGE_TEXT"), false);
  assert.equal(serialized.includes("SECRET_TYPED_VAL"), false);
});
