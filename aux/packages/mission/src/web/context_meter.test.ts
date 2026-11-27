// Card t_f786764d (v0.10.2 A1b): GET /mission/api/context?mission=<id> -> {used, budget, window, model}.
import assert from "node:assert/strict";
import http from "node:http";
import { afterEach, test } from "node:test";
import { createContextMeter, mountMissionRoutes, type ContextMeterPort } from "./routes.ts";
import type { MissionWebService } from "./index.ts";

const servers: http.Server[] = [];
afterEach(async () => {
  while (servers.length) await new Promise<void>((r) => servers.pop()!.close(() => r()));
});

async function serve(opts: { port?: ContextMeterPort; onService?: boolean }): Promise<string> {
  const svc = { listMissions: () => [], ...(opts.onService && opts.port ? { contextMeter: opts.port } : {}) } as unknown as MissionWebService;
  const server = http.createServer();
  mountMissionRoutes(server, { service: svc, ...(!opts.onService && opts.port ? { contextMeter: opts.port } : {}) });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/context`;
}

const port: ContextMeterPort = {
  usage: (id) => (id === "m-1" ? { used: 42_000, budget: 655_200, window: 1_000_000, model: "deepseek/deepseek-v4-flash-0731" } : null),
};

test("meter route: answers used / budget / window / model for the mission", async () => {
  const url = await serve({ port });
  const res = await fetch(`${url}?mission=m-1`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { used: 42_000, budget: 655_200, window: 1_000_000, model: "deepseek/deepseek-v4-flash-0731" });
});

test("meter route: bound late on the service like selection; 400 without a mission, 404 for none, 405 for POST", async () => {
  const url = await serve({ port, onService: true });
  assert.equal((await fetch(`${url}?mission=m-1`)).status, 200);
  assert.equal((await fetch(url)).status, 400);
  assert.equal((await fetch(`${url}?mission=other`)).status, 404);
  assert.equal((await fetch(`${url}?mission=m-1`, { method: "POST" })).status, 405);
});

test("meter route: 503 on a node without the port", async () => {
  const url = await serve({});
  const res = await fetch(`${url}?mission=m-1`);
  assert.equal(res.status, 503);
});

test("createContextMeter: a recording port the node feeds from the runtime's context_usage events; latest wins, unknown mission is null", async () => {
  const meter = createContextMeter();
  assert.equal(meter.usage("m-1"), null);
  meter.record("m-1", { used: 1, budget: 10, window: 20, model: "a" });
  meter.record("m-1", { used: 5, budget: 10, window: 20, model: "a" });
  assert.deepEqual(meter.usage("m-1"), { used: 5, budget: 10, window: 20, model: "a" });
  const url = await serve({ port: meter });
  assert.equal((await fetch(`${url}?mission=m-1`)).status, 200);
});
