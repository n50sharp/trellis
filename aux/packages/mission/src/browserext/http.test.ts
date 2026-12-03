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

    const dec1 = await postJson(r.base, "/mission/api/browser/learn/approve", {
      id: pending1[0]!.id,
      decision: "approve",
    });
    assert.equal(dec1.status, 200);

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

    const dec2 = await postJson(r.base, "/mission/api/browser/learn/approve", {
      id: pending2[0]!.id,
      decision: "deny",
    });
    assert.equal(dec2.status, 200);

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
    await postJson(r.base, "/mission/api/browser/learn/approve", {
      id: pending[0]!.id,
      decision: "approve",
    });

    const res = await reqP;
    assert.equal(res.status, 200);
    assert.equal(res.json.rec?.session?.id, "lr-1");
    assert.equal(res.json.api, null);
    assert.match(String(res.json.api_error ?? ""), /api capture failed to start/);
  } finally {
    await r.close();
  }
});

test("legacy learn/rec/start and learn/api/start routes still work", async () => {
  const r = await setupRig();
  try {
    const recReq = postJson(r.base, "/mission/api/browser/learn/rec/start", {
      tab_id: 11,
      name: "Check inbox",
      app_name: "Inbox",
    });
    await r.waitForPending();
    await postJson(r.base, "/mission/api/browser/learn/approve", {
      id: r.approvals.pending()[0]!.id,
      decision: "approve",
    });
    const recRes = await recReq;
    assert.equal(recRes.status, 200);
    assert.equal(recRes.json.session?.id, "lr-1");

    const apiReq = postJson(r.base, "/mission/api/browser/learn/api/start", {
      tab_id: 11,
      app_name: "Inbox",
    });
    await r.waitForPending();
    await postJson(r.base, "/mission/api/browser/learn/approve", {
      id: r.approvals.pending()[0]!.id,
      decision: "approve",
    });
    const apiRes = await apiReq;
    assert.equal(apiRes.status, 200);
    assert.equal(apiRes.json.session?.id, "la-1");
  } finally {
    await r.close();
  }
});
