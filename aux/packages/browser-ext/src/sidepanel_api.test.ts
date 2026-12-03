import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { decideLearnApproval, fetchLearnStatus, startWatchLearn } from "./sidepanel_api.ts";

function createSingleApprovalServer() {
  let seq = 0;
  const pending: Array<{ id: string; what: string; resolve: (d: "approve" | "deny") => void }> = [];

  function createSeparateApproval(what: string): Promise<"approve" | "deny"> {
    const id = `ap-${++seq}`;
    return new Promise<"approve" | "deny">((resolve) => {
      pending.push({ id, what, resolve });
    });
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = chunks.length > 0 ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>) : {};
      const send = (status: number, data: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(data));
      };

      if (req.method === "GET" && url.pathname === "/mission/api/browser/learn/status") {
        send(200, {
          attached: true,
          pane_id: "x-11",
          mode: "advisor",
          api: { learning: false, session: null },
          rec: { recording: false, session: null },
          approvals: pending.map((p) => ({ id: p.id, what: p.what })),
        });
        return;
      }

      if (req.method === "POST" && url.pathname === "/mission/api/browser/learn/approve") {
        const id = String(body.id ?? "");
        const decision = body.decision === "approve" ? "approve" : "deny";
        const idx = pending.findIndex((p) => p.id === id);
        if (idx < 0) {
          send(404, { error: { code: "E_NOT_FOUND", message: "approval not found" } });
          return;
        }
        const [cur] = pending.splice(idx, 1);
        cur!.resolve(decision);
        send(200, { ok: true });
        return;
      }

      if (req.method === "POST" && url.pathname === "/mission/api/browser/learn/watch/start") {
        void createSeparateApproval(
          "Watch your steps and record this app's data calls on Inbox, ryzen, for up to 10 minutes.",
        ).then((d) => {
          if (d === "approve") {
            send(200, {
              rec: { session: { id: "lr-1", name: body.name, state: "recording", steps: 0, secrets: 0 } },
              api: { session: { id: "la-1", pane_id: "x-11", state: "learning" } },
            });
          } else {
            send(403, { error: { code: "E_DENIED", message: "the owner did not approve watching and learning this tab; nothing was recorded" } });
          }
        });
        return;
      }

      if (req.method === "POST" && url.pathname === "/mission/api/browser/learn/rec/start") {
        void createSeparateApproval("Watch your steps on Inbox, ryzen, for up to 10 minutes.").then((d) => {
          if (d === "approve") {
            send(200, { session: { id: "lr-1", name: body.name, state: "recording", steps: 0, secrets: 0 } });
          } else {
            send(403, { error: { code: "E_DENIED", message: "the owner did not approve watching and learning this tab; nothing was recorded" } });
          }
        });
        return;
      }

      if (req.method === "POST" && url.pathname === "/mission/api/browser/learn/api/start") {
        void createSeparateApproval("Record this app's data calls on Inbox, ryzen, for up to 10 minutes.").then((d) => {
          if (d === "approve") {
            send(200, { session: { id: "la-1", pane_id: "x-11", state: "learning" } });
          } else {
            send(403, { error: { code: "E_DENIED", message: "the owner did not approve watching and learning this tab; nothing was recorded" } });
          }
        });
        return;
      }

      send(404, { error: { code: "E_NOT_FOUND", message: "not found" } });
    });
  });

  return server;
}

async function waitForApproval(nodeOrigin: string, tabId: number) {
  for (let i = 0; i < 50; i++) {
    const st = await fetchLearnStatus({ nodeOrigin, tabId });
    if (st.approvals && st.approvals.length > 0) return st;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("timed out waiting for pending approval");
}

test("R106: startWatchLearn waits on single approval; approve resolves both, deny rejects both", async () => {
  const server = createSingleApprovalServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const nodeOrigin = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Approve flow
    const approveP = startWatchLearn({ nodeOrigin, tabId: 11, name: "Check inbox", appName: "Inbox" });
    const st1 = await waitForApproval(nodeOrigin, 11);
    assert.equal(st1.approvals?.length, 1);
    await decideLearnApproval({ nodeOrigin, id: st1.approvals![0]!.id, decision: "approve" });
    const res1 = await approveP;
    assert.equal(res1.recOk, true);
    assert.equal(res1.apiOk, true);
    assert.equal(res1.error, "");

    // 2. Deny flow
    const denyP = startWatchLearn({ nodeOrigin, tabId: 11, name: "Check inbox", appName: "Inbox" });
    const st2 = await waitForApproval(nodeOrigin, 11);
    assert.equal(st2.approvals?.length, 1);
    await decideLearnApproval({ nodeOrigin, id: st2.approvals![0]!.id, decision: "deny" });
    const res2 = await denyP;
    assert.equal(res2.recOk, false);
    assert.equal(res2.apiOk, false);
    assert.ok(res2.error.length > 0);
    assert.match(res2.error, /approv|did not approve/i);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
