// D92 (Kheira v1.0.4): a page that opens the stream of a pane later gets the latest frame at once, and on a canvas that carries
// only one machine's panes (a minion page) the node part of the address does not have to match a node name.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { createCanvasRoutes } from "./index.ts";
import type { CoreBridge, LiveMessage } from "./types.ts";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
const frame = (from: string, paneId: string, seq: number): LiveMessage => ({
  from,
  header: { kind: "live.frame", pane_id: paneId, seq, t_ms: seq, w: 100, h: 80, css_w: 100, css_h: 80, step: 0, lease: { state: "agent", holder: "agent" } } as LiveMessage["header"],
  body: JPEG,
});

function rig(extra: { singleNode?: boolean } = {}) {
  let push: (m: LiveMessage) => void = () => {};
  const core: CoreBridge = {
    fleetStatus: async () => ({ nodes: [] }),
    publishWatch: async () => true,
    subscribeLive: async (_k, onMessage) => {
      push = onMessage;
      return { close() {} };
    },
  };
  const routes = createCanvasRoutes({ core, unknownPaneGraceMs: 150, ...extra });
  const server = http.createServer((req, res) => void routes.handle(req, res));
  return {
    routes,
    emit: (m: LiveMessage) => push(m),
    async start(): Promise<string> {
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      await new Promise((r) => setTimeout(r, 20)); // subscribeLive is async
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    },
    async stop(): Promise<void> {
      routes.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

/** Reads a stream until the text has `needle` or `ms` passed; returns what was read. */
async function readUntil(url: string, needle: string, ms: number): Promise<string> {
  const ac = new AbortController();
  const res = await fetch(url, { signal: ac.signal });
  assert.equal(res.status, 200);
  const reader = res.body!.getReader();
  let got = "";
  const deadline = Date.now() + ms;
  try {
    while (Date.now() < deadline && !got.includes(needle)) {
      const next = await Promise.race([reader.read(), new Promise<null>((r) => setTimeout(() => r(null), 100))]);
      if (next?.done) break;
      if (next) got += Buffer.from(next.value!).toString("latin1");
    }
  } finally {
    ac.abort();
  }
  return got;
}

test("D92: a stream opened after the last frame came gets that frame at once", async () => {
  const r = rig();
  const base = await r.start();
  try {
    r.emit(frame("n-1", "x-7-abc", 1));
    r.emit(frame("n-1", "x-7-abc", 2));
    const got = await readUntil(`${base}/n-1/x-7-abc/stream`, "live.frame", 1500);
    assert.match(got, /live\.frame/, `late stream bytes: ${got.slice(0, 200)}`);
    assert.match(got, /"seq":2/, "the newest frame, not the first");
  } finally {
    await r.stop();
  }
});

test("D92: a pane that closed is not replayed", async () => {
  const r = rig();
  const base = await r.start();
  try {
    r.emit(frame("n-1", "x-7-abc", 1));
    r.emit({ from: "n-1", header: { kind: "live.overlay", pane_id: "x-7-abc", seq: 2 } as LiveMessage["header"], body: new Uint8Array(0), jsonBody: { item: "pane_closed" } });
    const res = await fetch(`${base}/n-1/x-7-abc/stream`);
    assert.equal(res.status, 404);
  } finally {
    await r.stop();
  }
});

test("D92: on a one-machine canvas the stream answers under any node name, the real one or 'local'", async () => {
  const r = rig({ singleNode: true });
  const base = await r.start();
  try {
    r.emit(frame("n-1", "x-7-abc", 1));
    for (const node of ["n-1", "local", "n-local"]) {
      const got = await readUntil(`${base}/${node}/x-7-abc/stream`, "live.frame", 1500);
      assert.match(got, /live\.frame/, `node ${node}: ${got.slice(0, 200)}`);
    }
    // and a frame that comes while the stream is open reaches a stream opened under another name
    const ac = new AbortController();
    const res = await fetch(`${base}/local/x-7-abc/stream`, { signal: ac.signal });
    const reader = res.body!.getReader();
    await reader.read(); // the replayed frame
    r.emit(frame("n-1", "x-7-abc", 9));
    const next = await Promise.race([reader.read(), new Promise<null>((x) => setTimeout(() => x(null), 1500))]);
    ac.abort();
    assert.ok(next && !next.done, "a new frame reached the stream opened as /local/");
    assert.match(Buffer.from(next.value!).toString("latin1"), /"seq":9/);
  } finally {
    await r.stop();
  }
});

test("D92: with several nodes on the canvas (the overlord) the node part still has to match", async () => {
  const r = rig();
  const base = await r.start();
  try {
    r.emit(frame("n-1", "x-7-abc", 1));
    const got = await readUntil(`${base}/n-2/x-7-abc/stream`, "live.frame", 600);
    assert.doesNotMatch(got, /live\.frame/);
  } finally {
    await r.stop();
  }
});
