// T121: the ops router answers its stub routes and leaves every other path to the next handler.

import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { createOps } from "../index.ts";

test("GET /mission/api/machines answers 501 through createOps; other paths fall through", async () => {
  const ops = createOps({ fleetStatus: async () => ({}), kanban: {} as never, chat: {} as never });
  const srv = http.createServer(async (req, res) => {
    if (await ops.http(req, res)) return;
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try {
    const m = await fetch(`${base}/mission/api/machines`);
    assert.equal(m.status, 501);
    assert.deepEqual(await m.json(), { error: "E_UNAVAILABLE" });
    const a = await fetch(`${base}/mission/api/approvals?state=all`); // R113b: approvals live in Agent Chat, no ops route
    assert.equal(a.status, 404);
    await a.body?.cancel();
    const k = await fetch(`${base}/mission/api/x/kanban`);
    assert.equal(k.status, 404);
    await k.body?.cancel();
  } finally {
    await new Promise((r) => srv.close(r));
  }
});
