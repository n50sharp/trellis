// R152 (second half; Ryzen 7 Dec, God's Eye View): the owner approved the one explore card and then got one more card per public data host the
// app itself loads from ("Allow reading public data from terrain... while exploring ...?", then another for the geocoder). The owner has
// complained about repeated cards before. Now the one explore card covers the public data the app itself loads (and says so), the hosts that were
// allowed are remembered per app, and a card is still asked for anything that is not plain public reading: a host that is not a public address, or
// anything that would send or change data.
// Through the real wiring (createLearnWiring + nodeExploreSession, real net capture on a fake page) and the approver on its own.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setHostResolver } from "./explore_hosts.ts";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { RefStore, renderSnapshot, type SnapshotElementInput } from "../../pane/src/driver/snapshot.ts";
import { createLearnWiring, exploreApprovalText, nodeExploreSession, type LearnPaneController } from "./wire_learn.ts";

// no real DNS in tests: the .test names point to a public address, 192.168.* is an address itself
setHostResolver(async (h) => (h.endsWith(".test") ? ["93.184.216.34"] : undefined));
const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));
const APP = "https://orders.example.test";
const BODY = JSON.stringify({ items: [{ id: "a", name: "Oslo" }, { id: "b", name: "Lima" }] });

/** A fake app whose button makes the page fetch JSON from each address in `feeds` (outside sites). */
function fakeApp(feeds: string[]) {
  const scope = { paneId: "p1", leaseId: "l1", frameId: "main", documentGeneration: 1 };
  const store = new RefStore();
  const nodes: SnapshotElementInput[] = [{ backendDOMNodeId: 1, role: "button", name: "Show map", box: { x: 10, y: 10, w: 90, h: 30 } }];
  const listeners = new Map<string, Set<(p: Record<string, unknown>) => void>>();
  const emit = (method: string, params: Record<string, unknown>) => {
    for (const fn of listeners.get(method) ?? []) fn(params);
  };
  let seq = 0;
  const pageFetches = () => {
    for (const url of feeds) {
      const id = `r-${++seq}`;
      emit("Network.requestWillBeSent", { requestId: id, type: "Fetch", request: { url, method: "GET", headers: {} } });
      emit("Network.responseReceived", { requestId: id, response: { status: 200, mimeType: "application/json", headers: {} } });
      emit("Network.loadingFinished", { requestId: id, encodedDataLength: BODY.length });
    }
  };
  const page = {
    send: async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
      if (method === "Network.getResponseBody") return { body: BODY, base64Encoded: false };
      if (method !== "Runtime.evaluate") return {};
      const e = String(params?.["expression"] ?? "");
      if (e.includes("getEntriesByType")) return { result: { value: JSON.stringify({ url: `${APP}/`, scripts: [], inlineScripts: [], addressKeys: [], storageKeys: [], globals: [], routes: [] }) } };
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
        return renderSnapshot({ url: `${APP}/`, title: "Orders", viewport: { w: 1280, h: 720 }, nodes, headings: [], text: "" }, minted.refs, scope);
      },
    },
    act: async (): Promise<{ ok: boolean; result?: string; summary: string }> => {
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

/** One exploring run on the real wiring; every card the owner is asked is written down and answered with `answer`. */
async function explore(stateDir: string, feeds: string[], answer: "approve" | "deny" = "approve") {
  delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
  const approvals = createRunApprovals();
  const cards: string[] = [];
  const seen = new Set<string>();
  const captured = { calls: 0 };
  const w = createLearnWiring({
    controller: fakeApp(feeds),
    downloadWaitMs: 5,
    stateDir,
    append: async (events: unknown) => {
      for (const e of events as Array<{ kind: string; payload: { count?: number } }>) if (e.kind === "learn_api_capture") captured.calls += e.payload.count ?? 0;
    },
    settleMs: 0,
    approvals,
    mode: () => "advisor",
    machine: () => "testbox",
    closePollMs: 50,
    propose: async () => ({ ok: true, message: "Proposed.", proposal_id: "pr-1", via: "change_proposal" }),
  })!;
  const port = nodeExploreSession()!;
  const answerer = setInterval(() => {
    for (const p of approvals.pending()) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      cards.push(String((p as unknown as { what?: string }).what ?? JSON.stringify(p)));
      approvals.decide(p.id, answer, "owner");
    }
  }, 2);
  try {
    const st = await port.start({ pane_id: "p1", minutes: 10, agent: "coder" });
    await port.sweep!(st.session_id, 10_000);
    await tick(30);
    await port.finish(st.session_id);
    return { cards, captured: captured.calls };
  } finally {
    clearInterval(answerer);
    w.close();
  }
}

test("R152: an explore that touches two public data hosts asks ONE card (the explore card), and the data is still captured", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "r152-hosts-"));
  const r = await explore(stateDir, ["https://terrain.maps-a.test/tiles.json", "https://photon.geo-b.test/api?q=oslo"]);
  assert.equal(r.cards.length, 1, `cards asked: ${JSON.stringify(r.cards)}`);
  assert.match(r.cards[0]!, /^Explore /);
  assert.match(r.cards[0]!, /public data the app itself loads/, "the one card says that it covers the app's own public data");
  assert.ok(r.captured >= 2, `both outside feeds are still captured (${r.captured} calls)`);
  // the hosts that were allowed are remembered for this app
  const files = fs.readdirSync(path.join(stateDir, "learn-hosts"));
  assert.equal(files.length, 1);
  const mem = JSON.parse(fs.readFileSync(path.join(stateDir, "learn-hosts", files[0]!), "utf8")) as { origin: string; hosts: string[] };
  assert.equal(mem.origin, APP);
  assert.deepEqual([...mem.hosts].sort(), ["photon.geo-b.test", "terrain.maps-a.test"]);
});

test("R152: a host that is not a public address still asks, once, and the owner's yes is remembered for the next run of the app", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "r152-hosts-"));
  const first = await explore(stateDir, ["https://terrain.maps-a.test/tiles.json", "http://192.168.1.20:8080/status.json"]);
  assert.equal(first.cards.length, 2, `cards asked: ${JSON.stringify(first.cards)}`);
  assert.match(first.cards[1]!, /192\.168\.1\.20/);
  assert.match(first.cards[1]!, /not a public address/);
  assert.ok(first.captured >= 2);
  const next = await explore(stateDir, ["https://terrain.maps-a.test/tiles.json", "http://192.168.1.20:8080/status.json"]);
  assert.equal(next.cards.length, 1, `the next run asks only the explore card: ${JSON.stringify(next.cards)}`);
  assert.ok(next.captured >= 2);
});

test("R152: the explore card says that it covers public data the app itself loads, and still that it never sends or changes anything", () => {
  const t = exploreApprovalText("God's Eye View", "Ryzen", 8);
  assert.match(t, /public data the app itself loads/);
  assert.match(t, /never saves, sends, buys or deletes anything/);
});
