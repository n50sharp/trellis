// D105 (Kheira v1.0.6): after a Kheira restart on the minion, an attached add-on tab gets live pictures again within 5 s.
// Real minion page server (started twice on one state folder = a node restart), the real add-on wiring over a real WebSocket,
// and an add-on that reconnects with its saved token, says hello and lists its tab, but whose screencast sends no new frame
// (a page that did not change, a tab Edge does not paint): only the one-off picture ("shot") still works, like the real add-on.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fakeCore as makeFakePaneCore } from "../../pane/src/controller/fake.ts";
import { SerialPublisher } from "../../pane/src/live/publish.ts";
import { createBrowserExt } from "./browser_ext.ts";
import { LivePaneController } from "./panes.ts";
import { wireMinionPages } from "./wire_ui_minion.ts";

const JPEG_B64 = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");

/** One run of the node on `dir` (its state folder keeps the add-on's pairing, so a second run is a restart). */
async function startNode(dir: string, ctl: { publishes: number }, liveQuietMs = 300) {
  const configDir = path.join(dir, "config");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "aux.toml"), "[minion_pages]\nport = 0\n");
  const port = {
    role: "minion",
    hello: async () => ({ role: "minion" }),
    call: async (method: string) => (method === "fleet.status" ? { state: "connected", overlord: "ov-1", node_id: "n-1" } : {}),
    subscribe: () => () => {},
    ledgerAppend: async () => [],
    ledgerRead: async () => [],
  };
  const liveCore = {
    call: async () => ({}),
    subscribe: () => () => {},
    publish: async () => {
      ctl.publishes++;
      return { dropped: false };
    },
  };
  const publisher = new SerialPublisher(liveCore as never);
  const controller = new LivePaneController({ api: makeFakePaneCore().api, minion: "n-1" }, liveCore as never, publisher as never);
  const ext = createBrowserExt({
    nodeId: () => "n-1",
    core: { call: async () => [{ event_id: "e1" }] as never },
    publisher,
    stateDir: path.join(dir, "state"),
    desktop: () => null,
    liveQuietMs,
    liveCheckMs: 100,
  });
  const w = await wireMinionPages({
    port: port as never,
    runner: null,
    turns: async () => ({ turn: async () => ({ stop_reason: "end" }), listAgents: async () => ["worker"] }),
    stateDir: path.join(dir, "state"),
    configDir,
    panes: ext.panes(controller) as never,
    browserExt: ext.http,
    onError() {},
  } as never);
  assert.ok(w);
  const base = `http://127.0.0.1:${w.handle.port}`;
  return {
    base,
    ext,
    async stop() {
      ext.service.close();
      await controller.closeAll("stop");
      await w.close();
    },
  };
}

/** The add-on: connects with `token`, says hello with the picture cap, lists tab 7, answers a picture request, sends NO frame by itself. */
async function connectAddon(base: string, token: string, shots: { n: number }): Promise<WebSocket> {
  const ws = new WebSocket(`${base.replace("http", "ws")}/mission/api/browser/session`, [`trellis-ext.${token}`]);
  await new Promise<void>((res, rej) => {
    ws.onopen = () => res();
    ws.onerror = () => rej(new Error("ws failed"));
  });
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data)) as { type?: string; req_id?: string };
    if (m.type === "shot") {
      shots.n++;
      ws.send(JSON.stringify({ type: "shot_result", req_id: m.req_id, ok: true, result: { jpeg_b64: JPEG_B64, w: 100, h: 80 } }));
    }
  };
  ws.send(JSON.stringify({ type: "hello", ext_version: "0.1.0", browser: "Edge", caps: ["shot"] }));
  ws.send(JSON.stringify({ type: "tab_attached", tab: { tab_id: 7, title: "God's Eye View", url: "http://127.0.0.1:42003/" } }));
  return ws;
}

const until = async (cond: () => boolean, ms: number): Promise<boolean> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await new Promise((x) => setTimeout(x, 25));
  }
  return cond();
};

test("D105: after a node restart an attached add-on tab gets new frames within 5 s (page stream and core), without the owner doing anything", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "d105-"));
  const ctl = { publishes: 0 };
  const shots = { n: 0 };
  let node = await startNode(dir, ctl);
  const aborts: AbortController[] = [];
  let ws: WebSocket | undefined;
  try {
    // first run: pair, attach, one frame arrives
    const post = async (p: string) => (await fetch(node.base + p, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).json() as Promise<any>;
    const t = await post("/mission/api/browser/ticket");
    const paired = (await (await fetch(node.base + "/mission/api/browser/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ticket: t.ticket }) })).json()) as { session_token: string };
    ws = await connectAddon(node.base, paired.session_token, shots);
    assert.ok(await until(() => node.ext.service.list().length === 1, 2000), "tab listed on the first run");
    ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: JPEG_B64, w: 100, h: 80 }));
    assert.ok(await until(() => ctl.publishes >= 1, 2000), "first frame reached the core");

    // the node restarts: the add-on's socket closes, the node starts again on the same state folder, the add-on comes back
    ws.close();
    await node.stop();
    node = await startNode(dir, ctl);
    ws = await connectAddon(node.base, paired.session_token, shots);
    assert.ok(await until(() => node.ext.service.list().length === 1, 2000), "tab listed again after the restart");
    const paneId = node.ext.service.list()[0]!.pane_id;

    // the page of the new node opens its stream and counts frames; the add-on sends nothing by itself
    const ac = new AbortController();
    aborts.push(ac);
    const res = await fetch(`${node.base}/canvas/n-1/${paneId}/stream?profile=full`, { signal: ac.signal });
    let got = "";
    void (async () => {
      const reader = res.body!.getReader();
      try {
        for (;;) {
          const n = await reader.read();
          if (n.done) break;
          got += Buffer.from(n.value).toString("latin1");
        }
      } catch {
        /* aborted */
      }
    })();
    const frames = (): number => (got.match(/live\.frame/g) ?? []).length;
    const before = ctl.publishes;
    assert.ok(await until(() => frames() >= 2, 5000), `page frames within 5 s: ${frames()}`);
    assert.ok(ctl.publishes - before >= 2, `core publishes within 5 s: ${ctl.publishes - before}`);
    assert.ok(shots.n >= 1, "the add-on was asked for a one-off picture (no redraw of the owner's tab)");
  } finally {
    for (const a of aborts) a.abort();
    ws?.close();
    await node.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("D105: a tab whose screencast keeps sending is never asked for a one-off picture", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "d105b-"));
  const ctl = { publishes: 0 };
  const shots = { n: 0 };
  // the service lets a tab's picture through every 500 ms, so "quiet" has to be longer than that
  const node = await startNode(dir, ctl, 1500);
  let ws: WebSocket | undefined;
  const pump = setInterval(() => ws?.readyState === 1 && ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: JPEG_B64, w: 100, h: 80 })), 100);
  try {
    const t = (await (await fetch(node.base + "/mission/api/browser/ticket", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).json()) as { ticket: string };
    const paired = (await (await fetch(node.base + "/mission/api/browser/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ticket: t.ticket }) })).json()) as { session_token: string };
    ws = await connectAddon(node.base, paired.session_token, shots);
    await new Promise((x) => setTimeout(x, 3000));
    assert.ok(ctl.publishes >= 2, `frames flow: ${ctl.publishes}`);
    assert.equal(shots.n, 0, "no one-off picture was asked while frames arrive");
  } finally {
    clearInterval(pump);
    ws?.close();
    await node.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
