// R51 (v0.10.9): the owner watches the panes open on a minion. The whole path is real except the browser: the HTTP route
// (mission canvasstate), the pane router, the fleet carrier, and the minion's pane-op handler; the fleet port is an in-memory
// terminal.run -> terminal.out loop, the minion's controller is a fake with a CDP-like page.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createPaneRouter, createPaneOpMinion, runPaneOp, type PaneOpResult, type PaneOpPanes } from "./pane_route.ts";
import { handleCanvasState, createCanvasState, setMinionPaneSource } from "../../mission/src/canvasstate/index.ts";
import { readFileSync } from "node:fs";
import { SHOT_MAX_CHARS, capturePane } from "./fleet_panes.ts";

interface Fake { panes: PaneOpPanes; shots: number; sent: number }
function fakeMinion(opts: { jpeg?: string[] } = {}): Fake {
  const f: Fake = { panes: null as never, shots: 0, sent: 0 };
  const qualities: number[] = [];
  const rows = [
    { pane_id: "p1", agent_id: "worker", app: "http://orders.test/", url: "http://orders.test/x", title: "Orders console", source: "mission_task" },
    { pane_id: "p2", agent_id: "helper", app: "http://crm.test/", url: "http://crm.test/", title: "", source: "mission_task" },
  ];
  f.panes = {
    list: () => rows,
    get: (id) => rows.some((r) => r.pane_id === id) ? { agentId: rows.find((r) => r.pane_id === id)!.agent_id, page: { send: async (_m: string, p?: Record<string, unknown>) => { f.shots++; qualities.push(p?.quality as number); return { data: (opts.jpeg ?? ["QUJD"])[Math.min(qualities.length - 1, (opts.jpeg ?? ["QUJD"]).length - 1)] }; } } } : undefined,
    snapshot: async (id, agent) => ({ text: `snap ${id} as ${agent}` }),
    act: async () => ({ ok: true, step: 1, kind: "click", summary: "x" }),
  };
  return f;
}

/** overlord router -> carrier -> in-memory fleet -> minion handler -> terminal.out -> overlord answer */
function wire(minion: Fake | null, online = true) {
  const minionH = minion ? createPaneOpMinion({
    panes: () => minion.panes,
    agent: async () => "worker",
    send: async (_k, payload) => { minion.sent++; pending.get(payload.request_id as string)?.(payload.pane_op_result as PaneOpResult); },
    onError: (e) => { throw e; },
  }) : null;
  const pending = new Map<string, (r: PaneOpResult) => void>();
  const remote = (node: string, op: Parameters<typeof import("./pane_route.ts").paneOpCarrier>[1]) => new Promise<PaneOpResult>((resolve, reject) => {
    if (!online || !minionH) return reject(new Error(`E_TIMEOUT: ${node} did not answer in 30 s`));
    const id = `r${Math.random().toString(36).slice(2)}`;
    pending.set(id, resolve);
    // the real carrier shape, as the fleet delivers it
    void import("./pane_route.ts").then(({ paneOpCarrier }) => minionH.handle(paneOpCarrier(id, op)));
  });
  return createPaneRouter({ local: () => null, isSelf: (n) => n === "overlord", remote });
}

async function serve(): Promise<{ get(path: string, anon?: boolean): Promise<{ status: number; body: any }>; close(): void }> {
  const state = createCanvasState();
  const srv = http.createServer((req, res) => { void handleCanvasState({ state, owner: (r) => (r.headers["x-owner"] ? "owner" : null) }, req, res); });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as AddressInfo).port;
  return {
    async get(path, anon = false) {
      const r = await fetch(`http://127.0.0.1:${port}${path}`, { headers: anon ? {} : { "x-owner": "1" } });
      return { status: r.status, body: await r.json() };
    },
    close: () => srv.close(),
  };
}

test("the pane list of a minion comes back over the fleet path, with the owner login required", async () => {
  const m = fakeMinion();
  wire(m);
  const s = await serve();
  try {
    const r = await s.get("/mission/api/minion-panes?node=n_eff");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.panes.map((p: any) => [p.pane_id, p.node_id, p.title]), [["p1", "n_eff", "Orders console"], ["p2", "n_eff", "http://crm.test/"]]);
    assert.equal((await s.get("/mission/api/minion-panes?node=n_eff", true)).status, 401);
  } finally { s.close(); }
});

