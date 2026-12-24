import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { runApprovalKind } from "../assist/approvals.ts";
import { createRunApprovals } from "../trust/run_approvals.ts";
import { createBrowserExtHttp } from "./http.ts";
import { BrowserExtError, BrowserExtService } from "./service.ts";

async function postJson(base: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
  const r = await fetch(`http://${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  return { status: r.status, json: await r.json() };
}

async function setupRig(opts: { failApi?: boolean } = {}) {
  const approvals = createRunApprovals();
  const svc = new BrowserExtService({ nodeId: "ryzen", requestTimeoutMs: 2000 });

  let inflight: Promise<"approve" | "deny"> | null = null;
  const started: { rec: string[]; api: string[] } = { rec: [], api: [] };
  const stopped: { rec: string[]; api: string[] } = { rec: [], api: [] };

  const askOnce = async (paneId: string, what: string): Promise<void> => {
    if (!inflight) {
      const req = approvals.request({
        agent_id: "learn",
        task_id: `learn-rec:${paneId}:1`,
        what,
        tool: "learn",
        timeout_ms: 5000,
      });
      inflight = req.decision
        .then((d) => (d === "approve" ? "approve" : "deny"))
        .finally(() => {
          inflight = null;
        });
    }
    const decision = await inflight;
    if (decision !== "approve") {
      throw new BrowserExtError("E_DENIED", "the owner did not approve watching and learning this tab; nothing was recorded");
    }
  };

  svc.setLearnHandler({
    status: (paneId) => ({
      attached: true,
      pane_id: paneId,
      mode: "advisor",
      api: { learning: started.api.includes(paneId), session: null },
      rec: { recording: started.rec.includes(paneId), session: null },
      approvals: approvals.pending().map((a) => ({ id: a.id, what: a.what })),
    }),
    startRec: async (paneId, name) => {
      await askOnce(paneId, "Watch your steps and record this app's data calls on Inbox, ryzen, for up to 10 minutes.");
      started.rec.push(paneId);
      return { session: { id: "lr-1", name, state: "recording", steps: 0, secrets: 0 } };
    },
    startApi: async (paneId) => {
      await askOnce(paneId, "Record this app's data calls on Inbox, ryzen, for up to 10 minutes.");
      if (opts.failApi) {
        throw new BrowserExtError("E_UNAVAILABLE", "api capture failed to start");
      }
      started.api.push(paneId);
      return { session: { id: "la-1", pane_id: paneId, state: "learning" } };
    },
    stopRec: async (paneId) => {
      stopped.rec.push(paneId);
      return { ok: true };
    },
    stopApi: async (paneId) => {
      stopped.api.push(paneId);
      return { ok: true };
    },
    decideApproval: (id, decision) => approvals.decide(id, decision),
  });

  const h = createBrowserExtHttp(svc);
  const server = http.createServer((req, res) => {
    void h.handle(req, res).then((done) => {
      if (!done) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  server.on("upgrade", (req, socket, head) => {
    if (!h.upgrade(req, socket, head)) socket.destroy();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `127.0.0.1:${(server.address() as AddressInfo).port}`;

  // Pair and attach tab 11 so resolvePane(11) resolves to x-11-...
  const t = await postJson(base, "/mission/api/browser/ticket");
  const paired = await postJson(base, "/mission/api/browser/pair", { ticket: t.json.ticket });
  assert.equal(paired.status, 200);
  const ws = new WebSocket(`ws://${base}/mission/api/browser/session`, [`trellis-ext.${paired.json.session_token}`]);
  await new Promise<void>((res, rej) => {
    ws.onopen = () => res();
    ws.onerror = () => rej(new Error("ws failed"));
  });
  ws.send(JSON.stringify({ type: "hello", ext_version: "0.1.0", browser: "Chrome 140" }));
  ws.send(JSON.stringify({ type: "tab_attached", tab: { tab_id: 11, title: "Inbox", url: "https://mail.example/inbox" } }));
  for (let i = 0; i < 100 && svc.list().length === 0; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(svc.list().length, 1);

  const waitForPending = async () => {
    for (let i = 0; i < 50 && approvals.pending().length === 0; i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    await new Promise((r) => setTimeout(r, 10));
  };

  const close = async () => {
    ws.close();
    svc.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  };

  return { base, approvals, started, waitForPending, close };
}

test("POST /mission/api/browser/learn/watch/start creates 1 learn_api approval; approve starts both, deny rejects both", async () => {
  const r = await setupRig();
  try {
    // 1. Approve flow
    const approveReq = postJson(r.base, "/mission/api/browser/learn/watch/start", {
      tab_id: 11,
      name: "Check inbox",
      app_name: "Inbox",
    });
    await r.waitForPending();

    const pending1 = r.approvals.pending();
    assert.equal(pending1.length, 1);
    assert.equal(runApprovalKind(pending1[0]!.task_id), "learn_api");
    assert.equal(r.approvals.decide(pending1[0]!.id, "approve"), true);

    const res1 = await approveReq;
    assert.equal(res1.status, 200);
    assert.equal(res1.json.rec?.session?.id, "lr-1");
    assert.equal(res1.json.api?.session?.id, "la-1");
    assert.equal(r.started.rec.length, 1);
    assert.equal(r.started.api.length, 1);

    // 2. Deny flow
    const denyReq = postJson(r.base, "/mission/api/browser/learn/watch/start", {
      tab_id: 11,
      name: "Check inbox",
      app_name: "Inbox",
    });
    await r.waitForPending();

    const pending2 = r.approvals.pending();
    assert.equal(pending2.length, 1);
    assert.equal(runApprovalKind(pending2[0]!.task_id), "learn_api");
    assert.equal(r.approvals.decide(pending2[0]!.id, "deny"), true);

    const res2 = await denyReq;
    assert.equal(res2.status, 403);
    assert.equal(res2.json.error?.code, "E_DENIED");
    assert.equal(r.started.rec.length, 1, "deny did not start rec");
    assert.equal(r.started.api.length, 1, "deny did not start api");
  } finally {
    await r.close();
  }
});

test("POST /mission/api/browser/learn/watch/start returns 200 with partial failure when startApi fails", async () => {
  const r = await setupRig({ failApi: true });
  try {
    const reqP = postJson(r.base, "/mission/api/browser/learn/watch/start", {
      tab_id: 11,
      name: "Check inbox",
      app_name: "Inbox",
    });
    await r.waitForPending();

    const pending = r.approvals.pending();
    assert.equal(pending.length, 1);
    assert.equal(r.approvals.decide(pending[0]!.id, "approve"), true);

    const res = await reqP;
    assert.equal(res.status, 200);
    assert.equal(res.json.rec?.session?.id, "lr-1");
    assert.equal(res.json.api, null);
    assert.match(String(res.json.api_error ?? ""), /api capture failed to start/);
  } finally {
    await r.close();
  }
});

test("R113d: removed legacy learn/rec/start, learn/api/start, and learn/approve routes return 404 while stop routes stay", async () => {
  const r = await setupRig();
  try {
    const recRes = await postJson(r.base, "/mission/api/browser/learn/rec/start", { tab_id: 11, name: "x" });
    assert.equal(recRes.status, 404);
    const apiRes = await postJson(r.base, "/mission/api/browser/learn/api/start", { tab_id: 11 });
    assert.equal(apiRes.status, 404);
    const appRes = await postJson(r.base, "/mission/api/browser/learn/approve", { id: "x", decision: "approve" });
    assert.equal(appRes.status, 404);
    const stopRec = await postJson(r.base, "/mission/api/browser/learn/rec/stop", { tab_id: 11 });
    assert.equal(stopRec.status, 200);
    const stopApi = await postJson(r.base, "/mission/api/browser/learn/api/stop", { tab_id: 11 });
    assert.equal(stopApi.status, 200);
  } finally {
    await r.close();
  }
});

test("createBrowserExtHttp().handle pins chrome-extension:// origin on HTTP routes", async () => {
  const svc = new BrowserExtService({ nodeId: "ryzen", requestTimeoutMs: 2000 });
  const h = createBrowserExtHttp(svc);
  const server = http.createServer((req, res) => {
    void h.handle(req, res).then((done) => {
      if (!done) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const allowedOrigin = "chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const deniedOrigin = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    // Pair with allowedOrigin so svc records it as the paired extension origin.
    const t = await postJson(base, "/mission/api/browser/ticket");
    assert.equal(t.status, 200);
    const pairRes = await fetch(`http://${base}/mission/api/browser/pair`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: allowedOrigin },
      body: JSON.stringify({ ticket: t.json.ticket }),
    });
    assert.equal(pairRes.status, 200);
    assert.equal(svc.isExtensionOriginAllowed(allowedOrigin), true);
    assert.equal(svc.isExtensionOriginAllowed(deniedOrigin), false);

    // Denied chrome-extension:// origin -> 403 E_FORBIDDEN on GET status and POST ticket.
    const deniedStatus = await fetch(`http://${base}/mission/api/browser/status`, {
      method: "GET",
      headers: { origin: deniedOrigin },
    });
    assert.equal(deniedStatus.status, 403);
    assert.equal((await deniedStatus.json()).error?.code, "E_FORBIDDEN");

    const deniedTicket = await fetch(`http://${base}/mission/api/browser/ticket`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: deniedOrigin },
      body: "{}",
    });
    assert.equal(deniedTicket.status, 403);
    assert.equal((await deniedTicket.json()).error?.code, "E_FORBIDDEN");

    // Allowed paired chrome-extension:// origin -> 200.
    const allowedStatus = await fetch(`http://${base}/mission/api/browser/status`, {
      method: "GET",
      headers: { origin: allowedOrigin },
    });
    assert.equal(allowedStatus.status, 200);

    const allowedTicket = await fetch(`http://${base}/mission/api/browser/ticket`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: allowedOrigin },
      body: "{}",
    });
    assert.equal(allowedTicket.status, 200);

    // No Origin -> 200.
    const noOriginStatus = await fetch(`http://${base}/mission/api/browser/status`, { method: "GET" });
    assert.equal(noOriginStatus.status, 200);
    const noOriginTicket = await postJson(base, "/mission/api/browser/ticket");
    assert.equal(noOriginTicket.status, 200);

    // Non-extension Origin -> 200.
    const httpOrigin = "http://127.0.0.1:1234";
    const httpOriginStatus = await fetch(`http://${base}/mission/api/browser/status`, {
      method: "GET",
      headers: { origin: httpOrigin },
    });
    assert.equal(httpOriginStatus.status, 200);
    const httpOriginTicket = await fetch(`http://${base}/mission/api/browser/ticket`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: httpOrigin },
      body: "{}",
    });
    assert.equal(httpOriginTicket.status, 200);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
