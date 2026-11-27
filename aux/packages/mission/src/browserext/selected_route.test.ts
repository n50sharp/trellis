// POST/GET /mission/api/selected (card t_88ec307b): the Operation page's mission choice, bound late on the service.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { createMissionHandler } from "../web/routes.ts";

test("GET/POST /mission/api/selected go through the late-bound service.selection (card t_88ec307b)", async () => {
  let cur: { id: string; name: string } | null = null;
  const service = { selection: { get: () => cur, select: (id: string | null) => { cur = id ? { id, name: `name-${id}` } : null; } } };
  const handler = createMissionHandler({ service: service as never });
  const server = http.createServer((req, res) => { handler.handle(req, res).then((done) => { if (!done) { res.writeHead(404); res.end(); } }); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mission/api/selected`;
    const post = (body: unknown) => fetch(url, { method: "POST", headers: { "content-type": "application/json", "trellis-login": "ana" }, body: JSON.stringify(body) });
    assert.deepEqual(await (await fetch(url, { headers: { "trellis-login": "ana" } })).json(), { mission: null });
    assert.deepEqual(await (await post({ mission_id: "m7" })).json(), { mission: { id: "m7", name: "name-m7" } });
    assert.deepEqual(await (await post({ mission_id: "" })).json(), { mission: null });
    assert.equal((await post({ mission_id: 5 })).status, 400);
  } finally {
    server.close();
  }
  const bare = createMissionHandler({ service: {} as never });
  const s2 = http.createServer((req, res) => { bare.handle(req, res).then((done) => { if (!done) { res.writeHead(404); res.end(); } }); });
  await new Promise<void>((r) => s2.listen(0, "127.0.0.1", r));
  try {
    const r = await fetch(`http://127.0.0.1:${(s2.address() as AddressInfo).port}/mission/api/selected`, { headers: { "trellis-login": "ana" } });
    assert.equal(r.status, 503);
  } finally {
    s2.close();
  }
});
