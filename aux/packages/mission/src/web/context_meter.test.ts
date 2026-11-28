// Card t_f786764d (v0.10.2 A1b): GET /mission/api/context?mission=<id> -> {used, budget, window, model}.
import assert from "node:assert/strict";
import http from "node:http";
import { afterEach, test } from "node:test";
import { createContextMeter, mountMissionRoutes, nodeContextMeter, type ContextMeterPort } from "./routes.ts";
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

test("meter route: bound late on the service like selection; a missing mission asks for the node's meter, 404 for none, 405 for POST", async () => {
  const url = await serve({ port, onService: true });
  assert.equal((await fetch(`${url}?mission=m-1`)).status, 200);
  assert.equal((await fetch(url)).status, 404, "no mission in view: the node's meter answers (404 only when it has nothing)");
  assert.equal((await fetch(`${url}?mission=other`)).status, 404);
  assert.equal((await fetch(`${url}?mission=m-1`, { method: "POST" })).status, 405);
});

test("D5: a node without a bound port is never 503: the route reads the node's own meter", async () => {
  const url = await serve({});
  const res = await fetch(`${url}?mission=never-seen-on-this-node`);
  assert.notEqual(res.status, 503);
  nodeContextMeter().report({ agent: "overlord", session_id: "s-node", used: 7, budget: 70, window: 100, model: "x" });
  const ok = await fetch(`${url}?mission=never-seen-on-this-node`);
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { used: 7, budget: 70, window: 100, model: "x" });
});

test("createContextMeter: a recording port the node feeds from the runtime's context_usage events; latest wins, unknown mission is null", async () => {
  const meter = createContextMeter();
  assert.equal(await meter.usage("m-1"), null);
  meter.record("m-1", { used: 1, budget: 10, window: 20, model: "a" });
  meter.record("m-1", { used: 5, budget: 10, window: 20, model: "a" });
  assert.deepEqual(await meter.usage("m-1"), { used: 5, budget: 10, window: 20, model: "a" });
  const url = await serve({ port: meter });
  assert.equal((await fetch(`${url}?mission=m-1`)).status, 200);
});

test("D5: a fake runtime report (the context_usage bus event) reaches the meter: by mission, by session, by agent, else the node's latest", async () => {
  const meter = createContextMeter();
  assert.equal(meter.feed({ agent: "a1", session_id: "s1", type: "message_end", data: {} }), false, "other events are ignored");
  assert.equal(meter.feed({ agent: "a1", session_id: "s1", type: "context_usage", data: { used: "x" } }), false, "malformed numbers are ignored");
  assert.equal(
    meter.feed({ agent: "a1", session_id: "s1", type: "context_usage", data: { used: 120, budget: 700, window: 1000, model: "m", mission_id: "m-7" } }),
    true,
  );
  const want = { used: 120, budget: 700, window: 1000, model: "m" };
  for (const key of ["m-7", "s1", "a1", "some-other-chat"]) assert.deepEqual(await meter.usage(key), want, key);
  meter.feed({ agent: "a2", session_id: "s2", type: "context_usage", data: { used: 5, budget: 700, window: 1000, model: "m" } });
  assert.equal((await meter.usage("m-7"))!.used, 120, "a mission keeps its own report");
  assert.equal((await meter.usage("s2"))!.used, 5);
  assert.equal((await meter.usage("unknown"))!.used, 5, "one meter per node: the latest report answers an unknown chat");
});

test("D5: before the first call the default (runtime context.usage) answers budget and window with used 0; a failing default is null, not a throw", async () => {
  const meter = createContextMeter();
  meter.setDefault(async () => ({ used: 0, budget: 655_200, window: 1_000_000, model: "big" }));
  assert.deepEqual(await meter.usage("m-1"), { used: 0, budget: 655_200, window: 1_000_000, model: "big" });
  const bad = createContextMeter();
  bad.setDefault(async () => {
    throw new Error("no agent");
  });
  assert.equal(await bad.usage("m-1"), null);
});
