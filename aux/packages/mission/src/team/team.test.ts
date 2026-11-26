import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createTeam } from "./team.ts";

const NOW = Date.parse("2026-11-25T12:00:00Z");
function fixture(invites: unknown[] = [], nodes: unknown[] = []) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "team-"));
  const f = { invites, nodes };
  const team = createTeam({ stateDir, now: () => NOW, invites: async () => ({ invites: f.invites }), fleetStatus: async () => ({ nodes: f.nodes }) });
  return { team, f, stateDir };
}

test("five states come from labelled invites and nodes", async () => {
  const x = fixture();
  const s = await x.team.save({ members: ["a", "b", "c", "d", "e"].map((n) => ({ name: n })) });
  const id = s.members.map((m) => m.member_id);
  x.f.invites = [
    { label: id[1], state: "valid", created_at: "2026-11-25T11:00:00Z", expires_at: "2026-11-26T11:00:00Z" },
    { label: id[2], state: "expired", created_at: "2026-11-20T11:00:00Z", expires_at: "2026-11-21T11:00:00Z" },
    { label: id[3], state: "used", created_at: "2026-11-25T10:00:00Z", node_id: "n-d" },
    { label: id[4], state: "used", created_at: "2026-11-25T10:00:00Z", node_id: "n-e" },
  ];
  x.f.nodes = [{ node_id: "n-d", state: "pending" }, { node_id: "n-e", state: "active" }];
  const l = await x.team.list();
  assert.equal(l.size, 5);
  assert.deepEqual(l.members.map((m) => m.state), ["not_sent", "request_sent", "expired", "pending", "joined"]);
  assert.equal(l.members[4]!.node_id, "n-e");
  assert.equal(l.members[1]!.expires_at, "2026-11-26T11:00:00Z");
  assert.ok(!JSON.stringify(l).match(/token|install/i));
});

test("newest invite wins", async () => {
  const x = fixture();
  const s = await x.team.save({ members: [{ name: "a" }] });
  const id = s.members[0]!.member_id;
  x.f.invites = [
    { label: id, state: "valid", created_at: "2026-11-25T11:00:00Z", expires_at: "2026-11-26T11:00:00Z" },
    { label: id, state: "expired", created_at: "2026-11-20T11:00:00Z", expires_at: "2026-11-21T11:00:00Z" },
  ];
  assert.equal((await x.team.list()).members[0]!.state, "request_sent");
});

test("ids and agent numbers are stable; numbers are never reused; persisted", async () => {
  const x = fixture();
  let s = await x.team.save({ members: [{ name: "a" }, { name: "b" }, { name: "c" }] });
  assert.deepEqual(s.members.map((m) => m.agent_no), [1, 2, 3]);
  s = await x.team.save({ members: [s.members[0]!, s.members[2]!] });
  assert.deepEqual(s.members.map((m) => m.agent_no), [1, 3]);
  s = await x.team.save({ members: [...s.members, { name: "d" }] });
  assert.deepEqual(s.members.map((m) => m.agent_no), [1, 3, 4]);
  const again = createTeam({ stateDir: x.stateDir, invites: async () => ({ invites: [] }), fleetStatus: async () => ({}) });
  assert.deepEqual((await again.list()).members.map((m) => m.member_id), s.members.map((m) => m.member_id));
});

test("removing a joined or pending member is refused", async () => {
  const x = fixture();
  const s = await x.team.save({ members: [{ name: "a" }, { name: "b" }] });
  x.f.invites = [{ label: s.members[0]!.member_id, state: "used", created_at: "2026-11-25T10:00:00Z", node_id: "n" }];
  x.f.nodes = [{ node_id: "n", state: "active" }];
  await assert.rejects(x.team.save({ members: [s.members[1]!] }), (e: { code: string }) => e.code === "E_CONFLICT");
  assert.equal((await x.team.list()).size, 2);
});

test("an empty team is valid", async () => {
  const x = fixture();
  assert.deepEqual(await x.team.list(), { size: 0, members: [] });
  await x.team.save({ members: [{ name: "a" }] });
  assert.deepEqual(await x.team.save({ members: [] }), { size: 0, members: [] });
});

test("a machine that joined before the Team page is adopted by node id and shows as joined", async () => {
  const x = fixture([], [{ node_id: "n_aaaaaaaaaaaaaaaaaaaaaaaaaa", state: "active" }, { node_id: "n_bbbbbbbbbbbbbbbbbbbbbbbbbb", state: "pending" }]);
  const s = await x.team.save({ members: [{ name: "linux", node_id: "n_aaaaaaaaaaaaaaaaaaaaaaaaaa" }, { name: "win", node_id: "n_bbbbbbbbbbbbbbbbbbbbbbbbbb" }, { name: "new", node_id: "not-a-node" }] });
  assert.deepEqual(s.members.map((m) => m.state), ["joined", "pending", "not_sent"]);
  assert.equal(s.members[0]!.node_id, "n_aaaaaaaaaaaaaaaaaaaaaaaaaa");
  assert.ok(!("adopted_node_id" in s.members[0]!));
  // saving the listed members back (the page does) keeps them
  const again = await x.team.save({ members: s.members });
  assert.deepEqual(again.members.map((m) => m.state), ["joined", "pending", "not_sent"]);
});