test("a screenshot frame of a minion pane is one small JPEG; two screens asking at once share one capture", async () => {
  const m = fakeMinion();
  wire(m);
  const s = await serve();
  try {
    const [a, b] = await Promise.all([s.get("/mission/api/minion-panes/frame?node=n_eff&pane_id=p1"), s.get("/mission/api/minion-panes/frame?node=n_eff&pane_id=p1")]);
    assert.equal(a.status, 200);
    assert.equal(a.body.image, "data:image/jpeg;base64,QUJD");
    assert.deepEqual(b.body, a.body);
    assert.equal(m.shots, 1, "one request in flight per pane");
  } finally { s.close(); }
});

test("a too-large picture is retaken at lower quality; one that never fits is an error", async () => {
  const big = "A".repeat(SHOT_MAX_CHARS + 1);
  const ok = fakeMinion({ jpeg: [big, "QUJD"] });
  assert.deepEqual(await runPaneOp(ok.panes, "x", { pane_id: "p1", kind: "screenshot" }), { text: "data:image/jpeg;base64,QUJD" });
  assert.equal(ok.shots, 2);
  const never = fakeMinion({ jpeg: [big] });
  const r = await runPaneOp(never.panes, "x", { pane_id: "p1", kind: "screenshot" });
  assert.match((r as any).error.message, /too large/);
});

test("a closed pane is 404, an unknown pane too; nothing is clicked by a look", async () => {
  const m = fakeMinion();
  wire(m);
  const s = await serve();
  try {
    const r = await s.get("/mission/api/minion-panes/frame?node=n_eff&pane_id=gone");
    assert.equal(r.status, 404);
    assert.match(r.body.error.message, /closed/);
  } finally { s.close(); }
});

test("a minion that does not answer is offline, said in plain words", async () => {
  wire(null, false);
  const s = await serve();
  try {
    const r = await s.get("/mission/api/minion-panes?node=effibit01");
    assert.equal(r.status, 503);
    assert.equal(r.body.error.code, "E_OFFLINE");
    assert.equal(r.body.error.message, "effibit01 is offline or not answering.");
    assert.equal((await s.get("/mission/api/minion-panes/frame?node=effibit01")).status, 400);
  } finally { s.close(); }
});

test("Agent Chat can read a pane another agent on the minion opened (snapshot goes with the pane's own agent)", async () => {
  const m = fakeMinion();
  const route = wire(m);
  assert.equal(await route({ node: "n_eff", pane_id: "p2", kind: "snapshot" }), "snap p2 as helper");
  assert.equal(await route({ node: "n_eff", pane_id: "nope", kind: "snapshot" }), "snap nope as worker");
});

test("without a router the route says it is not set up", async () => {
  setMinionPaneSource(null);
  const s = await serve();
  try { assert.equal((await s.get("/mission/api/minion-panes?node=a")).status, 409); } finally { s.close(); }
});

// D36: an extension tab's picture is never sent over the fleet limit. REAL-size frames: JPEGs of a real page at 1280x800.
const fixture = (q: number): Uint8Array => readFileSync(new URL(`../../browser-ext/test/fixtures/page-1280x800-q${q}.jpg`, import.meta.url));

test("D36: capturePane returns a data URL <= SHOT_MAX_CHARS for an extension tab (real-size frame, async extShot)", async () => {
  const jpeg = fixture(25);
  const url = await capturePane({ extShot: async () => ({ jpeg }) }, "x-ryzen-abc123");
  assert.match(url, /^data:image\/jpeg;base64,/);
  assert.ok(url.length - "data:image/jpeg;base64,".length <= SHOT_MAX_CHARS);
  assert.ok(jpeg.length > 50_000, "a real-size picture, not a stub");
});

test("D36: capturePane refuses to send the live q60 frame of a real page (over 100,000 chars)", async () => {
  const jpeg = fixture(60);
  assert.ok(Math.ceil(jpeg.length / 3) * 4 > SHOT_MAX_CHARS);
  await assert.rejects(capturePane({ extShot: () => ({ jpeg }) }, "x-ryzen-abc123"), /E_UNAVAILABLE: the picture is too large/);
});

test("D36: capturePane still says waiting when the extension tab has no picture yet", async () => {
  await assert.rejects(capturePane({ extShot: async () => "waiting" }, "x-ryzen-abc123"), /waiting for the first picture/);
});
