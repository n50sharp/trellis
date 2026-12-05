// R122: POST /mission/api/<id>/rerun sets an ended mission up again (owner login only). The same mission comes back; a mission that is
// not ended answers 409; no service method answers 503; a visitor with no login answers 401.
import assert from "node:assert/strict";
import http from "node:http";
import { afterEach, test } from "node:test";
import { mountMissionRoutes, type MissionRecord, type MissionWebService } from "./index.ts";

const servers: http.Server[] = [];
afterEach(async () => {
  while (servers.length) await new Promise<void>((r) => servers.pop()!.close(() => r()));
});

async function serve(extra: Partial<MissionWebService>): Promise<string> {
  const svc: MissionWebService = {
    listMissions: () => [],
    createMission: () => ({ mission: {} as MissionRecord }),
    getPlan: () => null,
    editPlan: () => ({ revision: 1 }),
    startMission: () => ({ mission_id: "", state: "running", task_ids: [] }),
    ...extra,
  };
  const server = http.createServer();
  mountMissionRoutes(server, { service: svc });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

const post = (base: string, id: string, login?: string) =>
  fetch(`${base}/mission/api/${id}/rerun`, { method: "POST", headers: { "content-type": "application/json", ...(login ? { "trellis-login": login } : {}) }, body: "{}" });

test("R122: the owner sets an ended mission up again: the same mission, the actor is the owner", async () => {
  const seen: Array<[string, string]> = [];
  const base = await serve({
    rerunMission: (id, actor) => {
      seen.push([id, actor]);
      return { mission: { mission_id: id, state: "draft" } as unknown as MissionRecord };
    },
  });
  const res = await post(base, "m-1", "owner");
  assert.equal(res.status, 200);
  assert.deepEqual(((await res.json()) as { mission: { mission_id: string; state: string } }).mission, { mission_id: "m-1", state: "draft" });
  assert.deepEqual(seen, [["m-1", "human:owner"]]);
});

test("R122: no login is refused, and a service that cannot rerun says so", async () => {
  const base = await serve({ rerunMission: () => ({ mission: {} as MissionRecord }) });
  assert.equal((await post(base, "m-1")).status, 401);
  const plain = await serve({});
  assert.equal((await post(plain, "m-1", "owner")).status, 503);
});

test("R122: a mission that is not ended is refused with the service's own words", async () => {
  const { MissionWebError } = await import("./index.ts");
  const base = await serve({
    rerunMission: () => {
      throw new MissionWebError("E_CONFLICT", "cannot set up a running mission again: only a finished or stopped mission can be run again");
    },
  });
  const res = await post(base, "m-1", "owner");
  assert.equal(res.status, 409);
  assert.match(JSON.stringify(await res.json()), /only a finished or stopped mission/);
});
