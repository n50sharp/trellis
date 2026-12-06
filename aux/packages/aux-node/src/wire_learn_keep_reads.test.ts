// D108h (Kheira v1.0.7): the data calls a page makes while Kheira explores are KEPT as read operations: a driver skill with `read_ops` and one
// ops/*.json each, saved through the change check, usable by plans and watches. A fake app whose button fetches JSON from its own site; the
// network events, the check replay in the page and the keep step are the product's own.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { RefStore, renderSnapshot, type SnapshotElementInput } from "../../pane/src/driver/snapshot.ts";
import { learnedOpsFromSkills } from "./panes.ts";
import { sharedSkillsDir } from "./skills_home.ts";
import { createLearnWiring, nodeExploreSession, type LearnPaneController } from "./wire_learn.ts";

const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));
const APP = "https://orders.example.test";
const BODY = JSON.stringify({ orders: [{ id: "o1", total: 12, city: "Oslo" }, { id: "o2", total: 7, city: "Lima" }] });

function fakeApp() {
  const scope = { paneId: "p1", leaseId: "l1", frameId: "main", documentGeneration: 1 };
  const store = new RefStore();
  const nodes: SnapshotElementInput[] = [{ backendDOMNodeId: 1, role: "button", name: "Recent orders", box: { x: 10, y: 10, w: 90, h: 30 } }];
  const listeners = new Map<string, Set<(p: Record<string, unknown>) => void>>();
  const emit = (method: string, params: Record<string, unknown>) => {
    for (const fn of listeners.get(method) ?? []) fn(params);
  };
  let seq = 0;
  let opened = false;
  const pageFetches = () => {
    const id = `r-${++seq}`;
    emit("Network.requestWillBeSent", { requestId: id, type: "Fetch", request: { url: `${APP}/api/orders`, method: "GET", headers: {} } });
    emit("Network.responseReceived", { requestId: id, response: { status: 200, mimeType: "application/json", headers: {} } });
    emit("Network.loadingFinished", { requestId: id, encodedDataLength: BODY.length });
  };
  const page = {
    send: async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
      if (method === "Network.getResponseBody") return { body: BODY, base64Encoded: false };
      if (method !== "Runtime.evaluate") return {};
      const e = String(params?.["expression"] ?? "");
      if (e.includes("getEntriesByType")) return { result: { value: JSON.stringify({ url: `${APP}/`, scripts: [], inlineScripts: [], addressKeys: [], storageKeys: [], globals: [], routes: [] }) } };
      const q = /const q = (\{.*\});/.exec(e);
      if (q && new URL((JSON.parse(q[1]!) as { url: string }).url, APP).pathname === "/api/orders")
        return { result: { value: { ok: true, status: 200, type: "application/json", url: `${APP}/api/orders`, redirected: false, truncated: false, text: BODY } } };
      return { result: { value: null } };
    },
    on: (method: string, handler: (p: Record<string, unknown>) => void): (() => void) => {
      let set = listeners.get(method);
      if (!set) listeners.set(method, (set = new Set()));
      set.add(handler);
      return () => set?.delete(handler);
    },
  };
  const actor = {
    driver: {
      snapshot: async () => {
        const minted = store.replace(scope, nodes);
        if (!minted.ok) throw new Error("no refs");
        return renderSnapshot({ url: `${APP}/`, title: "Orders", viewport: { w: 1280, h: 720 }, nodes, headings: [], text: opened ? "o1 Oslo o2 Lima" : "" }, minted.refs, scope);
      },
    },
    act: async (): Promise<{ ok: boolean; result?: string; summary: string }> => {
      opened = true;
      pageFetches();
      return { ok: true, result: "ok", summary: "done" };
    },
  };
  const ctl: LearnPaneController = {
    list: (agent) => (agent && agent !== "coder" ? [] : [{ pane_id: "p1", title: "Orders", app: APP, agent_id: "coder", source: "owner_open_app", in_canvas: "main" }]),
    get: (id) => (id === "p1" ? { app: APP, actor, page } : undefined),
  };
  return ctl;
}

test("D108h: a page that fetches JSON while exploring ends with a kept read operation and a skill that reaches it by read", async () => {
  delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "learn-d108h-reads-"));
  const approvals = createRunApprovals();
  const ctl = fakeApp();
  const w = createLearnWiring({
    controller: ctl,
    downloadWaitMs: 5,
    stateDir,
    append: async () => {},
    settleMs: 0,
    approvals,
    mode: () => "advisor",
    machine: () => "testbox",
    closePollMs: 50,
    propose: async (c) => {
      for (const f of c.files) {
        const file = path.join(sharedSkillsDir(stateDir), c.name, f.path);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, f.content, "utf8");
      }
      return { ok: true, message: "Proposed.", proposal_id: "pr-1", via: "change_proposal" };
    },
  })!;
  const port = nodeExploreSession()!;
  try {
    const startP = port.start({ pane_id: "p1", minutes: 10, agent: "coder" });
    for (let i = 0; i < 100 && approvals.pending().length < 1; i++) await tick();
    assert.ok(approvals.decide(approvals.pending()[0]!.id, "approve", "owner"));
    const st = await startP;
    // exploring presses the app's button; the page fetches its data
    await port.sweep!(st.session_id, 10_000);
    await tick(20);
    const end = await port.finish(st.session_id);

    assert.equal(end.ops?.kept.length, 1, `kept: ${JSON.stringify(end.ops)}`);
    const dir = sharedSkillsDir(stateDir);
    const [name] = fs.readdirSync(dir);
    const text = fs.readFileSync(path.join(dir, name!, "SKILL.md"), "utf8");
    const readOps = JSON.parse(/^read_ops:\s*(.*)$/m.exec(text)![1]!) as string[];
    assert.equal(readOps.length, 1, "the saved skill reaches the app by its read operation");
    assert.ok(fs.existsSync(path.join(dir, name!, "ops", `${readOps[0]}.json`)));
    const loader = learnedOpsFromSkills({ skillsDir: dir });
    await loader.refresh();
    assert.deepEqual(loader.ops(APP).map((o) => o.name), readOps);
  } finally {
    w.close();
  }
});
