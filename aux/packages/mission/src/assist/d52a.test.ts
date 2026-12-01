// D52a (v0.11.2): an approval decided from Agent Chat records the owner's login (not "you" / empty).
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { createAssist } from "./assist.ts";
import { handleAssist } from "./api.ts";
import { createChatApprovals } from "./approvals.ts";
import { createRunApprovals } from "../trust/run_approvals.ts";

async function serve() {
  const ra = createRunApprovals();
  const approvals = createChatApprovals({ runApprovals: ra });
  const assist = createAssist({});
  const srv = http.createServer(async (req, res) => {
    const ok = await handleAssist(req, res, { assist, approvals, owner: (r) => (r.headers["trellis-login"] ? `human:${r.headers["trellis-login"]}` : null) });
    if (!ok) res.writeHead(404).end();
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  return { ra, approvals, base: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close() };
}

test("POST /mission/api/assist/approval records the signed-in login as decided_by", async () => {
  const s = await serve();
  try {
    const a = s.ra.request({ mission_id: "m1", task_id: "t1", minion: "m", what: "Open the price list" });
    const r = await fetch(`${s.base}/mission/api/assist/approval`, { method: "POST", headers: { "trellis-login": "ana" }, body: JSON.stringify({ request_id: "run:1", decision: "approve" }) });
    assert.equal(r.status, 200);
    assert.equal(await a.decision, "approve");
    const m = s.approvals.messages().find((x) => x.approval.request_id === "run:1")!;
    assert.equal(m.approval.state, "approved");
    assert.equal(m.approval.decided_by, "ana", "the login, not empty and not the human: prefix");
    assert.ok(m.approval.decided_at, "the time is recorded so the page can say 'Approved by ana at HH:MM'");
    assert.doesNotMatch(m.text, /\byou\b/i);
  } finally {
    s.close();
  }
});

test("a deny records the login too, and a request without a login is refused", async () => {
  const s = await serve();
  try {
    s.ra.request({ mission_id: "m1", task_id: "t1", minion: "m", what: "Open the price list" });
    const no = await fetch(`${s.base}/mission/api/assist/approval`, { method: "POST", body: JSON.stringify({ request_id: "run:1", decision: "deny" }) });
    assert.equal(no.status, 401);
    const r = await fetch(`${s.base}/mission/api/assist/approval`, { method: "POST", headers: { "trellis-login": "sam" }, body: JSON.stringify({ request_id: "run:1", decision: "deny" }) });
    assert.equal(r.status, 200);
    const m = s.approvals.messages().find((x) => x.approval.request_id === "run:1")!;
    assert.equal(m.approval.state, "denied");
    assert.equal(m.approval.decided_by, "sam");
  } finally {
    s.close();
  }
});
