import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createWelcome } from "./welcome.ts";
import { createFlow } from "./flow.ts";
import { handleWelcome } from "./api.ts";

test("GET/PUT welcome and GET flow over http", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "welcome-api-"));
  const welcome = createWelcome({ configDir: dir, stateDir: dir });
  const flow = createFlow({
    welcomeDone: async () => (await welcome.get()).done,
    missionId: async () => null,
    team: async () => ({ size: 0, joined: 0 }),
    machinesOnline: async () => 0,
  });
  const deps = { welcome, flow, owner: (r: http.IncomingMessage) => (typeof r.headers["trellis-login"] === "string" ? r.headers["trellis-login"] : null) };
  const srv = http.createServer(async (req, res) => {
    if (!(await handleWelcome(deps, req, res))) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  try {
    const h = { "trellis-login": "ada", "content-type": "application/json" };
    assert.equal((await (await fetch(`${base}/mission/api/flow`, { headers: h })).json() as { step: string }).step, "welcome");
    const body = JSON.stringify({ name: "Ada", provider: "nous", model: "deepseek/deepseek-v4-flash-0731" });
    assert.equal((await fetch(`${base}/mission/api/welcome`, { method: "PUT", body })).status, 401);
    const un = await fetch(`${base}/mission/api/welcome`, { method: "PUT", body });
    assert.equal(((await un.json()) as { error: { code: string } }).error.code, "E_UNAUTHENTICATED");
    const put = await fetch(`${base}/mission/api/welcome`, { method: "PUT", headers: h, body });
    assert.equal(put.status, 200);
    const g = (await (await fetch(`${base}/mission/api/welcome`, { headers: h })).json()) as { done: boolean; name: string; providers: unknown[] };
    assert.deepEqual([g.done, g.name, g.providers.length], [true, "Ada", 5]);
    assert.equal((await (await fetch(`${base}/mission/api/flow`, { headers: h })).json() as { step: string }).step, "mission");
    const bad = await fetch(`${base}/mission/api/welcome`, { method: "PUT", headers: h, body: JSON.stringify({ name: "A", provider: "zz", model: "m" }) });
    assert.equal(bad.status, 400);
    assert.equal(((await bad.json()) as { error: { code: string } }).error.code, "E_BAD_REQUEST");
  } finally {
    srv.close();
  }
});
