// X2: when the add-on's network-capture start times out, Kheira tells the add-on to stop, so the next run is not refused.
// Real browser-ext service and a stub add-on over a real WebSocket (rig taken from src/browser_ext_d80.test.ts addonRig);
// the learn wiring is driven as in src/r79_ext_learn.test.ts (api.start, then approve the one card).
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { createBrowserExt } from "./browser_ext.ts";
import { createLearnWiring, type LearnPaneController } from "./wire_learn.ts";

const quietCore = { call: async () => [{ event_id: "e1" }] as never };
const okPublisher = { publish: async () => ({}) } as never;

type Msg = Record<string, any>;
type Reply = (m: Msg) => void;

async function waitFor<T>(what: string, fn: () => T | undefined | false, timeoutMs = 1500): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** `onLearn` plays the add-on for the learn_api_* requests; page reads are always answered at once. */
async function rig(requestTimeoutMs: number, onLearn: (m: Msg, reply: Reply) => void) {
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "x2-unstick-"));
  const ext = createBrowserExt({ nodeId: () => "minion", core: quietCore, publisher: okPublisher, desktop: () => null, requestTimeoutMs, stateDir });
  const server = http.createServer((req, res) => {
    void ext.http.handle(req, res).then((done) => {
      if (!done) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  server.on("upgrade", (req, socket, head) => {
    if (!ext.http.upgrade(req, socket, head)) socket.destroy();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (p: string, body?: unknown) => (await fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) })).json() as Promise<any>;
  const t = await post("/mission/api/browser/ticket");
  const paired = await post("/mission/api/browser/pair", { ticket: t.ticket });
  const ws = new WebSocket(`${base.replace("http", "ws")}/mission/api/browser/session`, [`trellis-ext.${paired.session_token}`]);
  await new Promise<void>((res, rej) => {
    ws.onopen = () => res();
    ws.onerror = () => rej(new Error("ws failed"));
  });
  const got: Msg[] = [];
  const send = (m: Msg) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
  };
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data)) as Msg;
    got.push(m);
    if (m.type === "snapshot") send({ type: "snapshot_result", req_id: m.req_id, ok: true, result: { text: "Page: App", url: "https://app.example.com/", title: "App" } });
    else if (String(m.type).startsWith("learn_api_")) onLearn(m, send);
  };
  send({ type: "hello", ext_version: "0.1.0", browser: "Chrome 140", caps: ["learn"] });
  send({ type: "tab_attached", tab: { tab_id: 7, title: "App", url: "https://app.example.com/" } });
  await waitFor("the tab to be attached", () => ext.service.list().length > 0);
  const paneId = ext.service.list()[0]!.pane_id;

  const approvals = createRunApprovals();
  approvals.setMissionMode("m1", "advisor");
  const ctl: LearnPaneController = { list: () => [], get: () => undefined };
  const wiring = createLearnWiring({ controller: ctl, browserExt: ext.service, stateDir, approvals, mode: () => "advisor", append: async () => {}, settleMs: 0 })!;

  return {
    got,
    paneId,
    wiring,
    /** Learn API on the tab, with the owner's yes. Resolves or rejects as api.start does. */
    async learn() {
      const started = wiring.api.start({ pane_id: paneId });
      started.catch(() => {});
      const card = await waitFor("the approval card", () => approvals.pending()[0]);
      approvals.decide(card.id, "approve", "owner");
      return started;
    },
    async close() {
      wiring.close();
      ws.close();
      ext.service.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      await fs.rm(stateDir, { recursive: true, force: true });
    },
  };
}

const stopsFor7 = (got: Msg[]) => got.filter((m) => m.type === "learn_api_stop" && Number(m.tab_id) === 7);

test("x2: a start the add-on answers too late is followed by a stop for that tab", async () => {
  let late: ReturnType<typeof setTimeout> | undefined;
  const r = await rig(400, (m, reply) => {
    if (m.type === "learn_api_start") late = setTimeout(() => reply({ type: "learn_api_start_result", req_id: m.req_id, ok: true }), 700);
    else reply({ type: "learn_api_stop_result", req_id: m.req_id, ok: true });
  });
  try {
    await assert.rejects(r.learn(), /cannot look at the app's network/);
    await waitFor("learn_api_stop for tab 7", () => stopsFor7(r.got).length > 0);
    assert.equal(r.wiring.api.status(r.paneId).learning, false);
  } finally {
    clearTimeout(late);
    await r.close();
  }
});

test("x2: the failure reply does not wait for the stop", async () => {
  let startAt = 0;
  const r = await rig(1000, (m) => {
    if (m.type === "learn_api_start") startAt = Date.now(); // neither the start nor the stop is ever answered
  });
  try {
    await assert.rejects(r.learn(), /cannot look at the app's network/);
    const took = Date.now() - startAt;
    assert.ok(took < 1700, `the error took ${took} ms; one time-out is 1000 ms, waiting for the stop too would be 2000 ms`);
    await waitFor("learn_api_stop for tab 7", () => stopsFor7(r.got).length > 0);
  } finally {
    await r.close();
  }
});

test("x2: with an old add-on that refuses a second start, the run after a time-out succeeds", async () => {
  const capturing = new Set<number>();
  let starts = 0;
  const r = await rig(400, (m, reply) => {
    const tab = Number(m.tab_id);
    if (m.type === "learn_api_stop") {
      capturing.delete(tab);
      reply({ type: "learn_api_stop_result", req_id: m.req_id, ok: true });
      return;
    }
    starts++;
    if (capturing.has(tab)) {
      reply({ type: "learn_api_start_result", req_id: m.req_id, ok: false, error: { code: "E_BAD_REQUEST", message: `Network capture is already running on tab ${tab}` } });
      return;
    }
    capturing.add(tab);
    if (starts > 1) reply({ type: "learn_api_start_result", req_id: m.req_id, ok: true }); // the first one is never answered
  });
  try {
    await assert.rejects(r.learn(), /cannot look at the app's network/);
    const session = await r.learn();
    assert.equal(session.state, "learning");
    assert.equal(starts, 2);
  } finally {
    await r.close();
  }
});
