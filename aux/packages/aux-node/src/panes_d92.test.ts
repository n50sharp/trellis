// D92 (Kheira v1.0.4): the minion page canvas shows an add-on tab again after the link to the core drops and comes back.
// Real minion page server, real pane controller (its canvas bridge), the real add-on wiring over a real WebSocket, and a core
// whose live.publish fails with EPIPE on demand.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fakeCore as makeFakePaneCore } from "../../pane/src/controller/fake.ts";
import { SerialPublisher } from "../../pane/src/live/publish.ts";
import { createBrowserExt } from "./browser_ext.ts";
import { LivePaneController, SocketCoreApi } from "./panes.ts";
import { wireMinionPages } from "./wire_ui_minion.ts";

const JPEG_B64 = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");

async function rig(o: { fleetStatus?: () => Promise<{ node_id?: string }> } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "d92-"));
  const configDir = path.join(dir, "config");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "aux.toml"), "[minion_pages]\nport = 0\n");
  const port = {
    role: "minion",
    hello: async () => ({ role: "minion" }),
    call: async (method: string) => {
      if (method === "fleet.status") return { state: "connected", overlord: "ov-1", ...(o.fleetStatus ? await o.fleetStatus() : { node_id: "n-1" }) };
      return {};
    },
    subscribe: () => () => {},
    ledgerAppend: async () => [],
    ledgerRead: async () => [],
  };
  // a minion core takes live.publish but loops nothing back; `down` makes it close the connection the way effibit01's did
  const ctl = { down: false, hang: false, publishes: 0 };
  const liveCore = {
    call: async () => ({}),
    subscribe: () => () => {},
    publish: async () => {
      ctl.publishes++;
      if (ctl.hang) return new Promise<never>(() => {});
      if (ctl.down) throw Object.assign(new Error("read EPIPE"), { code: "EPIPE" });
      return { dropped: false };
    },
  };
  const publisher = new SerialPublisher(liveCore as never);
  const paneCore = makeFakePaneCore();
  const controller = new LivePaneController({ api: paneCore.api, minion: "n-1" }, liveCore as never, publisher as never);
  const lines: string[] = [];
  const ext = createBrowserExt({ nodeId: () => "n-1", core: { call: async () => [{ event_id: "e1" }] as never }, publisher, stateDir: path.join(dir, "state"), desktop: () => null, onError: (e: unknown) => lines.push(e instanceof Error ? e.message : String(e)) });
  const w = await wireMinionPages({
    port: port as never, runner: null, turns: async () => ({ turn: async () => ({ stop_reason: "end" }), listAgents: async () => ["worker"] }),
    stateDir: path.join(dir, "state"), configDir, panes: ext.panes(controller) as never, browserExt: ext.http, onError() {},
  } as never);
  assert.ok(w);
  const base = `http://127.0.0.1:${w.handle.port}`;
  const post = async (p: string, body?: unknown) => (await fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) })).json() as Promise<any>;
  const t = await post("/mission/api/browser/ticket");
  const paired = await post("/mission/api/browser/pair", { ticket: t.ticket });
  const ws = new WebSocket(`${base.replace("http", "ws")}/mission/api/browser/session`, [`trellis-ext.${paired.session_token}`]);
  await new Promise<void>((res, rej) => { ws.onopen = () => res(); ws.onerror = () => rej(new Error("ws failed")); });
  ws.send(JSON.stringify({ type: "hello", ext_version: "0.1.0", browser: "Edge", caps: [] }));
  ws.send(JSON.stringify({ type: "tab_attached", tab: { tab_id: 7, title: "God's Eye View", url: "http://127.0.0.1:42003/" } }));
  for (let i = 0; i < 100 && ext.service.list().length === 0; i++) await new Promise((x) => setTimeout(x, 10));
  const paneId = ext.service.list()[0]!.pane_id;
  const sendFrame = (): void => ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: JPEG_B64, w: 100, h: 80 }));
  const aborts: AbortController[] = [];
  /** A stream that collects what it gets; `text()` is everything so far. */
  const watch = async (node: string) => {
    const ac = new AbortController();
    aborts.push(ac);
    const res = await fetch(`${base}/canvas/${node}/${paneId}/stream?profile=full`, { signal: ac.signal });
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
    return { status: res.status, text: () => got, frames: () => (got.match(/live\.frame/g) ?? []).length };
  };
  const until = async (cond: () => boolean, ms: number): Promise<boolean> => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (cond()) return true;
      await new Promise((x) => setTimeout(x, 25));
    }
    return cond();
  };
  return {
    base, paneId, ctl, lines, sendFrame, watch, until, listed: async () => ((await (await fetch(`${base}/canvas/api/panes`)).json()) as { panes: Array<{ pane_id: string; node_id: string }> }).panes,
    async close() {
      for (const a of aborts) a.abort();
      ws.close();
      ext.service.close();
      await controller.closeAll("stop");
      await w!.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("D92: the core drops the link (EPIPE) and comes back: frames of the add-on tab reach the page stream again within 5 s", async () => {
  const r = await rig();
  const pump = setInterval(r.sendFrame, 40);
  try {
    const s = await r.watch("n-1");
    assert.ok(await r.until(() => s.frames() >= 2, 3000), "frames flow before the drop");
    r.ctl.down = true;
    const before = s.frames();
    await new Promise((x) => setTimeout(x, 2100)); // the add-on service passes at most 2 pictures a second
    // the page's own canvas does not need the core: it keeps getting frames while the link is down
    assert.ok(s.frames() - before >= 3, `frames during the drop: ${s.frames() - before}`);
    r.ctl.down = false;
    const mark = s.frames();
    assert.ok(await r.until(() => s.frames() >= mark + 3, 5000), "new frames after the link is back");
    // D98: "down" needs 3 failures in a row, and "back" is said at the next probe (every linkProbeMs, 2 s), so it may come after the frames
    assert.ok(await r.until(() => r.lines.some((l) => /is back/.test(l)), 5000), r.lines.join(" | "));
    assert.ok(r.lines.some((l) => /is down/.test(l)), r.lines.join(" | "));
  } finally {
    clearInterval(pump);
    await r.close();
  }
});

test("D92: a page that opens the stream after the drop gets the latest frame at once, with no new frame coming", async () => {
  const r = await rig();
  try {
    r.sendFrame();
    r.ctl.down = true;
    r.sendFrame();
    await new Promise((x) => setTimeout(x, 200));
    r.ctl.down = false;
    const late = await r.watch("n-1");
    assert.ok(await r.until(() => late.frames() >= 1, 2000), `late stream bytes: ${late.text().slice(0, 100)}`);
  } finally {
    await r.close();
  }
});

test("D92: a core that stops answering the publish does not stop the page canvas (frames still reach the stream)", async () => {
  const r = await rig();
  const pump = setInterval(r.sendFrame, 40);
  try {
    const s = await r.watch("n-1");
    assert.ok(await r.until(() => s.frames() >= 1, 3000));
    r.ctl.hang = true;
    const before = s.frames();
    await new Promise((x) => setTimeout(x, 2100)); // the add-on service passes at most 2 pictures a second
    assert.ok(s.frames() - before >= 3, `frames while the core is silent: ${s.frames() - before}`);
  } finally {
    clearInterval(pump);
    await r.close();
  }
});

test("D92: when fleet.status fails during the drop the page still lists its panes under the real node id, and 'local' streams the same", async () => {
  let fail = false;
  const r = await rig({ fleetStatus: async () => { if (fail) throw new Error("read EPIPE"); return { node_id: "n-1" }; } });
  const pump = setInterval(r.sendFrame, 40);
  try {
    const first = await r.watch("n-1");
    assert.ok(await r.until(() => first.frames() >= 1, 3000));
    fail = true;
    const listed = (await r.listed()).find((p) => p.pane_id === r.paneId);
    assert.equal(listed?.node_id, "n-1", "the node id does not fall back to 'local' once it is known");
    for (const node of [listed!.node_id, "local", "n-local"]) {
      const s = await r.watch(node);
      assert.ok(await r.until(() => s.frames() >= 2, 3000), `node ${node}: ${s.text().slice(0, 100)}`);
    }
  } finally {
    clearInterval(pump);
    await r.close();
  }
});

test("D92: live.subscribe of the core socket is taken up again after a close even when the first tries fail", async () => {
  const api = new SocketCoreApi("/nonexistent/core.sock") as unknown as {
    connectLive(kinds: string[]): Promise<boolean>;
    close(): void;
    bridge: { subscribeLive(kinds: string[], on: unknown, onClose: (e?: Error) => void): Promise<{ close(): void }> };
  };
  let attempts = 0;
  let closeFirst: ((e?: Error) => void) | null = null;
  let live = false;
  api.bridge.subscribeLive = async (_k, _on, onClose) => {
    attempts++;
    if (attempts === 1) {
      closeFirst = onClose;
      return { close() {} };
    }
    if (attempts <= 3) throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    live = true;
    return { close() {} };
  };
  try {
    assert.equal(await api.connectLive(["live.watch"]), true);
    closeFirst!(new Error("read EPIPE"));
    const end = Date.now() + 5000;
    while (!live && Date.now() < end) await new Promise((x) => setTimeout(x, 50));
    assert.ok(live, `subscribed again within 5 s (attempts: ${attempts})`);
  } finally {
    api.close();
  }
});

test("D92: a live.publish the core never answers ends with an error instead of holding the line for ever", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "d92s-"));
  const sock = path.join(dir, "core.sock");
  const sockets = new Set<net.Socket>();
  const srv = http.createServer(() => { /* never answers */ });
  srv.on("connection", (s) => { sockets.add(s); s.on("close", () => sockets.delete(s)); });
  await new Promise<void>((r) => srv.listen(sock, r));
  const api = new SocketCoreApi(sock, undefined, { publishTimeoutMs: 200 });
  try {
    const t0 = Date.now();
    await assert.rejects(api.publish({ kind: "live.frame", pane_id: "x", body_type: "image/jpeg" } as never, new Uint8Array(3)), /timed out/);
    assert.ok(Date.now() - t0 < 3000);
  } finally {
    api.close();
    for (const s of sockets) s.destroy();
    await new Promise<void>((r) => srv.close(() => r()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
