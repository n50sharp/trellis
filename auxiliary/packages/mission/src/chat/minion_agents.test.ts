import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { createMinionAgentsHttp } from "./minion_agents.ts";

async function serve(tasks: { task_id: string; title: string; state: string; mission_id?: string }[]) {
  const steered: unknown[] = [];
  const h = createMinionAgentsHttp({ tasks: async () => tasks, steer: async (p) => void steered.push(p), login: () => "cheng" });
  const srv = http.createServer((req, res) => void h(req, res).then((ok) => ok || (res.writeHead(404), res.end())));
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as { port: number }).port;
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: (await r.json().catch(() => null)) as any };
  };
  return { call, steered, close: () => srv.close() };
}

test("minion agents: lists only this machine's real tasks, running first", async () => {
  const s = await serve([{ task_id: "t2", title: "export", state: "queued" }, { task_id: "t1", title: "prices", state: "running", mission_id: "m1" }]);
  const r = await s.call("GET", "/mission/api/minion/agents");
  assert.deepEqual(r.body.agents.map((a: any) => [a.task_id, a.running]), [["t1", true], ["t2", false]]);
  s.close();
});

test("minion steer: a running task gets the instruction; a task not running answers plainly; an unknown task is refused", async () => {
  const s = await serve([{ task_id: "t1", title: "prices", state: "running" }, { task_id: "t2", title: "export", state: "queued" }]);
  assert.equal((await s.call("POST", "/mission/api/minion/steer", { task_id: "t1", text: "go" })).status, 200);
  assert.deepEqual(s.steered, [{ task_id: "t1", text: "go", by: "human:cheng" }]);
  const nr = await s.call("POST", "/mission/api/minion/steer", { task_id: "t2", text: "go" });
  assert.equal(nr.status, 409);
  assert.match(nr.body.error.message, /no running task/);
  assert.equal((await s.call("POST", "/mission/api/minion/steer", { task_id: "zz", text: "go" })).status, 400);
  assert.equal(s.steered.length, 1);
  s.close();
});
