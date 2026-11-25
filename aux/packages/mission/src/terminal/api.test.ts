import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createTerminal } from "./service.ts";
import { handleTerminal } from "./api.ts";

test("request, decide, list over HTTP", async () => {
  const sent: any[] = [];
  const sse: string[] = [];
  const terminal = createTerminal({
    append: async () => [],
    sendRun: async (n, m) => { sent.push({ n, m }); },
    emit: (e) => sse.push(e.state),
  });
  const srv = http.createServer((req, res) => { void handleTerminal({ terminal }, req, res).then((h) => { if (!h) { res.writeHead(404); res.end(); } }); });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/mission/api/terminal`;
  const H = { "content-type": "application/json", "trellis-login": "owner" };
  try {
    assert.equal((await fetch(base, { method: "POST", body: "{}" })).status, 401);
    const q = await (await fetch(base, { method: "POST", headers: H, body: JSON.stringify({ node: "m1.example.test", command: "ls" }) })).json() as any;
    assert.equal(q.state, "awaiting_approval");
    const d = await (await fetch(`${base}/${q.request_id}/decide`, { method: "POST", headers: H, body: JSON.stringify({ decision: "approve" }) })).json() as any;
    assert.equal(d.state, "running");
    assert.equal(sent.length, 1);
    const again = await fetch(`${base}/${q.request_id}/decide`, { method: "POST", headers: H, body: JSON.stringify({ decision: "approve" }) });
    assert.equal(again.status, 409);
    assert.equal(((await again.json()) as any).error.code, "E_CONFLICT");
    const noAuth = await fetch(base, { method: "POST", body: "{}" });
    assert.equal(((await noAuth.json()) as any).error.code, "E_UNAUTHENTICATED");
    terminal.onOut({ request_id: q.request_id, exit_code: 0, output: "ok", decision: "allow" });
    const l = await (await fetch(base, { headers: H })).json() as any;
    assert.equal(l.rows[0].state, "done");
    assert.deepEqual(sse, ["awaiting_approval", "running", "done"]);
  } finally {
    srv.close();
  }
});
