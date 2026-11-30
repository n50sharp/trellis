import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { BrowserExtService, createBrowserExtHttp } from "../../mission/src/browserext/index.ts";
import type { WsConn } from "../../mission/src/browserext/ws.ts";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { createLearnWiring, type LearnPaneController } from "./wire_learn.ts";

async function waitFor<T>(fn: () => Promise<T | undefined | false> | T | undefined | false, timeoutMs = 2000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() >= deadline) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}

function fakeWs() {
  const sent: Array<Record<string, unknown>> = [];
  let onMsg: (text: string) => void = () => {};
  let onCls: () => void = () => {};
  let closed = false;
  const ws: WsConn = {
    send(text: string) {
      if (closed) return false;
      sent.push(JSON.parse(text));
      return true;
    },
    close() {
      if (closed) return;
      closed = true;
      onCls();
    },
    get closed() {
      return closed;
    },
    onMessage(fn) {
      onMsg = fn;
    },
    onClose(fn) {
      onCls = fn;
    },
  };
  return {
    ws,
    sent,
    receive(m: Record<string, unknown>) {
      onMsg(JSON.stringify(m));
    },
    close() {
      ws.close();
    },
  };
}

test("r79_ext_learn: wire_learn picks extension capture for a browser_ext pane and tab detach stops it", async () => {
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "r79-wire-"));
  try {
    const ext = new BrowserExtService({ nodeId: "node-1" });
    const { ticket } = ext.issueTicket();
    const { session_token } = ext.pair(ticket);
    const conn = fakeWs();
    ext.connect(session_token, conn.ws);
    conn.receive({ type: "hello", ext_version: "0.1.0", browser: "chrome", caps: ["shot", "learn"] });
    conn.receive({ type: "tab_attached", tab: { tab_id: 9, title: "Gods Eye", url: "https://ge.example.com/map" } });
    const paneId = ext.list()[0]!.pane_id;

    const ctl: LearnPaneController = {
      list: () => [],
      get: () => undefined,
    };
    const approvals = createRunApprovals();
    approvals.setMissionMode("m1", "advisor");
    const ledger: Array<{ kind: string; payload: Record<string, unknown> }> = [];

    const wiring = createLearnWiring({
      controller: ctl,
      browserExt: ext,
      stateDir,
      approvals,
      mode: () => "advisor",
      append: async (ev) => void ledger.push(...(ev as any)),
      settleMs: 0,
    })!;
    assert.ok(wiring);

    // Start Learn API on the browser_ext pane; approve via runApprovals
    const startP = wiring.api.start({ pane_id: paneId });
    const pending = await waitFor(() => {
      const p = approvals.pending();
      return p.length > 0 ? p : undefined;
    });
    assert.equal(pending.length, 1);
    approvals.decide(pending[0]!.id, "approve", "owner");

    const startMsg = await waitFor(() => conn.sent.find((m) => m.type === "learn_api_start"));
    assert.ok(startMsg, "wire_learn must pick extension capture for browser_ext pane");
    conn.receive({ type: "learn_api_start_result", req_id: startMsg.req_id, ok: true });

    const session = await startP;
    assert.equal(session.pane_id, paneId);
    assert.equal(session.state, "learning");

    // Simulate call from extension
    conn.receive({
      type: "learn_api_call",
      tab_id: 9,
      call: {
        n: 1,
        t: Date.now(),
        dur_ms: 5,
        method: "GET",
        url: "https://ge.example.com/api/layers",
        host: "ge.example.com",
        path: "/api/layers",
        resource: "fetch",
        write: false,
        status: 200,
        mime: "application/json",
        request: { headers: {} },
        response: { headers: {}, body: "[]", bytes: 2, truncated: false, sha256: "abc" },
      },
    });

    // Detach the tab -> stops the running session
    conn.receive({ type: "tab_detached", tab_id: 9 });
    await waitFor(() => ledger.some((e) => e.kind === "learn_api_stopped" && e.payload.reason === "pane_closed"));

    assert.equal(wiring.api.status(paneId).learning, false);
    assert.ok(ledger.some((e) => e.kind === "learn_api_started"));
    assert.ok(ledger.some((e) => e.kind === "learn_api_stopped" && e.payload.reason === "pane_closed"));

    // Verify BrowserExtHttp is also exported and constructible
    assert.ok(createBrowserExtHttp(ext));
    wiring.close();
  } finally {
    await fs.rm(stateDir, { recursive: true, force: true });
  }
});

