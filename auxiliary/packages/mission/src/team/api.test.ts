import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { handleTeam } from "./api.ts";
import { createTeam } from "./team.ts";

test("GET and PUT /mission/api/team; conflict is 409; other paths not handled", async () => {
  let invites: unknown[] = [];
  const team = createTeam({ invites: async () => ({ invites }), fleetStatus: async () => ({ nodes: [{ node_id: "n1", state: "active" }] }) });
  const srv = http.createServer(async (req, res) => {
    if (!(await handleTeam({ team }, req, res))) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try {
    assert.deepEqual(await (await fetch(`${base}/mission/api/team`)).json(), { size: 0, members: [] });
    const put = (members: unknown) => fetch(`${base}/mission/api/team`, { method: "PUT", body: JSON.stringify({ members }) });
    const saved = (await (await put([{ name: "a" }])).json()) as { size: number; members: Array<{ member_id: string; agent_no: number; state: string }> };
    assert.equal(saved.size, 1);
    assert.equal(saved.members[0]!.agent_no, 1);
    assert.equal(saved.members[0]!.state, "not_sent");
    invites = [{ label: saved.members[0]!.member_id, state: "used", created_at: "2026-11-25T10:00:00Z", node_id: "n1" }];
    const r = await put([]);
    assert.equal(r.status, 409);
    assert.equal(((await r.json()) as { error: { code: string } }).error.code, "E_CONFLICT");
    assert.equal((await fetch(`${base}/other`)).status, 404);
  } finally {
    srv.close();
  }
});
