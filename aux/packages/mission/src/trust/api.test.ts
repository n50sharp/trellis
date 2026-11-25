// T156: GET and POST /mission/api/<id>/mode, GET /mission/api/sops.
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { handleMode, type ModeApiDeps } from "./api.ts";

async function call(deps: ModeApiDeps, method: string, path: string, body?: unknown, login?: string): Promise<{ status: number; json: any }> {
  const srv = http.createServer((req, res) => void handleMode(deps, req, res));
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as { port: number }).port;
  try {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: login ? { "Trellis-Login": login } : {},
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: r.status, json: await r.json() };
  } finally {
    srv.close();
  }
}

test("GET and POST mode, GET sops", async () => {
  const sets: unknown[] = [];
  const deps: ModeApiDeps = {
    modes: {
      get: (id) => ({ mission_id: id, mode: "operator", sops: [], set_by: "overlord", set_at: "t", minions: [] }),
      set: async (p) => (sets.push(p), { event_id: "e1", seq: 1, from: "operator", to: "supervisor" }),
    } as unknown as ModeApiDeps["modes"],
    listSops: () => [{ name: "s", description: "d", version: "1", entries: 1, valid: true }],
  };
  const g = await call(deps, "GET", "/mission/api/m-1/mode");
  assert.equal(g.status, 200);
  assert.equal(g.json.mode, "operator");
  assert.deepEqual(g.json.counts, { sop_acts_5m: 0, pending_confirmations: 0, open_recommendations: 0 });
  const p = await call(deps, "POST", "/mission/api/m-1/mode", { mode: "supervisor", sops: ["s"] }, "owner");
  assert.deepEqual(p.json, { ok: true, event_id: "e1", from: "operator", to: "supervisor" });
  assert.equal((sets[0] as { by: string }).by, "human:owner");
  assert.equal((await call(deps, "POST", "/mission/api/m-1/mode", { mode: "advisor" })).status, 401);
  assert.equal((await call(deps, "GET", "/mission/api/sops")).json.sops[0].name, "s");
});