test("r79_ext_learn: sidepanel HTTP routes run Watch me with Apprentice approval and save skill", async () => {
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "r79-http-"));
  const ext = new BrowserExtService({ nodeId: "node-1" });
  const { ticket } = ext.issueTicket();
  const { session_token } = ext.pair(ticket);
  const conn = fakeWs();
  ext.connect(session_token, conn.ws);
  conn.receive({ type: "hello", ext_version: "0.1.0", browser: "chrome", caps: ["shot", "learn"] });
  conn.receive({ type: "tab_attached", tab: { tab_id: 5, title: "Inbox", url: "https://mail.example.com/" } });

  const ctl: LearnPaneController = { list: () => [], get: () => undefined };
  const approvals = createRunApprovals();
  approvals.setMissionMode("m1", "advisor");
  const wiring = createLearnWiring({
    controller: ctl,
    browserExt: ext,
    stateDir,
    approvals,
    mode: () => "advisor",
    append: async () => {},
    settleMs: 0,
  })!;
  const extHttp = createBrowserExtHttp(ext);
  const srv = http.createServer((req, res) => {
    void extHttp.handle(req, res).then((handled) => {
      if (!handled) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}/mission/api/browser/learn`;

  try {
    // Start Watch me -> waits on Apprentice approval
    const startP = fetch(`${base}/rec/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tab_id: 5, name: "Open inbox" }),
    });
    const st = await waitFor(async () => {
      const r = await fetch(`${base}/status?tab_id=5`);
      const j = (await r.json()) as { approvals: Array<{ id: string }> };
      return j.approvals.length > 0 ? j : undefined;
    });
    assert.equal(st.approvals.length, 1);

    // Approve via sidepanel HTTP route
    const apRes = await fetch(`${base}/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: st.approvals[0]!.id, decision: "approve" }),
    });
    assert.equal(apRes.status, 200);

    const recStartMsg = await waitFor(() => conn.sent.find((m) => m.type === "learn_rec_start"));
    conn.receive({ type: "learn_rec_start_result", req_id: recStartMsg.req_id, ok: true });

    const started = await startP;
    assert.equal(started.status, 200);

    // Feed a click event from the tab
    conn.receive({
      type: "learn_rec_event",
      tab_id: 5,
      event: { type: "down", x: 50, y: 60, target: { role: "button", name: "Compose", box: { x: 20, y: 40, w: 60, h: 30 } }, vw: 1280, vh: 800 },
    });
    await waitFor(async () => {
      const r = await fetch(`${base}/status?tab_id=5`);
      const j = (await r.json()) as { rec: { session: { steps: number } | null } };
      return (j.rec.session?.steps ?? 0) > 0 ? j : undefined;
    });

    // Stop and save skill
    const stopP = fetch(`${base}/rec/stop`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tab_id: 5, save: true }),
    });
    const recStopMsg = await waitFor(() => conn.sent.find((m) => m.type === "learn_rec_stop"));
    conn.receive({ type: "learn_rec_stop_result", req_id: recStopMsg.req_id, ok: true });

    const stopped = await stopP;
    assert.equal(stopped.status, 200);
    const body = (await stopped.json()) as { skill?: { name: string }; session: { state: string } };
    assert.equal(body.session.state, "saved");
    assert.equal(body.skill?.name, "Open inbox");
  } finally {
    wiring.close();
    srv.close();
    await fs.rm(stateDir, { recursive: true, force: true });
  }
});
