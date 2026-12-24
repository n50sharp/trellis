import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { handleUpdates } from "./api.ts";

test("GET status and POST rollout, other paths pass", async () => {
  const seen: any[] = [];
  const rollout: any = {
    status: async () => ({ releases: [], target: null, nodes: [] }),
    rollout: async (r: any) => (seen.push(r), { ok: true, offer_ids: ["o1"] }),
  };
  const srv = http.createServer(async (q, s) => { if (!(await handleUpdates({ rollout }, q, s))) { s.writeHead(404); s.end(); } });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try {
    assert.deepEqual(await (await fetch(base + "/mission/api/updates")).json(), { releases: [], target: null, nodes: [] });
    const r = await fetch(base + "/mission/api/updates/rollout", { method: "POST", body: JSON.stringify({ version: "1.2.0" }) });
    assert.deepEqual(await r.json(), { ok: true, offer_ids: ["o1"] });
    assert.equal(seen[0].version, "1.2.0");
    assert.equal((await fetch(base + "/nope")).status, 404);
  } finally { srv.close(); }
});
